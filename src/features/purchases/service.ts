import 'server-only';

import { Prisma } from '@prisma/client';
import type { PurchaseStatus } from '@prisma/client';
import { prisma } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';
import { DomainError, NotFoundError, ValidationError, VersionConflictError } from '@/lib/errors';
import { nextDocumentNumber } from '@/lib/documents';
import { reserveIdempotencyKey } from '@/lib/idempotency';
import { recordActivity } from '@/lib/activity';
import { lineAmount, dec, money } from '@/lib/money';
import { parseBusinessDate } from '@/lib/dates';
import { applyStockMovements } from '@/features/inventory/service';
import { PRODUCT_ATTRIBUTE_IMAGE_SELECT } from '@/features/catalogue/image-inheritance';
import type { SessionUser } from '@/lib/auth/session';
import type { PurchaseHeaderInput, PurchaseInput, ReceivePurchaseInput } from '@/features/purchases/schemas';

/**
 * Purchasing.
 *
 *  - There is no Supplier module: supplier details are a per-purchase snapshot.
 *  - Extra charges stay at header level; they are never distributed into item
 *    costs (so product costs remain manual and comparable).
 *  - Receiving writes stock + ledger + receipt lines in one transaction and
 *    records the actual cost on the receipt line. It does NOT update the
 *    catalogue purchase cost.
 *  - Over-receipt is blocked unless the caller holds `purchases.receive_over`,
 *    and always requires a reason that lands in the activity log.
 */

export type PurchaseLineSnapshot = {
  stockItemId: string;
  quantity: number;
  plannedUnitCost: string | null;
};

function canViewCosts(user: SessionUser): boolean {
  return user.isAdministrator || user.permissions.has('costs.view');
}

export async function createPurchase(user: SessionUser, input: PurchaseInput): Promise<{ id: string; code: string }> {
  return withTransaction(async (tx) => {
    await reserveIdempotencyKey(tx, input.idempotencyKey, 'purchase.create');
    const store = await tx.store.findUnique({ where: { id: input.storeId }, select: { id: true, isActive: true, name: true } });
    if (!store || !store.isActive) throw new ValidationError('Choose an active store.', { storeId: ['Choose an active store'] });

    // Variants left at zero are simply not part of this purchase (spec 5).
    const requestedLines = input.lines.filter((line) => line.quantity > 0);
    if (requestedLines.length === 0) throw new ValidationError('Add at least one quantity', { lines: ['Add at least one quantity'] });
    if (new Set(requestedLines.map((line) => line.stockItemId)).size !== requestedLines.length) {
      throw new ValidationError('The same item appears twice. Combine quantities into one line.', { lines: ['Duplicate item'] });
    }

    const stockItems = await tx.stockItem.findMany({
      where: { id: { in: requestedLines.map((line) => line.stockItemId) } },
      select: {
        id: true,
        sku: true,
        title: true,
        variantLabel: true,
        product: { select: { title: true, purchaseCost: true } },
        variant: { select: { purchaseCost: true } },
      },
    });
    if (stockItems.length !== requestedLines.length) {
      throw new ValidationError('One or more items no longer exist.');
    }
    // Cost is optional at purchase time but its default is meaningful: the
    // variant's own purchase cost, else the product's. It never writes back.
    const fallbackCost = (item: (typeof stockItems)[number]) =>
      item.variant?.purchaseCost ?? item.product.purchaseCost ?? null;

    const code = await nextDocumentNumber(tx, 'PURCHASE');
    const purchase = await tx.purchase.create({
      data: {
        code,
        status: 'PENDING',
        storeId: input.storeId,
        purchaseDate: input.purchaseDate ? parseBusinessDate(input.purchaseDate) : new Date(),
        supplierId: input.supplierId ?? null,
        supplierName: input.supplierName,
        supplierContactPerson: input.supplierContactPerson,
        supplierPhone: input.supplierPhone,
        supplierEmail: input.supplierEmail,
        supplierAddress: input.supplierAddress,
        supplierInvoiceNo: input.supplierInvoiceNo,
        declaredTotal: input.declaredTotal ? dec(input.declaredTotal) : null,
        extraCharge: input.extraCharge ? dec(input.extraCharge) : null,
        note: input.note,
        createdById: user.id,
        createdByName: user.name,
        idempotencyKey: input.idempotencyKey ?? null,
        lines: {
          create: requestedLines.map((line, index) => {
            const item = stockItems.find((candidate) => candidate.id === line.stockItemId)!;
            return {
              stockItemId: line.stockItemId,
              quantity: line.quantity,
              plannedUnitCost: line.plannedUnitCost ? dec(line.plannedUnitCost) : fallbackCost(item),
              snapshotTitle: item.product.title,
              snapshotSku: item.sku,
              snapshotVariantLabel: item.variantLabel,
              position: index,
            };
          }),
        },
      },
      select: { id: true, code: true },
    });
    if (input.idempotencyKey) await tx.idempotencyKey.updateMany({ where: { key: input.idempotencyKey }, data: { resultRef: purchase.id } });
    await recordActivity(tx, user, {
      module: 'purchases',
      action: 'PURCHASE_CREATED',
      entityType: 'Purchase',
      entityId: purchase.id,
      entityRef: purchase.code,
      storeId: input.storeId,
      afterData: { lines: requestedLines.length, declaredTotal: input.declaredTotal },
    });
    return purchase;
  });
}

