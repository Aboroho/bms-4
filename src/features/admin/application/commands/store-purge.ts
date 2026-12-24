import 'server-only';

import type { Tx } from '@/lib/db';
import { DomainError } from '@/lib/errors';
import { recordActivity } from '@/lib/activity';
import type { SessionUser } from '@/lib/auth/session';
import type { StorePurgeBlocker, StorePurgePreview } from '@/features/admin/domain/store-lifecycle';

/**
 * Permanent store deletion — the transactional purge engine.
 *
 * ## Dependency map (audited against the live Prisma foreign-key graph)
 *
 * Store-owned, RESTRICT: Order, Purchase, PurchaseReceipt, Transfer (both
 * sides), InventoryAdjustment, PaymentBatch, Expense, AccountingBatch,
 * ReadyParcelBatch. Store-owned, CASCADE: delivery-charge groups/districts,
 * print settings, payment config, ecommerce-site bindings, courier accounts,
 * courier payments, communication accounts, racks (with rack stock), rack
 * pending, user-store roles. Optional store references, SET NULL in the
 * database: inventory movement source/destination stores, inventory balance
 * store, notification store, courier event/webhook store, ecommerce site
 * order-creation store. Loose storeId columns with no foreign key:
 * ActivityLog.storeId, OrderLine.transitStoreId, ReturnEntry.transitStoreId,
 * ExchangeLink.transitStoreId, InventoryAdjustmentLine.storeId,
 * CourierStatusOverride.orderId is order-scoped, not store-scoped.
 *
 * ## Ledger policy
 *
 * InventoryMovement is append-only and every balance must equal the replay of
 * its store's movements (`reconcileInventory`). The purge therefore deletes a
 * movement row only together with the document line it references (typed line
 * FKs are NO ACTION, so movements go first) and never deletes a row whose
 * removal would change ANOTHER store's replay. Optional store references on
 * surviving rows (a foreign order that once transited through this store) are
 * nulled — the database does this itself on the final store delete.
 *
 * ## Cross-store blockers
 *
 * Some dependencies cannot be purged without corrupting another store's data.
 * The purge refuses to run (with an explanation) while any of these exist:
 *
 *  - POSTED transfers between this store and another store — their ledger
 *    rows are part of the other store's stock history. REVERSED cross-store
 *    transfers are net-zero on both ledgers and are purged completely.
 *  - Exchange links whose original/replacement orders span this store and
 *    another — deleting them would rewrite the other store's order history.
 *  - Orders of this store whose inventory movements touched another store's
 *    balance (returns/exchanges transited elsewhere) — removing those ledger
 *    rows would desync the other store's balance replay.
 *  - A foreign store's payment batch / ready-parcel batch holding this
 *    store's order, a foreign order associated with this store's courier
 *    payment, foreign accounting references to this store's accounting
 *    batches, cross-store purchase receipts, and storefront (ecommerce)
 *    payment records for this store's orders — the latter belong to the
 *    storefront's financial history and restrict order deletion anyway.
 *
 * Everything runs in the caller's transaction: either the store and all of its
 * owned data disappear together, or nothing is touched.
 */

type PurgeIds = {
  storeId: string;
  orderIds: string[];
  orderLineIds: string[];
  purchaseIds: string[];
  purchaseLineIds: string[];
  receiptIds: string[];
  receiptLineIds: string[];
  transferIds: string[];
  transferLineIds: string[];
  adjustmentIds: string[];
  adjustmentLineIds: string[];
  paymentBatchIds: string[];
  accountingBatchIds: string[];
  expenseIds: string[];
  rackIds: string[];
  readyParcelBatchIds: string[];
  courierAccountIds: string[];
  courierPaymentIds: string[];
};

const MAX_CODES_IN_MESSAGE = 5;

function codeList(codes: string[]): string {
  const shown = codes.slice(0, MAX_CODES_IN_MESSAGE).join(', ');
  return codes.length > MAX_CODES_IN_MESSAGE ? `${shown} and ${codes.length - MAX_CODES_IN_MESSAGE} more` : shown;
}