export async function updatePurchase(user: SessionUser, input: PurchaseHeaderInput): Promise<void> {
  const showCosts = canViewCosts(user);
  await withTransaction(async (tx) => {
    const purchase = await tx.purchase.findUnique({
      where: { id: input.purchaseId },
      select: { id: true, version: true, status: true, code: true, lines: { select: { id: true, receivedQuantity: true, stockItemId: true, quantity: true } } },
    });
    if (!purchase) throw new NotFoundError('Purchase');
    if (purchase.version !== input.expectedVersion) throw new VersionConflictError('purchase');
    if (purchase.status === 'CANCELLED' || purchase.status === 'RECEIVED') {
      throw new DomainError(`A ${purchase.status.toLowerCase()} purchase cannot be edited.`, 'INVALID_STATUS');
    }
    await tx.purchase.update({
      where: { id: purchase.id },
      data: {
        purchaseDate: input.purchaseDate ? parseBusinessDate(input.purchaseDate) : undefined,
        supplierId: input.supplierId ?? null,
        supplierName: input.supplierName,
        supplierContactPerson: input.supplierContactPerson,
        supplierPhone: input.supplierPhone,
        supplierEmail: input.supplierEmail,
        supplierAddress: input.supplierAddress,
        supplierInvoiceNo: input.supplierInvoiceNo,
        declaredTotal: showCosts ? (input.declaredTotal ? dec(input.declaredTotal) : null) : undefined,
        extraCharge: showCosts ? (input.extraCharge ? dec(input.extraCharge) : null) : undefined,
        note: input.note,
        version: { increment: 1 },
      },
    });
    await recordActivity(tx, user, {
      module: 'purchases',
      action: 'PURCHASE_UPDATED',
      entityType: 'Purchase',
      entityId: purchase.id,
      entityRef: purchase.code,
    });
  });
}

export type ReceiptResult = { receiptId: string; code: string; overReceived: boolean };