/** Collects every store-owned id set the purge needs, once. */
async function collectPurgeIds(tx: Tx, storeId: string): Promise<PurgeIds> {
  const [orders, orderLines, purchases, receipts, adjustments, paymentBatches, accountingBatches, expenses, racks, readyParcelBatches, courierAccounts, courierPayments] = await Promise.all([
    tx.order.findMany({ where: { storeId }, select: { id: true } }),
    tx.orderLine.findMany({ where: { order: { storeId } }, select: { id: true } }),
    tx.purchase.findMany({ where: { storeId }, select: { id: true } }),
    tx.purchaseReceipt.findMany({ where: { OR: [{ storeId }, { purchase: { storeId } }] }, select: { id: true } }),
    tx.inventoryAdjustment.findMany({ where: { storeId }, select: { id: true } }),
    tx.paymentBatch.findMany({ where: { storeId }, select: { id: true } }),
    tx.accountingBatch.findMany({ where: { storeId }, select: { id: true } }),
    tx.expense.findMany({ where: { storeId }, select: { id: true } }),
    tx.inventoryRack.findMany({ where: { storeId }, select: { id: true } }),
    tx.readyParcelBatch.findMany({ where: { storeId }, select: { id: true } }),
    tx.courierAccount.findMany({ where: { storeId }, select: { id: true } }),
    tx.courierPayment.findMany({ where: { storeId }, select: { id: true } }),
  ]);
  const purchaseIds = purchases.map((row) => row.id);
  const receiptIds = receipts.map((row) => row.id);
  const [purchaseLines, receiptLines, transfers] = await Promise.all([
    tx.purchaseLine.findMany({ where: { purchaseId: { in: purchaseIds } }, select: { id: true } }),
    tx.purchaseReceiptLine.findMany({ where: { OR: [{ receiptId: { in: receiptIds } }, { purchaseLine: { purchaseId: { in: purchaseIds } } }] }, select: { id: true } }),
    // D-internal transfers, plus REVERSED cross-store transfers: a reversed
    // transfer's two movement legs cancel to zero on both stores' ledgers, so
    // removing the document and all of its movements keeps every remaining
    // store's balance replay exactly correct. POSTED cross-store transfers are
    // blockers and never reach this list.
    tx.transfer.findMany({
      where: {
        OR: [
          { fromStoreId: storeId, toStoreId: storeId },
          { fromStoreId: storeId, toStoreId: { not: storeId }, status: 'REVERSED' },
          { toStoreId: storeId, fromStoreId: { not: storeId }, status: 'REVERSED' },
        ],
      },
      select: { id: true },
    }),
  ]);
  const transferIds = transfers.map((row) => row.id);
  const adjustmentIds = adjustments.map((row) => row.id);
  const [transferLines, adjustmentLines] = await Promise.all([
    tx.transferLine.findMany({ where: { transferId: { in: transferIds } }, select: { id: true } }),
    tx.inventoryAdjustmentLine.findMany({ where: { adjustmentId: { in: adjustmentIds } }, select: { id: true } }),
  ]);
  return {
    storeId,
    orderIds: orders.map((row) => row.id),
    orderLineIds: orderLines.map((row) => row.id),
    purchaseIds,
    purchaseLineIds: purchaseLines.map((row) => row.id),
    receiptIds,
    receiptLineIds: receiptLines.map((row) => row.id),
    transferIds,
    transferLineIds: transferLines.map((row) => row.id),
    adjustmentIds,
    adjustmentLineIds: adjustmentLines.map((row) => row.id),
    paymentBatchIds: paymentBatches.map((row) => row.id),
    accountingBatchIds: accountingBatches.map((row) => row.id),
    expenseIds: expenses.map((row) => row.id),
    rackIds: racks.map((row) => row.id),
    readyParcelBatchIds: readyParcelBatches.map((row) => row.id),
    courierAccountIds: courierAccounts.map((row) => row.id),
    courierPaymentIds: courierPayments.map((row) => row.id),
  };
}