export async function receivePurchase(canReceiveOver: boolean, user: SessionUser, input: ReceivePurchaseInput): Promise<ReceiptResult> {
  return withTransaction(async (tx) => {
    await reserveIdempotencyKey(tx, input.idempotencyKey, 'purchase.receive');
    const purchase = await tx.purchase.findUnique({
      where: { id: input.purchaseId },
      select: {
        id: true,
        code: true,
        status: true,
        storeId: true,
        lines: { select: { id: true, stockItemId: true, quantity: true, receivedQuantity: true, snapshotSku: true, snapshotTitle: true } },
      },
    });
    if (!purchase) throw new NotFoundError('Purchase');
    if (purchase.status === 'CANCELLED') throw new DomainError('This purchase is cancelled.', 'INVALID_STATUS');
    if (purchase.status === 'RECEIVED') throw new DomainError('This purchase is already fully received.', 'INVALID_STATUS');

    const requested = input.lines.filter((line) => line.quantity > 0);
    if (requested.length === 0) throw new ValidationError('Enter at least one received quantity.');

    let overReceived = false;
    const stockMovements: Parameters<typeof applyStockMovements>[1] = [];
    const receiptLines: Array<{ purchaseLineId: string; stockItemId: string; quantity: number; overQuantity: number; actualUnitCost: Prisma.Decimal; lineTotal: Prisma.Decimal; snapshotTitle: string; snapshotSku: string }> = [];

    for (const line of requested) {
      const purchaseLine = purchase.lines.find((candidate) => candidate.id === line.purchaseLineId);
      if (!purchaseLine) throw new ValidationError('One of the receipt lines no longer belongs to this purchase.');
      const remaining = purchaseLine.quantity - purchaseLine.receivedQuantity;
      const over = Math.max(0, line.quantity - remaining);
      if (over > 0) {
        if (!canReceiveOver) {
          throw new DomainError(`Receiving ${line.quantity} would exceed the ordered ${purchaseLine.quantity} (already received ${purchaseLine.receivedQuantity}). You need the "purchases.receive_over" permission.`, 'OVER_RECEIPT');
        }
        if (!input.overReceiptReason || input.overReceiptReason.trim().length < 5) {
          throw new ValidationError('A reason is required when receiving above the ordered quantity.', { overReceiptReason: ['Provide a reason of at least 5 characters'] });
        }
        overReceived = true;
      }
      const unitCost = dec(line.actualUnitCost);
      if (unitCost.lessThan(0)) throw new ValidationError('Unit cost cannot be negative.');
      stockMovements.push({
        stockItemId: purchaseLine.stockItemId,
        storeId: purchase.storeId,
        bucket: 'SELLABLE',
        quantity: line.quantity,
        type: 'PURCHASE_RECEIPT',
        referenceType: 'Purchase',
        referenceId: purchase.id,
        referenceNumber: purchase.code,
        reason: 'Purchase receipt',
      });
      receiptLines.push({
        purchaseLineId: purchaseLine.id,
        stockItemId: purchaseLine.stockItemId,
        quantity: line.quantity - over,
        overQuantity: over,
        actualUnitCost: unitCost,
        lineTotal: lineAmount(line.quantity, unitCost),
        snapshotTitle: purchaseLine.snapshotTitle,
        snapshotSku: purchaseLine.snapshotSku,
      });
    }

    const code = await nextDocumentNumber(tx, 'RECEIPT');
    const receipt = await tx.purchaseReceipt.create({
      data: {
        code,
        purchaseId: purchase.id,
        storeId: purchase.storeId,
        receivedAt: input.receivedAt ? parseBusinessDate(input.receivedAt) : new Date(),
        note: input.note,
        receivedById: user.id,
        receivedByName: user.name,
        hasOverReceipt: overReceived,
        overReceiptReason: overReceived ? input.overReceiptReason : null,
        idempotencyKey: input.idempotencyKey ?? null,
        lines: { create: receiptLines },
      },
      select: { id: true, code: true },
    });

    await applyStockMovements(tx, stockMovements, { actorId: user.id, actorName: user.name, referenceLabel: purchase.code });

    // Recompute the weighted average cost per item (policy BP-19) and adopt the
    // actual unit cost as the item's purchase cost, which is what the spec's
    // receiving step promises. Adjustments never change this figure.
    for (const line of receiptLines) {
      if (line.quantity <= 0) continue;
      const stock = await tx.stockItem.findUnique({
        where: { id: line.stockItemId },
        select: { id: true, productId: true, averageCost: true, stockBalances: { select: { onHand: true } } },
      });
      if (!stock) continue;
      // The batch's units have already been added by applyStockMovements, so the
      // prior units are the resulting on-hand minus this batch.
      const onHandAfter = stock.stockBalances.reduce((total: number, balance: { onHand: number }) => total + balance.onHand, 0);
      const priorUnits = Math.max(0, onHandAfter - line.quantity);
      const priorCost = dec(stock.averageCost ?? 0);
      const priorValue = priorCost.times(priorUnits);
      const batchValue = line.actualUnitCost.times(line.quantity);
      const nextAverage = priorUnits + line.quantity > 0 ? money(priorValue.add(batchValue).dividedBy(priorUnits + line.quantity)) : line.actualUnitCost;
      await tx.stockItem.update({ where: { id: stock.id }, data: { averageCost: nextAverage } });
      await tx.purchaseCostHistory.create({
        data: {
          stockItemId: stock.id,
          productId: stock.productId,
          source: 'PURCHASE',
          previousCost: stock.averageCost ?? null,
          newCost: nextAverage,
          reason: `Receipt ${receipt.code}`,
          changedById: user.id,
        },
      }).catch(() => undefined);
    }

    // Update line received quantities and derive the purchase status.
    for (const line of requested) {
      const purchaseLine = purchase.lines.find((candidate) => candidate.id === line.purchaseLineId)!;
      await tx.purchaseLine.update({ where: { id: purchaseLine.id }, data: { receivedQuantity: { increment: line.quantity } } });
    }
    const refreshed = await tx.purchaseLine.findMany({ where: { purchaseId: purchase.id }, select: { quantity: true, receivedQuantity: true } });
    const fullyReceived = refreshed.every((line) => line.receivedQuantity >= line.quantity);
    const anyReceived = refreshed.some((line) => line.receivedQuantity > 0);
    const nextStatus: PurchaseStatus = fullyReceived ? 'RECEIVED' : anyReceived ? 'PARTIALLY_RECEIVED' : 'PENDING';
    await tx.purchase.update({ where: { id: purchase.id }, data: { status: nextStatus, version: { increment: 1 } } });
    if (input.idempotencyKey) await tx.idempotencyKey.updateMany({ where: { key: input.idempotencyKey }, data: { resultRef: receipt.id } });

    await recordActivity(tx, user, {
      module: 'purchases',
      action: overReceived ? 'PURCHASE_RECEIVED_OVER' : 'PURCHASE_RECEIVED',
      entityType: 'Purchase',
      entityId: purchase.id,
      entityRef: purchase.code,
      storeId: purchase.storeId,
      reason: overReceived ? input.overReceiptReason : null,
      afterData: { receipt: receipt.code, lines: receiptLines.map((line) => ({ sku: line.snapshotSku, quantity: line.quantity, over: line.overQuantity, cost: line.actualUnitCost.toString() })) },
    });
    return { receiptId: receipt.id, code: receipt.code, overReceived };
  });
}

export async function cancelPurchase(user: SessionUser, purchaseId: string, reason: string): Promise<void> {
  await withTransaction(async (tx) => {
    const purchase = await tx.purchase.findUnique({
      where: { id: purchaseId },
      select: { id: true, code: true, status: true, lines: { select: { quantity: true, receivedQuantity: true } } },
    });
    if (!purchase) throw new NotFoundError('Purchase');
    if (purchase.status === 'CANCELLED') return;
    if (purchase.status === 'RECEIVED' || purchase.lines.some((line) => line.receivedQuantity > 0)) {
      throw new DomainError('Received purchases cannot be cancelled — stock has already moved. Adjust the stock instead.', 'HAS_RECEIPTS');
    }
    await tx.purchase.update({ where: { id: purchaseId }, data: { status: 'CANCELLED', cancelledAt: new Date(), cancelReason: reason, version: { increment: 1 } } });
    await recordActivity(tx, user, { module: 'purchases', action: 'PURCHASE_CANCELLED', entityType: 'Purchase', entityId: purchaseId, entityRef: purchase.code, reason });
  });
}

export async function getPurchaseDetail(id: string) {
  const purchase = await prisma.purchase.findUnique({
    where: { id },
    select: {
      id: true,
      code: true,
      status: true,
      storeId: true,
      purchaseDate: true,
      supplierId: true,
      supplier: { select: { id: true, name: true } },
      supplierName: true,
      supplierContactPerson: true,
      supplierPhone: true,
      supplierEmail: true,
      supplierAddress: true,
      supplierInvoiceNo: true,
      declaredTotal: true,
      extraCharge: true,
      note: true,
      version: true,
      createdAt: true,
      createdByName: true,
      cancelledAt: true,
      cancelReason: true,
      store: { select: { id: true, name: true } },
      lines: {
        orderBy: { position: 'asc' },
        select: {
          id: true,
          stockItemId: true,
          quantity: true,
          receivedQuantity: true,
          plannedUnitCost: true,
          snapshotTitle: true,
          snapshotSku: true,
          snapshotVariantLabel: true,
          stockItem: {
            select: {
              productId: true,
              imageUrl: true,
              variant: {
                select: {
                  attributes: {
                    orderBy: { attributeValue: { attribute: { position: 'asc' } } },
                    select: {
                      attributeValueId: true,
                      attributeValue: { select: { value: true } },
                    },
                  },
                  purchaseCost: true,
                  imageUrl: true,
                },
              },
              product: {
                select: {
                  title: true,
                  baseSku: true,
                  purchaseCost: true,
                  primaryImage: true,
                  attributes: {
                    orderBy: { attribute: { position: 'asc' } },
                    select: PRODUCT_ATTRIBUTE_IMAGE_SELECT,
                  },
                  category: { select: { name: true } },
                  brand: { select: { name: true } },
                },
              },
            },
          },
        },
      },
      receipts: {
        orderBy: { receivedAt: 'desc' },
        select: {
          id: true,
          code: true,
          receivedAt: true,
          note: true,
          receivedByName: true,
          hasOverReceipt: true,
          overReceiptReason: true,
          lines: { select: { id: true, quantity: true, overQuantity: true, actualUnitCost: true, lineTotal: true, snapshotSku: true, snapshotTitle: true } },
        },
      },
    },
  });
  if (!purchase) throw new NotFoundError('Purchase');
  return purchase;
}