/** Scans every cross-store dependency that would corrupt another store if purged. */
async function findPurgeBlockers(tx: Tx, ids: PurgeIds): Promise<StorePurgeBlocker[]> {
  const { storeId } = ids;
  const blockers: StorePurgeBlocker[] = [];
  const empty = { in: [] as string[] };
  const orderIds = ids.orderIds.length ? { in: ids.orderIds } : empty;
  const orderLineIds = ids.orderLineIds.length ? { in: ids.orderLineIds } : empty;
  const purchaseLineIds = ids.purchaseLineIds.length ? { in: ids.purchaseLineIds } : empty;
  const receiptLineIds = ids.receiptLineIds.length ? { in: ids.receiptLineIds } : empty;
  const adjustmentLineIds = ids.adjustmentLineIds.length ? { in: ids.adjustmentLineIds } : empty;

  // 1. Posted (unreversed) transfers between this store and another store.
  const postedCrossStore = await tx.transfer.findMany({
    where: {
      status: 'POSTED',
      OR: [
        { fromStoreId: storeId, toStoreId: { not: storeId } },
        { toStoreId: storeId, fromStoreId: { not: storeId } },
      ],
    },
    select: { code: true },
    orderBy: { createdAt: 'asc' },
  });
  if (postedCrossStore.length > 0) {
    blockers.push({
      kind: 'POSTED_CROSS_STORE_TRANSFERS',
      count: postedCrossStore.length,
      message: `${postedCrossStore.length} posted stock transfer(s) between this store and another store (${codeList(postedCrossStore.map((row) => row.code))}). Their ledger entries are part of the other store's stock history and cannot be removed safely, so permanent deletion is blocked while they exist.`,
    });
  }

  // 2. Exchange links whose original and replacement orders span two stores.
  const crossStoreExchangeLinks = await tx.exchangeLink.count({
    where: {
      OR: [
        { originalOrderId: orderIds, exchangeOrderId: { not: null }, NOT: { exchangeOrderId: orderIds } },
        { exchangeOrderId: orderIds, NOT: { originalOrderId: orderIds } },
      ],
    },
  });
  if (crossStoreExchangeLinks > 0) {
    blockers.push({
      kind: 'CROSS_STORE_EXCHANGE_LINKS',
      count: crossStoreExchangeLinks,
      message: `${crossStoreExchangeLinks} exchange record(s) link this store's orders with another store's orders. Removing them would rewrite the other store's order history, so permanent deletion is blocked.`,
    });
  }
  const foreignExchangeChildren = ids.orderIds.length === 0 ? 0 : await tx.order.count({
    where: { storeId: { not: storeId }, originalOrderId: orderIds },
  });
  if (foreignExchangeChildren > 0) {
    blockers.push({
      kind: 'FOREIGN_EXCHANGE_ORDERS',
      count: foreignExchangeChildren,
      message: `${foreignExchangeChildren} exchange replacement order(s) in other stores reference this store's original orders. Deleting the originals would detach that history, so permanent deletion is blocked.`,
    });
  }

  // 3. Movements of this store's own documents that touched ANOTHER store's
  // balance (returns/exchanges transited through a different store). Deleting
  // them would break that store's balance replay. Reversed cross-store
  // transfers are excluded: they are purged as net-zero units above.
  const foreignStoreLeg = {
    OR: [
      { sourceStoreId: { not: null, notIn: [storeId] } },
      { destinationStoreId: { not: null, notIn: [storeId] } },
    ],
  };
  const [orderLegs, purchaseLegs, adjustmentLegs] = await Promise.all([
    ids.orderLineIds.length === 0 ? 0 : tx.inventoryMovement.count({ where: { orderLineId: orderLineIds, ...foreignStoreLeg } }),
    (ids.purchaseLineIds.length === 0 && ids.receiptLineIds.length === 0) ? 0 : tx.inventoryMovement.count({
      where: {
        AND: [
          { OR: [{ purchaseLineId: purchaseLineIds }, { receiptLineId: receiptLineIds }] },
          foreignStoreLeg,
        ],
      },
    }),
    ids.adjustmentLineIds.length === 0 ? 0 : tx.inventoryMovement.count({ where: { adjustmentLineId: adjustmentLineIds, ...foreignStoreLeg } }),
  ]);
  const crossStoreMovementCount = orderLegs + purchaseLegs + adjustmentLegs;
  if (crossStoreMovementCount > 0) {
    blockers.push({
      kind: 'CROSS_STORE_INVENTORY_MOVEMENTS',
      count: crossStoreMovementCount,
      message: `${crossStoreMovementCount} inventory ledger entr(y/ies) of this store's orders, purchases or adjustments also changed another store's stock (goods transited elsewhere). Removing them would corrupt the other store's balance history, so permanent deletion is blocked.`,
    });
  }

  // 4. Foreign records that hold this store's rows with RESTRICT/cascade
  // relationships — deleting the store's rows would corrupt the foreign record.
  const [foreignReadyParcelMemberships, foreignRackOutOrders, foreignPaymentBatchMemberships, ownBatchForeignOrders, foreignCourierAssociations, foreignAccountingExpenses, foreignAccountingBatches] = await Promise.all([
    ids.orderIds.length === 0 ? 0 : tx.readyParcelBatchOrder.count({ where: { orderId: orderIds, batch: { storeId: { not: storeId } } } }),
    ids.readyParcelBatchIds.length === 0 ? 0 : tx.order.count({ where: { storeId: { not: storeId }, readyParcelRackOutBatchId: { in: ids.readyParcelBatchIds } } }),
    ids.orderIds.length === 0 ? 0 : tx.paymentBatchOrder.count({ where: { orderId: orderIds, paymentBatch: { storeId: { not: storeId } } } }),
    ids.paymentBatchIds.length === 0 ? 0 : tx.paymentBatchOrder.count({ where: { paymentBatchId: { in: ids.paymentBatchIds }, order: { storeId: { not: storeId } } } }),
    ids.courierPaymentIds.length === 0 ? 0 : tx.orderPaymentAssociation.count({ where: { courierPaymentId: { in: ids.courierPaymentIds }, NOT: { orderId: orderIds } } }),
    ids.accountingBatchIds.length === 0 ? 0 : tx.expense.count({ where: { storeId: { not: storeId }, accountingBatchId: { in: ids.accountingBatchIds } } }),
    ids.accountingBatchIds.length === 0 ? 0 : tx.paymentBatch.count({ where: { storeId: { not: storeId }, accountingBatchId: { in: ids.accountingBatchIds } } }),
  ]);
  if (foreignReadyParcelMemberships + foreignRackOutOrders > 0) {
    blockers.push({
      kind: 'FOREIGN_READY_PARCEL_BATCHES',
      count: foreignReadyParcelMemberships + foreignRackOutOrders,
      message: `Ready-parcel batches in other stores still reference this store's orders. Removing them would alter another store's dispatch history, so permanent deletion is blocked.`,
    });
  }
  if (foreignPaymentBatchMemberships + ownBatchForeignOrders > 0) {
    blockers.push({
      kind: 'CROSS_STORE_PAYMENT_BATCHES',
      count: foreignPaymentBatchMemberships + ownBatchForeignOrders,
      message: `Payment batches link this store's orders with another store's batch records. Removing either side would rewrite the other store's collection history, so permanent deletion is blocked.`,
    });
  }
  if (foreignCourierAssociations > 0) {
    blockers.push({
      kind: 'FOREIGN_COURIER_PAYMENT_ASSOCIATIONS',
      count: foreignCourierAssociations,
      message: `${foreignCourierAssociations} order payment association(s) in other stores point at this store's courier payments. Permanent deletion is blocked while they exist.`,
    });
  }
  if (foreignAccountingExpenses + foreignAccountingBatches > 0) {
    blockers.push({
      kind: 'FOREIGN_ACCOUNTING_REFERENCES',
      count: foreignAccountingExpenses + foreignAccountingBatches,
      message: `Other stores' expenses or payment batches are accounted inside this store's accounting batches. Permanent deletion is blocked while they exist.`,
    });
  }

  // 5. Cross-store purchase receipts (a receipt booked at this store against
  // another store's purchase, or receipt lines reaching into other purchases).
  const [foreignPurchaseReceipts, foreignReceiptLines] = await Promise.all([
    ids.purchaseIds.length === 0 ? 0 : tx.purchaseReceipt.count({ where: { storeId, purchaseId: { notIn: ids.purchaseIds } } }),
    ids.purchaseLineIds.length === 0 ? 0 : tx.purchaseReceiptLine.count({
      where: { purchaseLineId: { in: ids.purchaseLineIds }, receiptId: { notIn: ids.receiptIds } },
    }),
  ]);
  if (foreignPurchaseReceipts + foreignReceiptLines > 0) {
    blockers.push({
      kind: 'CROSS_STORE_PURCHASE_RECEIPTS',
      count: foreignPurchaseReceipts + foreignReceiptLines,
      message: `Purchase receipts cross between this store and another store. Deleting them would remove the other store's receiving history, so permanent deletion is blocked.`,
    });
  }

  // 6. Storefront payments: site-owned financial records that also restrict
  // order deletion at the database level.
  const ecommercePayments = ids.orderIds.length === 0 ? 0 : await tx.ecommercePayment.count({
    where: { orderId: { in: ids.orderIds } },
  });
  if (ecommercePayments > 0) {
    blockers.push({
      kind: 'ECOMMERCE_PAYMENTS',
      count: ecommercePayments,
      message: `${ecommercePayments} online payment record(s) exist for this store's storefront orders. They belong to the storefront's financial history and cannot be removed by a store purge, so permanent deletion is blocked.`,
    });
  }

  return blockers;
}

/** Counts of store-owned records a purge would remove (for the preview UI). */
async function countPurgeRecords(tx: Tx, ids: PurgeIds) {
  const orderIds = ids.orderIds.length ? { in: ids.orderIds } : { in: [] as string[] };
  const [movements, balances, notifications, activityEntries, ecommerceOrders] = await Promise.all([
    tx.inventoryMovement.count({
      where: {
        OR: [
          { orderLineId: ids.orderLineIds.length ? { in: ids.orderLineIds } : { in: [] } },
          { purchaseLineId: ids.purchaseLineIds.length ? { in: ids.purchaseLineIds } : { in: [] } },
          { receiptLineId: ids.receiptLineIds.length ? { in: ids.receiptLineIds } : { in: [] } },
          { adjustmentLineId: ids.adjustmentLineIds.length ? { in: ids.adjustmentLineIds } : { in: [] } },
          { transferLineId: ids.transferLineIds.length ? { in: ids.transferLineIds } : { in: [] } },
        ],
      },
    }),
    tx.inventoryBalance.count({ where: { storeId: ids.storeId } }),
    tx.notification.count({ where: { storeId: ids.storeId } }),
    tx.activityLog.count({ where: { storeId: ids.storeId } }),
    tx.ecommerceOrder.count({ where: { orderId: orderIds } }),
  ]);
  return {
    orders: ids.orderIds.length,
    orderLines: ids.orderLineIds.length,
    purchases: ids.purchaseIds.length,
    receipts: ids.receiptIds.length,
    transfers: ids.transferIds.length,
    adjustments: ids.adjustmentIds.length,
    expenses: ids.expenseIds.length,
    paymentBatches: ids.paymentBatchIds.length,
    accountingBatches: ids.accountingBatchIds.length,
    stockBalances: balances,
    stockMovements: movements,
    racks: ids.rackIds.length,
    notifications,
    courierRecords: ids.courierAccountIds.length + ids.courierPaymentIds.length,
    communicationAccounts: 0, // filled by caller when needed
    userAssignments: 0,
    activityEntries,
    ecommerceOrders,
  };
}