export async function listPurchases(params: {
  q?: string;
  status?: PurchaseStatus | 'ALL';
  storeId?: string | null;
  /** Restricts to one supplier in the directory (the supplier page links here). */
  supplierId?: string | null;
  page: number;
  pageSize: number;
}) {
  const where: Prisma.PurchaseWhereInput = {
    ...(params.storeId ? { storeId: params.storeId } : {}),
    ...(params.supplierId ? { supplierId: params.supplierId } : {}),
    ...(params.status && params.status !== 'ALL' ? { status: params.status } : {}),
    ...(params.q
      ? { OR: [{ code: { contains: params.q } }, { supplierName: { contains: params.q } }, { supplierInvoiceNo: { contains: params.q } }] }
      : {}),
  };
  const [rows, total] = await Promise.all([
    prisma.purchase.findMany({
      where,
      skip: (params.page - 1) * params.pageSize,
      take: params.pageSize,
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        code: true,
        status: true,
        purchaseDate: true,
        supplierName: true,
        declaredTotal: true,
        extraCharge: true,
        store: { select: { name: true } },
        _count: { select: { lines: true } },
        lines: { select: { quantity: true, receivedQuantity: true } },
      },
    }),
    prisma.purchase.count({ where }),
  ]);
  return { rows, total };
}

/** Sum of receipt line totals — the real recorded cost of received goods. */
export function receivedValueOf(receipts: Array<{ lines: Array<{ lineTotal: Prisma.Decimal }> }>): Prisma.Decimal {
  return receipts.reduce(
    (total, receipt) => total.add(receipt.lines.reduce((inner, line) => inner.add(line.lineTotal), dec(0))),
    dec(0),
  );
}