/** Full purge preview for the permanent-deletion dialog. */
export async function buildStorePurgePreview(tx: Tx, storeId: string): Promise<StorePurgePreview> {
  const store = await tx.store.findUnique({
    where: { id: storeId },
    select: { id: true, name: true, code: true, deletedAt: true },
  });
  if (!store) throw new DomainError('Store not found.', 'NOT_FOUND');
  const ids = await collectPurgeIds(tx, storeId);
  const [blockers, counts, communicationAccounts, userAssignments] = await Promise.all([
    findPurgeBlockers(tx, ids),
    countPurgeRecords(tx, ids),
    tx.communicationAccount.count({ where: { storeId } }),
    tx.userStoreRole.count({ where: { storeId } }),
  ]);
  return {
    store: { id: store.id, name: store.name, code: store.code },
    counts: {
      orders: counts.orders,
      purchases: counts.purchases,
      transfers: counts.transfers,
      adjustments: counts.adjustments,
      expenses: counts.expenses,
      paymentBatches: counts.paymentBatches,
      accountingBatches: counts.accountingBatches,
      stockBalances: counts.stockBalances,
      stockMovements: counts.stockMovements,
      racks: counts.racks,
      notifications: counts.notifications,
      courierRecords: counts.courierRecords,
      communicationAccounts,
      userAssignments,
      activityEntries: counts.activityEntries,
    },
    blockers,
    canPurge: Boolean(store.deletedAt) && blockers.length === 0,
  };
}

/**
 * Executes the purge inside the caller's transaction. The caller has already
 * validated the lifecycle state and the typed confirmation; this function
 * re-checks the blockers (inside the same transaction) and removes every
 * store-owned record in FK-safe order. Throws STORE_PURGE_BLOCKED with the
 * explanations when a cross-store dependency refuses the purge.
 */
export async function purgeStoreTx(
  tx: Tx,
  user: SessionUser,
  store: { id: string; name: string; code: string },
): Promise<StorePurgePreview['counts']> {
  const storeId = store.id;
  const ids = await collectPurgeIds(tx, storeId);
  const blockers = await findPurgeBlockers(tx, ids);
  if (blockers.length > 0) {
    throw new DomainError(
      `This store cannot be permanently deleted yet. ${blockers.map((blocker) => blocker.message).join(' ')}`,
      'STORE_PURGE_BLOCKED',
      { details: { blockers } },
    );
  }
  const counts = await countPurgeRecords(tx, ids);
  const communicationAccounts = await tx.communicationAccount.count({ where: { storeId } });
  const userAssignments = await tx.userStoreRole.count({ where: { storeId } });

  const inOrNone = (list: string[]) => ({ in: list });
  const courierEventRows = await tx.courierEvent.findMany({
    where: {
      OR: [
        { orderId: inOrNone(ids.orderIds) },
        { storeId, orderId: null },
      ],
    },
    select: { id: true },
  });
  const courierEventIds = courierEventRows.map((row) => row.id);

  // A. Courier intake data first: webhook requests and events reference the
  // store, its accounts and its orders, and would otherwise be left orphaned
  // when the order links are nulled by later steps.
  await tx.courierWebhookRequest.deleteMany({
    where: {
      OR: [
        { storeId },
        { courierAccountId: inOrNone(ids.courierAccountIds) },
        { courierEventId: inOrNone(courierEventIds) },
        { orderId: inOrNone(ids.orderIds) },
      ],
    },
  });
  await tx.courierEvent.deleteMany({ where: { id: inOrNone(courierEventIds) } });

  // B. Inventory ledger rows of this store's documents. Typed line FKs are
  // NO ACTION, so every movement must go before its document line.
  await tx.inventoryMovement.deleteMany({
    where: {
      OR: [
        { orderLineId: inOrNone(ids.orderLineIds) },
        { purchaseLineId: inOrNone(ids.purchaseLineIds) },
        { receiptLineId: inOrNone(ids.receiptLineIds) },
        { adjustmentLineId: inOrNone(ids.adjustmentLineIds) },
        { transferLineId: inOrNone(ids.transferLineIds) },
      ],
    },
  });

  // C. Loose store references on records that belong to OTHER stores (their
  // order once transited through this store). The records stay; only the
  // dangling pointer to the purged store is cleared. (Optional foreign keys
  // are nulled by the database itself when the store row is deleted.)
  await tx.orderLine.updateMany({ where: { transitStoreId: storeId }, data: { transitStoreId: null } });
  await tx.returnEntry.updateMany({ where: { transitStoreId: storeId }, data: { transitStoreId: null } });
  await tx.exchangeLink.updateMany({ where: { transitStoreId: storeId }, data: { transitStoreId: null } });
  await tx.inventoryAdjustmentLine.updateMany({ where: { storeId }, data: { storeId: null } });
  await tx.ecommerceSiteConfig.updateMany({ where: { orderStoreId: storeId }, data: { orderStoreId: null } });

  // D. Order-side rows that hold RESTRICT references to the orders/lines.
  await tx.refund.deleteMany({ where: { orderId: inOrNone(ids.orderIds) } });
  await tx.returnEntry.deleteMany({ where: { OR: [{ orderId: inOrNone(ids.orderIds) }, { orderLineId: inOrNone(ids.orderLineIds) }] } });
  await tx.exchangeLink.deleteMany({
    where: {
      OR: [
        { originalOrderId: inOrNone(ids.orderIds) },
        { exchangeOrderId: inOrNone(ids.orderIds) },
        { originalLineId: inOrNone(ids.orderLineIds) },
      ],
    },
  });
  await tx.courierConsignment.deleteMany({ where: { orderId: inOrNone(ids.orderIds) } });
  await tx.courierStatusOverride.deleteMany({ where: { orderId: inOrNone(ids.orderIds) } });
  await tx.orderPaymentAssociation.deleteMany({
    where: { OR: [{ orderId: inOrNone(ids.orderIds) }, { courierPaymentId: inOrNone(ids.courierPaymentIds) }] },
  });
  await tx.readyParcelBatchOrder.deleteMany({
    where: { OR: [{ orderId: inOrNone(ids.orderIds) }, { batchId: inOrNone(ids.readyParcelBatchIds) }] },
  });
  // Break the order → ready-parcel-batch cycle before either side is deleted.
  await tx.order.updateMany({ where: { id: inOrNone(ids.orderIds) }, data: { readyParcelRackOutBatchId: null } });
  // Pre-existing cache rows of this store's orders; the order-delete trigger
  // enqueues fresh invalidations afterwards so storefront caches drop them.
  await tx.orderCacheOutbox.deleteMany({ where: { orderId: inOrNone(ids.orderIds) } });

  // E. Orders. Cascades cover lines, status history, delivery logs, labels,
  // collectables, collections, charges and the storefront order mirror;
  // optional references (notifications, conversations, idempotency records)
  // are set null by the database.
  await tx.order.deleteMany({ where: { id: inOrNone(ids.orderIds) } });

  // F. Purchasing (receipt lines first — they reference purchase lines with
  // NO ACTION — then receipts, lines and headers).
  await tx.purchaseReceiptLine.deleteMany({
    where: { OR: [{ receiptId: inOrNone(ids.receiptIds) }, { purchaseLineId: inOrNone(ids.purchaseLineIds) }] },
  });
  await tx.purchaseReceipt.deleteMany({ where: { id: inOrNone(ids.receiptIds) } });
  await tx.purchaseLine.deleteMany({ where: { purchaseId: inOrNone(ids.purchaseIds) } });
  await tx.purchase.deleteMany({ where: { id: inOrNone(ids.purchaseIds) } });

  // G. Transfers (lines cascade from the transfer, but the movements that
  // referenced them are already gone, so either order is safe — explicit).
  await tx.transferLine.deleteMany({ where: { transferId: inOrNone(ids.transferIds) } });
  await tx.transfer.deleteMany({ where: { id: inOrNone(ids.transferIds) } });

  // H. Inventory documents and projections.
  await tx.inventoryAdjustmentLine.deleteMany({ where: { adjustmentId: inOrNone(ids.adjustmentIds) } });
  await tx.inventoryAdjustment.deleteMany({ where: { id: inOrNone(ids.adjustmentIds) } });
  await tx.rackPending.deleteMany({ where: { storeId } });
  await tx.rackStock.deleteMany({ where: { rackId: inOrNone(ids.rackIds) } });
  await tx.inventoryRack.deleteMany({ where: { id: inOrNone(ids.rackIds) } });
  // Every balance row of this store, including zero-quantity rows: the
  // projection belongs to the store that is being removed.
  await tx.inventoryBalance.deleteMany({ where: { storeId } });
  await tx.readyParcelBatchEvent.deleteMany({ where: { batchId: inOrNone(ids.readyParcelBatchIds) } });
  await tx.readyParcelBatch.deleteMany({ where: { id: inOrNone(ids.readyParcelBatchIds) } });

  // I. Financial records. Batch membership rows first, then the documents.
  await tx.paymentBatchOrder.deleteMany({ where: { paymentBatchId: inOrNone(ids.paymentBatchIds) } });
  await tx.paymentBatch.deleteMany({ where: { id: inOrNone(ids.paymentBatchIds) } });
  await tx.expense.deleteMany({ where: { id: inOrNone(ids.expenseIds) } });
  await tx.accountingBatch.deleteMany({ where: { id: inOrNone(ids.accountingBatchIds) } });

  // J. Courier accounts and payments (associations went with the orders).
  await tx.courierPayment.deleteMany({ where: { id: inOrNone(ids.courierPaymentIds) } });
  await tx.courierAccount.deleteMany({ where: { id: inOrNone(ids.courierAccountIds) } });

  // K. Notifications and store-scoped communication accounts (identities,
  // conversations, messages, read states and attachments cascade from the
  // account; conversations of other stores that referenced this store's
  // orders keep existing with their order link set null).
  await tx.notification.deleteMany({ where: { storeId } });
  await tx.communicationAccount.deleteMany({ where: { storeId } });

  // L. User-store assignments (explicit — the cascade would also do it) and
  // the store's scoped activity history. The purge itself is audited globally
  // below, without retaining any operational data.
  await tx.userStoreRole.deleteMany({ where: { storeId } });
  await tx.activityLog.deleteMany({ where: { storeId } });

  // M. The store row itself. Cascades remove delivery-charge groups and
  // districts, print-document settings, the store payment config and the
  // storefront site bindings; SET NULL clears any remaining optional store
  // reference on surviving records.
  await tx.store.delete({ where: { id: storeId } });

  const purgedCounts: StorePurgePreview['counts'] = {
    orders: counts.orders,
    purchases: counts.purchases,
    transfers: counts.transfers,
    adjustments: counts.adjustments,
    expenses: counts.expenses,
    paymentBatches: counts.paymentBatches,
    accountingBatches: counts.accountingBatches,
    stockBalances: counts.stockBalances,
    stockMovements: counts.stockMovements,
    racks: counts.racks,
    notifications: counts.notifications,
    courierRecords: counts.courierRecords,
    communicationAccounts,
    userAssignments,
    activityEntries: counts.activityEntries,
  };

  await recordActivity(tx, user, {
    module: 'stores',
    action: 'PERMANENT_DELETE',
    entityType: 'Store',
    entityId: storeId,
    entityRef: store.code,
    storeId: null,
    reason: `Store "${store.name}" (${store.code}) was permanently deleted after confirmation.`,
    beforeData: { name: store.name, code: store.code },
    afterData: { purgedRecords: purgedCounts },
  });

  return purgedCounts;
}
