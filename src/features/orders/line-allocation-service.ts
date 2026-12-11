import 'server-only';

import type { OrderInternalStatus, OrderLineStatus, Prisma } from '@prisma/client';
import type { Tx } from '@/lib/db';
import { canAccessStore, type SessionUser } from '@/lib/auth/session';
import { ConflictError, DomainError, ForbiddenError, NotFoundError, ValidationError, VersionConflictError } from '@/lib/errors';
import { recordActivity } from '@/lib/activity';
import { nextDocumentNumber } from '@/lib/documents';
import { reserveIdempotencyKey } from '@/lib/idempotency';
import { withTransaction } from '@/lib/db-utils';
import { applyStockMovements } from '@/features/inventory/service';
import type { StockMovementInput } from '@/features/inventory/types';
import { rederiveOrderStatus, splitOrderLine } from '@/features/orders/service';
import { canTransitionReturnDelivery, RETURN_DELIVERY_STATUS_LABELS, type ReturnDeliveryStatus } from '@/features/orders/status-rules';

export type TransitionLineAllocationInput = {
  orderId: string;
  orderLineId: string;
  expectedVersion?: number;
  idempotencyKey?: string | null;
  quantity: number;
  targetStatus: ReturnDeliveryStatus;
  storeId?: string | null;
  reason?: string | null;
  note?: string | null;
  receivedAt?: Date | null;
  returnEntryId?: string | null;
  exchangeLinkId?: string | null;
};

type SellableOrigin = {
  referenceType: string;
  referenceId: string;
  storeId: string;
  quantity: number;
};

type TransitionResult = {
  orderId: string;
  sourceLineId: string;
  allocationLineId: string;
  quantity: number;
  fromStatus: ReturnDeliveryStatus;
  targetStatus: ReturnDeliveryStatus;
  currentOrderStatus: OrderInternalStatus | null;
  relatedOrderIds: string[];
};

const humanize = (status: string) => status.replaceAll('_', ' ').toLowerCase();

const ALLOCATION_LINE_SELECT = {
  id: true,
  position: true,
  stockItemId: true,
  sku: true,
  quantity: true,
  status: true,
  returnedQuantity: true,
  restockedQuantity: true,
  damagedQuantity: true,
  exchangedQuantity: true,
  pendingInspectionQuantity: true,
  returnEntries: {
    orderBy: { createdAt: 'asc' },
    select: {
      id: true,
      code: true,
      quantity: true,
      status: true,
      receivedQuantity: true,
      receivedAt: true,
      restockedQuantity: true,
      damagedQuantity: true,
    },
  },
  exchangeLinks: {
    where: { status: { not: 'CANCELLED' } },
    select: {
      id: true,
      quantity: true,
      status: true,
      goodsReceivedQuantity: true,
      goodsReceivedAt: true,
      goodsReceivedById: true,
      goodsReceivedByName: true,
      goodsRestockedQuantity: true,
      goodsDamagedQuantity: true,
      exchangeOrderId: true,
    },
  },
} satisfies Prisma.OrderLineSelect;

type AllocationLine = Prisma.OrderLineGetPayload<{ select: typeof ALLOCATION_LINE_SELECT }>;

async function findAllocationLine(tx: Tx, orderId: string, lineId: string): Promise<AllocationLine | null> {
  return tx.orderLine.findFirst({ where: { id: lineId, orderId }, select: ALLOCATION_LINE_SELECT });
}

function hasPermission(user: SessionUser, permission: 'orders.dispatch' | 'returns.manage' | 'exchanges.manage'): boolean {
  return user.isAdministrator || user.permissions.has(permission);
}

function requireTransitionPermission(user: SessionUser, from: ReturnDeliveryStatus, to: ReturnDeliveryStatus): void {
  const required = from === 'EXCHANGE_PROCESSING' || from === 'EXCHANGED' || to === 'EXCHANGED'
    ? 'exchanges.manage'
    : from === 'DISPATCHED' && to === 'DELIVERED'
      ? 'orders.dispatch'
      : 'returns.manage';
  if (!hasPermission(user, required)) {
    throw new ForbiddenError(`You need ${required} permission to make this quantity status change.`);
  }
}

function effectiveReceived(entry: {
  quantity: number;
  receivedQuantity: number;
  receivedAt: Date | null;
  status: string;
}): number {
  if (entry.receivedQuantity > 0) return Math.min(entry.quantity, entry.receivedQuantity);
  if (entry.receivedAt && ['PENDING_INSPECTION', 'PARTIALLY_INSPECTED', 'INSPECTED', 'DAMAGED'].includes(entry.status)) {
    return entry.quantity;
  }
  return 0;
}

function legacyPendingDisposition(entry: {
  quantity: number;
  receivedQuantity: number;
  receivedAt: Date | null;
  status: string;
}): boolean {
  return Boolean(
    entry.receivedAt &&
      entry.receivedQuantity === 0 &&
      ['PENDING_INSPECTION', 'PARTIALLY_INSPECTED'].includes(entry.status),
  );
}

function finalReturnEntryStatus(quantity: number, received: number, restocked: number, damaged: number): string {
  if (received < quantity) return 'PARTIALLY_RECEIVED';
  if (restocked === quantity) return 'RESTOCKED';
  if (damaged === quantity) return 'DAMAGED';
  return 'RECEIVED';
}

function requirePositiveQuantity(quantity: number, available: number, sku: string): void {
  if (!Number.isInteger(quantity) || quantity <= 0 || quantity > available) {
    throw new DomainError(`${sku}: choose between 1 and ${Math.max(available, 0)} units.`, 'OUTCOME_EXCEEDS_QUANTITY');
  }
}

async function orderLineSellableOrigins(
  tx: Tx,
  input: {
    lineId: string;
    orderStoreId: string;
    stockItemId: string;
    status: 'RETURNED' | 'EXCHANGED';
    restockedQuantity: number;
  },
): Promise<SellableOrigin[]> {
  if (input.restockedQuantity <= 0) return [];

  const origins: SellableOrigin[] = [];
  let budget = input.restockedQuantity;
  const add = (origin: SellableOrigin, available: number) => {
    const quantity = Math.min(budget, Math.max(0, available));
    if (quantity <= 0) return;
    origins.push({ ...origin, quantity });
    budget -= quantity;
  };

  if (input.status === 'RETURNED') {
    const receipts = await tx.returnReceipt.findMany({
      where: {
        disposition: 'RESTOCKED',
        OR: [
          { allocationLineId: input.lineId },
          { allocationLineId: null, returnEntry: { orderLineId: input.lineId } },
        ],
      },
      orderBy: { receivedAt: 'asc' },
      select: { id: true, returnEntryId: true, storeId: true, quantity: true, allocationLineId: true },
    });
    const linked = receipts.filter((receipt) => receipt.allocationLineId !== null);
    const linkedIds = linked.map((receipt) => receipt.id);
    const linkedMovements = linkedIds.length
      ? await tx.inventoryMovement.findMany({
          where: { referenceType: 'ReturnReceipt', referenceId: { in: linkedIds }, bucket: 'SELLABLE' },
          select: { referenceId: true, quantity: true },
        })
      : [];
    const linkedNet = new Map<string, number>();
    for (const movement of linkedMovements) {
      linkedNet.set(movement.referenceId!, (linkedNet.get(movement.referenceId!) ?? 0) + movement.quantity);
    }
    for (const receipt of linked) {
      add(
        { referenceType: 'ReturnReceipt', referenceId: receipt.id, storeId: receipt.storeId, quantity: 0 },
        Math.min(receipt.quantity, linkedNet.get(receipt.id) ?? 0),
      );
    }

    const legacyReceipts = receipts.filter((receipt) => receipt.allocationLineId === null);
    const entryIds = [...new Set(legacyReceipts.map((receipt) => receipt.returnEntryId))];
    if (budget > 0 && entryIds.length > 0) {
      const entries = await tx.returnEntry.findMany({
        where: { id: { in: entryIds } },
        select: { id: true, restockedQuantity: true },
      });
      const entryBudget = new Map(entries.map((entry) => [entry.id, entry.restockedQuantity]));
      const legacyMovements = await tx.inventoryMovement.findMany({
        where: { referenceType: 'ReturnEntry', referenceId: { in: entryIds }, bucket: 'SELLABLE' },
        select: { referenceId: true, storeId: true, quantity: true },
      });
      const netByEntryStore = new Map<string, number>();
      for (const movement of legacyMovements) {
        const key = `${movement.referenceId}:${movement.storeId}`;
        netByEntryStore.set(key, (netByEntryStore.get(key) ?? 0) + movement.quantity);
      }
      for (const entryId of entryIds) {
        let remainingForEntry = entryBudget.get(entryId) ?? 0;
        const stores = [...new Set(legacyReceipts.filter((receipt) => receipt.returnEntryId === entryId).map((receipt) => receipt.storeId))];
        for (const storeId of stores) {
          const receiptQuantity = legacyReceipts
            .filter((receipt) => receipt.returnEntryId === entryId && receipt.storeId === storeId)
            .reduce((sum, receipt) => sum + receipt.quantity, 0);
          const available = Math.min(remainingForEntry, receiptQuantity, netByEntryStore.get(`${entryId}:${storeId}`) ?? 0);
          add({ referenceType: 'ReturnEntry', referenceId: entryId, storeId, quantity: 0 }, available);
          remainingForEntry -= available;
        }
      }
    }
  } else {
    const receipts = await tx.exchangeGoodsReceipt.findMany({
      where: {
        disposition: 'RESTOCKED',
        OR: [
          { allocationLineId: input.lineId },
          { allocationLineId: null, exchangeLink: { originalLineId: input.lineId } },
        ],
      },
      orderBy: { receivedAt: 'asc' },
      select: { id: true, exchangeLinkId: true, storeId: true, quantity: true, allocationLineId: true },
    });
    const linked = receipts.filter((receipt) => receipt.allocationLineId !== null);
    const linkedIds = linked.map((receipt) => receipt.id);
    const linkedMovements = linkedIds.length
      ? await tx.inventoryMovement.findMany({
          where: { referenceType: 'ExchangeGoodsReceipt', referenceId: { in: linkedIds }, bucket: 'SELLABLE' },
          select: { referenceId: true, quantity: true },
        })
      : [];
    const linkedNet = new Map<string, number>();
    for (const movement of linkedMovements) {
      linkedNet.set(movement.referenceId!, (linkedNet.get(movement.referenceId!) ?? 0) + movement.quantity);
    }
    for (const receipt of linked) {
      add(
        { referenceType: 'ExchangeGoodsReceipt', referenceId: receipt.id, storeId: receipt.storeId, quantity: 0 },
        Math.min(receipt.quantity, linkedNet.get(receipt.id) ?? 0),
      );
    }

    const legacyReceipts = receipts.filter((receipt) => receipt.allocationLineId === null);
    const linkIds = [...new Set(legacyReceipts.map((receipt) => receipt.exchangeLinkId))];
    if (budget > 0 && linkIds.length > 0) {
      const links = await tx.exchangeLink.findMany({
        where: { id: { in: linkIds } },
        select: { id: true, goodsRestockedQuantity: true },
      });
      const linkBudget = new Map(links.map((link) => [link.id, link.goodsRestockedQuantity]));
      const legacyMovements = await tx.inventoryMovement.findMany({
        where: { referenceType: 'ExchangeLink', referenceId: { in: linkIds }, bucket: 'SELLABLE' },
        select: { referenceId: true, storeId: true, quantity: true },
      });
      const netByLinkStore = new Map<string, number>();
      for (const movement of legacyMovements) {
        const key = `${movement.referenceId}:${movement.storeId}`;
        netByLinkStore.set(key, (netByLinkStore.get(key) ?? 0) + movement.quantity);
      }
      for (const linkId of linkIds) {
        let remainingForLink = linkBudget.get(linkId) ?? 0;
        const stores = [...new Set(legacyReceipts.filter((receipt) => receipt.exchangeLinkId === linkId).map((receipt) => receipt.storeId))];
        for (const storeId of stores) {
          const receiptQuantity = legacyReceipts
            .filter((receipt) => receipt.exchangeLinkId === linkId && receipt.storeId === storeId)
            .reduce((sum, receipt) => sum + receipt.quantity, 0);
          const available = Math.min(remainingForLink, receiptQuantity, netByLinkStore.get(`${linkId}:${storeId}`) ?? 0);
          add({ referenceType: 'ExchangeLink', referenceId: linkId, storeId, quantity: 0 }, available);
          remainingForLink -= available;
        }
      }
    }
  }

  // Older receipt records did not link their movements to an individual receipt.
  // The current allocation counters are the final safe cap for this fallback.
  if (budget > 0) {
    add(
      { referenceType: 'OrderLine', referenceId: input.lineId, storeId: input.orderStoreId, quantity: 0 },
      budget,
    );
  }
  return origins;
}

function buildReversalMovements(
  user: SessionUser,
  origins: SellableOrigin[],
  quantity: number,
  input: { stockItemId: string; orderCode: string; reason: string | null; note: string | null },
): StockMovementInput[] {
  let remaining = quantity;
  const movements: StockMovementInput[] = [];
  for (const origin of origins) {
    if (remaining <= 0) break;
    const moved = Math.min(remaining, origin.quantity);
    if (moved <= 0) continue;
    if (!canAccessStore(user, origin.storeId)) {
      throw new ForbiddenError('You do not have access to the store holding the returned sellable goods.');
    }
    movements.push({
      stockItemId: input.stockItemId,
      storeId: origin.storeId,
      bucket: 'SELLABLE',
      quantity: -moved,
      type: 'DELIVERY_REVERSAL',
      referenceType: origin.referenceType,
      referenceId: origin.referenceId,
      referenceNumber: input.orderCode,
      reason: input.reason ?? 'Return/exchange quantity reverted to Delivered',
      note: `${input.note ? `${input.note} · ` : ''}Reversal of received stock for ${input.orderCode}`,
    });
    remaining -= moved;
  }
  if (remaining > 0) {
    throw new DomainError('The received sellable stock history does not cover this reversal quantity.', 'DISPOSITION_QUANTITY_MISMATCH');
  }
  return movements;
}

async function resolveReceiveStore(
  tx: Tx,
  user: SessionUser,
  storeId: string | null | undefined,
): Promise<{ id: string; name: string }> {
  if (!storeId) throw new ValidationError('Choose the store where the goods were physically received.', { storeId: ['Required'] });
  if (!canAccessStore(user, storeId)) throw new ForbiddenError('You do not have access to the selected receiving store.');
  const store = await tx.store.findFirst({ where: { id: storeId, isActive: true }, select: { id: true, name: true } });
  if (!store) throw new ValidationError('Choose an active receiving store.', { storeId: ['Choose an active store'] });
  return store;
}

/**
 * Transaction-level implementation used by both the order detail action and
 * the legacy receipt endpoints. Every caller revalidates the current order,
 * line allocation, status matrix, permission, and quantity inside this tx.
 */
export async function applyOrderLineAllocationTransition(
  tx: Tx,
  user: SessionUser,
  input: TransitionLineAllocationInput,
): Promise<TransitionResult> {
  const order = await tx.order.findUnique({
    where: { id: input.orderId },
    select: { id: true, code: true, storeId: true, internalStatus: true, version: true },
  });
  if (!order) throw new NotFoundError('Order');
  if (!canAccessStore(user, order.storeId)) throw new ForbiddenError('You do not have access to this order.');
  if (input.expectedVersion !== undefined && input.expectedVersion !== order.version) throw new VersionConflictError('order');

  const fetchedLine = await findAllocationLine(tx, order.id, input.orderLineId);
  if (!fetchedLine) throw new ValidationError('That quantity allocation does not belong to this order.');
  let line: AllocationLine = fetchedLine;
  if (!Object.prototype.hasOwnProperty.call(RETURN_DELIVERY_STATUS_LABELS, line.status)) {
    throw new DomainError('This quantity has not reached the dispatched delivery workflow yet.', 'LINE_NOT_DISPATCHED');
  }
  const fromStatus = line.status as ReturnDeliveryStatus;
  const targetStatus = input.targetStatus;
  if (!canTransitionReturnDelivery(fromStatus, targetStatus)) {
    throw new DomainError(
      `${line.sku}: ${humanize(fromStatus)} cannot move to ${humanize(targetStatus)}.`,
      'INVALID_LINE_TRANSITION',
    );
  }
  requireTransitionPermission(user, fromStatus, targetStatus);
  requirePositiveQuantity(input.quantity, line.quantity, line.sku);

  let exchangeLink: AllocationLine['exchangeLinks'][number] | null = null;
  let exchangeAlreadyReceived = 0;
  if (fromStatus === 'EXCHANGE_PROCESSING') {
    const activeLinks = line.exchangeLinks.filter((link) => link.status === 'PROCESSING');
    exchangeLink = input.exchangeLinkId
      ? activeLinks.find((link) => link.id === input.exchangeLinkId) ?? null
      : activeLinks.length === 1 ? activeLinks[0]! : null;
    if (!exchangeLink) throw new DomainError('This exchange-processing quantity has no unique active Exchange workflow link.', 'EXCHANGE_LINK_REQUIRED');
    exchangeAlreadyReceived = exchangeLink.goodsReceivedAt && exchangeLink.goodsReceivedQuantity === 0
      ? exchangeLink.quantity
      : exchangeLink.goodsReceivedQuantity;
    if (exchangeLink.quantity !== line.quantity) {
      throw new DomainError('The exchange link quantity no longer matches this allocation. Refresh and retry.', 'EXCHANGE_QUANTITY_MISMATCH');
    }
    requirePositiveQuantity(input.quantity, exchangeLink.quantity - exchangeAlreadyReceived, line.sku);
    if (
      exchangeAlreadyReceived > 0 &&
      (line.restockedQuantity + line.damagedQuantity !== exchangeAlreadyReceived ||
        exchangeLink.goodsRestockedQuantity + exchangeLink.goodsDamagedQuantity !== exchangeAlreadyReceived)
    ) {
      throw new DomainError('The legacy exchange receipt totals do not match this allocation. Reconcile its inventory history first.', 'EXCHANGE_RECEIPT_QUANTITY_MISMATCH');
    }
  }

  const needsPhysicalReceipt = ['RETURNED', 'EXCHANGED', 'DAMAGED'].includes(targetStatus);
  const receiveStore = needsPhysicalReceipt ? await resolveReceiveStore(tx, user, input.storeId) : null;
  const receivedAt = input.receivedAt ?? new Date();
  const reason = input.reason?.trim() || null;
  const note = input.note?.trim() || null;

  const claimed = await tx.order.updateMany({
    where: { id: order.id, version: order.version },
    data: { version: { increment: 1 } },
  });
  if (claimed.count !== 1) throw new VersionConflictError('order');

  let returnPlans: Array<{
    entry: (typeof line.returnEntries)[number];
    quantity: number;
    legacyPending: boolean;
  }> = [];
  let reversalMovements: StockMovementInput[] = [];

  if (fromStatus === 'RETURN_PROCESSING' && ['RETURNED', 'DAMAGED'].includes(targetStatus)) {
    const entries = line.returnEntries.filter((entry) => entry.status !== 'CANCELLED');
    let remaining = input.quantity;
    const candidates = input.returnEntryId
      ? entries.filter((entry) => entry.id === input.returnEntryId)
      : entries;
    for (const entry of candidates) {
      if (remaining <= 0) break;
      const legacyPending = legacyPendingDisposition(entry);
      const received = effectiveReceived(entry);
      const outstanding = legacyPending
        ? Math.max(0, entry.quantity - entry.restockedQuantity - entry.damagedQuantity)
        : Math.max(0, entry.quantity - received);
      const moved = Math.min(remaining, outstanding);
      if (moved <= 0) continue;
      returnPlans.push({ entry, quantity: moved, legacyPending });
      remaining -= moved;
    }
    if (remaining > 0) {
      throw new DomainError(
        input.returnEntryId
          ? 'This return no longer has that many unreceived units.'
          : `${line.sku}: the return records no longer cover the selected quantity.`,
        'RETURN_EXCEEDS_QUANTITY',
      );
    }
  } else if (fromStatus === 'RETURN_PROCESSING' && targetStatus === 'DELIVERED') {
    const entries = line.returnEntries.filter((entry) => entry.status !== 'CANCELLED');
    const outstandingTotal = entries.reduce((sum, entry) => {
      const received = effectiveReceived(entry);
      return sum + (legacyPendingDisposition(entry) ? 0 : Math.max(0, entry.quantity - received));
    }, 0);
    if (entries.length === 0 || outstandingTotal !== line.quantity) {
      throw new DomainError('This return allocation has already been physically received or its expected quantity changed.', 'RETURN_ALREADY_RECEIVED');
    }
  }

  if (fromStatus === 'EXCHANGE_PROCESSING' && exchangeLink && exchangeAlreadyReceived > 0) {
    const originalLink = exchangeLink;
    const receivedQuantity = exchangeAlreadyReceived;
    if (line.returnedQuantity !== 0 || line.pendingInspectionQuantity !== 0 || line.exchangedQuantity < receivedQuantity) {
      throw new DomainError('The legacy exchange quantity counters do not match the active exchange link.', 'EXCHANGE_RECEIPT_QUANTITY_MISMATCH');
    }

    // Older receipts kept received and outstanding exchange units on the same
    // line. Split the already-received units first so the remaining quantity can
    // continue through the same allocation workflow without receiving stock twice.
    const split = await splitOrderLine(tx, {
      lineId: line.id,
      quantity: receivedQuantity,
      status: 'EXCHANGED',
      label: 'Previously received exchange goods',
    });
    if (!split) throw new ConflictError('Could not separate the previously received exchange quantity.');
    await tx.orderLine.update({
      where: { id: split.newLineId },
      data: {
        status: 'EXCHANGED',
        returnedQuantity: 0,
        exchangedQuantity: receivedQuantity,
        restockedQuantity: line.restockedQuantity,
        damagedQuantity: line.damagedQuantity,
        pendingInspectionQuantity: 0,
      },
    });
    await tx.orderLine.update({
      where: { id: split.keptLineId },
      data: {
        status: 'EXCHANGE_PROCESSING',
        returnedQuantity: 0,
        exchangedQuantity: line.exchangedQuantity - receivedQuantity,
        restockedQuantity: 0,
        damagedQuantity: 0,
        pendingInspectionQuantity: 0,
      },
    });

    const relinked = await tx.exchangeLink.updateMany({
      where: {
        id: originalLink.id,
        originalLineId: line.id,
        status: 'PROCESSING',
        quantity: line.quantity,
        goodsReceivedQuantity: originalLink.goodsReceivedQuantity,
      },
      data: {
        originalLineId: split.newLineId,
        quantity: receivedQuantity,
        status: 'RECEIVED_BACK',
      },
    });
    if (relinked.count !== 1) throw new ConflictError('The exchange receipt changed before it could be separated.');

    const remainingQuantity = line.quantity - receivedQuantity;
    await tx.exchangeLink.create({
      data: {
        originalOrderId: order.id,
        originalLineId: split.keptLineId,
        exchangeOrderId: originalLink.exchangeOrderId,
        quantity: remainingQuantity,
        status: 'PROCESSING',
        actorId: user.id,
        actorName: user.name,
      },
    });
    await tx.orderStatusHistory.create({
      data: {
        orderId: order.id,
        fromStatus: 'EXCHANGE_PROCESSING',
        toStatus: 'EXCHANGED',
        scope: 'LINE',
        orderLineId: split.newLineId,
        quantity: receivedQuantity,
        reason: 'Previously received exchange goods reconciled',
        note: 'A prior partial receipt was separated into its own quantity allocation.',
        actorId: originalLink.goodsReceivedById,
        actorName: originalLink.goodsReceivedByName,
        createdAt: originalLink.goodsReceivedAt ?? receivedAt,
      },
    });

    const refreshedLine = await findAllocationLine(tx, order.id, split.keptLineId);
    if (!refreshedLine) throw new ConflictError('The remaining exchange allocation could not be reloaded.');
    line = refreshedLine;
    exchangeLink = line.exchangeLinks.find((link) => link.status === 'PROCESSING') ?? null;
    if (!exchangeLink) throw new ConflictError('The remaining exchange link could not be reloaded.');
  }

  if ((fromStatus === 'RETURNED' || fromStatus === 'EXCHANGED') && targetStatus === 'DELIVERED') {
    if (input.quantity > line.restockedQuantity) {
      throw new DomainError(`${line.sku}: only ${line.restockedQuantity} sellable unit(s) can be reverted to Delivered.`, 'DISPOSITION_QUANTITY_MISMATCH');
    }
    const origins = await orderLineSellableOrigins(tx, {
      lineId: line.id,
      orderStoreId: order.storeId,
      stockItemId: line.stockItemId,
      status: fromStatus,
      restockedQuantity: line.restockedQuantity,
    });
    reversalMovements = buildReversalMovements(user, origins, input.quantity, {
      stockItemId: line.stockItemId,
      orderCode: order.code,
      reason,
      note,
    });
  }

  let allocationLineId = line.id;
  if (input.quantity < line.quantity) {
    const split = await splitOrderLine(tx, {
      lineId: line.id,
      quantity: input.quantity,
      status: targetStatus as OrderLineStatus,
      label: `${fromStatus.replaceAll('_', ' ')} to ${targetStatus.replaceAll('_', ' ')}`,
    });
    if (!split) throw new ConflictError('Could not split the requested quantity allocation.');
    allocationLineId = split.newLineId;
  }

  if (fromStatus === 'RETURN_PROCESSING' && targetStatus === 'DELIVERED') {
    let remaining = input.quantity;
    for (const entry of line.returnEntries.filter((candidate) => candidate.status !== 'CANCELLED')) {
      if (remaining <= 0) break;
      const received = effectiveReceived(entry);
      const outstanding = legacyPendingDisposition(entry) ? 0 : Math.max(0, entry.quantity - received);
      const moved = Math.min(remaining, outstanding);
      if (moved <= 0) continue;
      const newQuantity = entry.quantity - moved;
      if (newQuantity === 0 && received === 0) {
        await tx.returnEntry.update({ where: { id: entry.id }, data: { status: 'CANCELLED' } });
      } else {
        const status = newQuantity <= received
          ? finalReturnEntryStatus(newQuantity, received, entry.restockedQuantity, entry.damagedQuantity)
          : received > 0 ? 'PARTIALLY_RECEIVED' : 'RETURN_PROCESSING';
        await tx.returnEntry.update({ where: { id: entry.id }, data: { quantity: newQuantity, status } });
      }
      remaining -= moved;
    }
    if (remaining > 0) throw new ConflictError('The return allocation changed while it was being reversed.');
  }

  if (fromStatus === 'EXCHANGE_PROCESSING' && exchangeLink) {
    if (targetStatus === 'DELIVERED') {
      if (input.quantity < line.quantity) {
        const updated = await tx.exchangeLink.updateMany({
          where: {
            id: exchangeLink.id,
            status: 'PROCESSING',
            quantity: line.quantity,
            goodsReceivedQuantity: 0,
            goodsReceivedAt: null,
          },
          data: { quantity: line.quantity - input.quantity },
        });
        if (updated.count !== 1) throw new ConflictError('The exchange quantity changed before it could be reverted.');
        await tx.exchangeLink.create({
          data: {
            originalOrderId: order.id,
            originalLineId: allocationLineId,
            exchangeOrderId: exchangeLink.exchangeOrderId,
            quantity: input.quantity,
            status: 'CANCELLED',
            reversalReason: reason ?? 'Exchange quantity reverted to Delivered',
            actorId: user.id,
            actorName: user.name,
          },
        });
      } else {
        const updated = await tx.exchangeLink.updateMany({
          where: { id: exchangeLink.id, status: 'PROCESSING', goodsReceivedQuantity: 0, goodsReceivedAt: null },
          data: { status: 'CANCELLED', reversalReason: reason ?? 'Exchange quantity reverted to Delivered', actorId: user.id, actorName: user.name },
        });
        if (updated.count !== 1) throw new ConflictError('The exchange quantity changed before it could be reverted.');
      }
    } else {
      const statusUpdate = {
        goodsReceivedQuantity: input.quantity,
        goodsRestockedQuantity: targetStatus === 'EXCHANGED' ? input.quantity : 0,
        goodsDamagedQuantity: targetStatus === 'DAMAGED' ? input.quantity : 0,
        goodsReceivedAt: receivedAt,
        goodsReceivedById: user.id,
        goodsReceivedByName: user.name,
        status: 'RECEIVED_BACK' as const,
      };
      if (input.quantity < line.quantity) {
        const updated = await tx.exchangeLink.updateMany({
          where: {
            id: exchangeLink.id,
            status: 'PROCESSING',
            quantity: line.quantity,
            goodsReceivedQuantity: 0,
            goodsReceivedAt: null,
          },
          data: { quantity: line.quantity - input.quantity },
        });
        if (updated.count !== 1) throw new ConflictError('The exchange quantity changed before receipt was recorded.');
        const receiptLink = await tx.exchangeLink.create({
          data: {
            originalOrderId: order.id,
            originalLineId: allocationLineId,
            exchangeOrderId: exchangeLink.exchangeOrderId,
            quantity: input.quantity,
            ...statusUpdate,
            actorId: user.id,
            actorName: user.name,
          },
          select: { id: true },
        });
        exchangeLink = { ...exchangeLink, id: receiptLink.id, quantity: input.quantity, ...statusUpdate };
      } else {
        const updated = await tx.exchangeLink.updateMany({
          where: { id: exchangeLink.id, status: 'PROCESSING', goodsReceivedQuantity: 0, goodsReceivedAt: null },
          data: statusUpdate,
        });
        if (updated.count !== 1) throw new ConflictError('The exchange quantity changed before receipt was recorded.');
        exchangeLink = { ...exchangeLink, ...statusUpdate };
      }
    }
  }

  const updatedLine = await tx.orderLine.update({
    where: { id: allocationLineId },
    data: {
      status: targetStatus as OrderLineStatus,
      ...(targetStatus === 'RETURN_PROCESSING'
        ? { returnedQuantity: input.quantity, restockedQuantity: 0, damagedQuantity: 0, pendingInspectionQuantity: 0 }
        : {}),
      ...(targetStatus === 'RETURNED'
        ? { returnedQuantity: input.quantity, restockedQuantity: input.quantity, damagedQuantity: 0, pendingInspectionQuantity: 0 }
        : {}),
      ...(targetStatus === 'EXCHANGED'
        ? { exchangedQuantity: input.quantity, restockedQuantity: input.quantity, damagedQuantity: 0, pendingInspectionQuantity: 0 }
        : {}),
      ...(targetStatus === 'DAMAGED'
        ? {
            ...(fromStatus === 'EXCHANGE_PROCESSING' ? { exchangedQuantity: input.quantity } : { returnedQuantity: input.quantity }),
            restockedQuantity: 0,
            damagedQuantity: input.quantity,
            pendingInspectionQuantity: 0,
          }
        : {}),
      ...(targetStatus === 'DELIVERED'
        ? {
            ...(fromStatus === 'RETURN_PROCESSING' || fromStatus === 'RETURNED' ? { returnedQuantity: 0 } : {}),
            ...(fromStatus === 'EXCHANGE_PROCESSING' || fromStatus === 'EXCHANGED' ? { exchangedQuantity: 0 } : {}),
            restockedQuantity: 0,
            damagedQuantity: 0,
            pendingInspectionQuantity: 0,
          }
        : {}),
    },
    select: { id: true },
  });

  const returnEntryIds: string[] = [];
  const stockMovements: StockMovementInput[] = [...reversalMovements];
  const receivedNote = note ?? reason;

  if (targetStatus === 'RETURN_PROCESSING') {
    const code = await nextDocumentNumber(tx, 'RETURN');
    const entry = await tx.returnEntry.create({
      data: {
        code,
        orderId: order.id,
        orderLineId: allocationLineId,
        quantity: input.quantity,
        reasonKind: 'OTHER',
        note: receivedNote,
        status: 'RETURN_PROCESSING',
        actorId: user.id,
        actorName: user.name,
      },
      select: { id: true },
    });
    returnEntryIds.push(entry.id);
  }

  if (['RETURNED', 'DAMAGED'].includes(targetStatus) && fromStatus !== 'EXCHANGE_PROCESSING') {
    if (fromStatus !== 'RETURN_PROCESSING') {
      const code = await nextDocumentNumber(tx, 'RETURN');
      const entry = await tx.returnEntry.create({
        data: {
          code,
          orderId: order.id,
          orderLineId: allocationLineId,
          quantity: input.quantity,
          reasonKind: 'OTHER',
          note: receivedNote,
          status: 'RETURN_PROCESSING',
          actorId: user.id,
          actorName: user.name,
        },
        select: { id: true },
      });
      returnPlans = [{
        entry: {
          id: entry.id,
          code,
          quantity: input.quantity,
          status: 'RETURN_PROCESSING',
          receivedQuantity: 0,
          receivedAt: null,
          restockedQuantity: 0,
          damagedQuantity: 0,
        },
        quantity: input.quantity,
        legacyPending: false,
      }];
    }

    for (const plan of returnPlans) {
      const restocked = targetStatus === 'RETURNED' ? plan.quantity : 0;
      const damaged = targetStatus === 'DAMAGED' ? plan.quantity : 0;
      const priorReceived = effectiveReceived(plan.entry);
      const received = plan.legacyPending ? plan.entry.quantity : priorReceived + plan.quantity;
      const nextRestocked = plan.entry.restockedQuantity + restocked;
      const nextDamaged = plan.entry.damagedQuantity + damaged;
      const nextStatus = finalReturnEntryStatus(plan.entry.quantity, received, nextRestocked, nextDamaged);

      await tx.returnEntry.update({
        where: { id: plan.entry.id },
        data: {
          receivedQuantity: received,
          receivedAt: plan.entry.receivedAt ?? receivedAt,
          restockedQuantity: nextRestocked,
          damagedQuantity: nextDamaged,
          status: nextStatus,
        },
      });
      const receipt = await tx.returnReceipt.create({
        data: {
          returnEntryId: plan.entry.id,
          storeId: receiveStore!.id,
          quantity: plan.quantity,
          disposition: targetStatus === 'RETURNED' ? 'RESTOCKED' : 'DAMAGED',
          allocationLineId,
          note: receivedNote,
          receivedAt,
          receivedById: user.id,
          receivedByName: user.name,
        },
        select: { id: true },
      });
      if (plan.legacyPending) {
        stockMovements.push({
          stockItemId: line.stockItemId,
          storeId: order.storeId,
          bucket: 'PENDING_INSPECTION',
          quantity: -plan.quantity,
          type: 'RETURN_RECEIPT',
          referenceType: 'ReturnEntry',
          referenceId: plan.entry.id,
          referenceNumber: plan.entry.code,
          reason,
          note: 'Legacy pending-inspection receipt moved to its final disposition',
        });
      }
      stockMovements.push({
        stockItemId: line.stockItemId,
        storeId: receiveStore!.id,
        bucket: targetStatus === 'RETURNED' ? 'SELLABLE' : 'DAMAGED',
        quantity: plan.quantity,
        type: 'RETURN_RECEIPT',
        referenceType: 'ReturnReceipt',
        referenceId: receipt.id,
        referenceNumber: plan.entry.code,
        reason,
        note: receivedNote ?? `${RETURN_DELIVERY_STATUS_LABELS[targetStatus]} received · ${order.code}`,
      });
      returnEntryIds.push(plan.entry.id);
    }
  }

  if (fromStatus === 'EXCHANGE_PROCESSING' && ['EXCHANGED', 'DAMAGED'].includes(targetStatus)) {
    const receipt = await tx.exchangeGoodsReceipt.create({
      data: {
        exchangeLinkId: exchangeLink!.id,
        storeId: receiveStore!.id,
        quantity: input.quantity,
        disposition: targetStatus === 'EXCHANGED' ? 'RESTOCKED' : 'DAMAGED',
        allocationLineId,
        note: receivedNote,
        receivedAt,
        receivedById: user.id,
        receivedByName: user.name,
      },
      select: { id: true },
    });
    stockMovements.push({
      stockItemId: line.stockItemId,
      storeId: receiveStore!.id,
      bucket: targetStatus === 'EXCHANGED' ? 'SELLABLE' : 'DAMAGED',
      quantity: input.quantity,
      type: 'EXCHANGE_GOODS_RECEIVED',
      referenceType: 'ExchangeGoodsReceipt',
      referenceId: receipt.id,
      referenceNumber: order.code,
      reason,
      note: receivedNote ?? `${RETURN_DELIVERY_STATUS_LABELS[targetStatus]} exchange goods received · ${order.code}`,
    });
  }

  const statusHistory = await tx.orderStatusHistory.create({
    data: {
      orderId: order.id,
      fromStatus,
      toStatus: targetStatus,
      scope: 'LINE',
      orderLineId: updatedLine.id,
      quantity: input.quantity,
      reason,
      note,
      actorId: user.id,
      actorName: user.name,
    },
    select: { id: true },
  });

  if (fromStatus === 'RETURNED' || fromStatus === 'EXCHANGED') {
    for (const movement of reversalMovements) {
      movement.note = `${movement.note ?? ''} · status history ${statusHistory.id}`;
      movement.reason = reason ?? `${fromStatus} → Delivered`;
    }
  }
  await applyStockMovements(tx, stockMovements, {
    actorId: user.id,
    actorName: user.name,
    referenceLabel: order.code,
  });

  const transitionText = `${input.quantity} ${input.quantity === 1 ? 'unit' : 'units'} · ${RETURN_DELIVERY_STATUS_LABELS[fromStatus]} → ${RETURN_DELIVERY_STATUS_LABELS[targetStatus]}`;
  await tx.orderDeliveryLog.create({
    data: {
      orderId: order.id,
      event: 'LINE_STATUS_CHANGED',
      detail: `${line.sku} · ${transitionText}${receiveStore ? ` · received at ${receiveStore.name}` : ''}`,
      actorId: user.id,
      actorName: user.name,
    },
  });
  await recordActivity(tx, user, {
    module: 'orders',
    action: 'LINE_STATUS_CHANGED',
    entityType: 'Order',
    entityId: order.id,
    entityRef: order.code,
    storeId: order.storeId,
    reason,
    beforeData: { orderLineId: line.id, sku: line.sku, quantity: input.quantity, status: fromStatus },
    afterData: {
      orderLineId: updatedLine.id,
      sku: line.sku,
      quantity: input.quantity,
      status: targetStatus,
      reason,
      note,
      returnEntryIds,
      exchangeLinkId: exchangeLink?.id ?? null,
      storeId: receiveStore?.id ?? null,
    },
  });

  const currentOrderStatus = await rederiveOrderStatus(tx, order.id, {
    user,
    reason: reason ?? transitionText,
  });
  return {
    orderId: order.id,
    sourceLineId: line.id,
    allocationLineId: updatedLine.id,
    quantity: input.quantity,
    fromStatus,
    targetStatus,
    currentOrderStatus,
    relatedOrderIds: [...new Set([order.id, exchangeLink?.exchangeOrderId].filter((id): id is string => Boolean(id)))],
  };
}

/** Server-side, optimistic-concurrency-safe action for one selected allocation. */
export async function transitionOrderLineAllocation(
  user: SessionUser,
  input: TransitionLineAllocationInput & { expectedVersion: number; idempotencyKey: string },
): Promise<TransitionResult> {
  const scope = `order.line-allocation.${input.orderId}`;
  return withTransaction(async (tx) => {
    await reserveIdempotencyKey(tx, input.idempotencyKey, scope);
    const result = await applyOrderLineAllocationTransition(tx, user, input);
    await tx.idempotencyKey.updateMany({
      where: { key: input.idempotencyKey, scope },
      data: { resultRef: result.allocationLineId },
    });
    return result;
  });
}

/**
 * The event chain starts with the dispatched allocation and remains append-only.
 * A status reversal adds a new DELIVERY_REVERSAL movement referencing the
 * original receipt ledger row; the original receipt itself is never changed.
 */
export function lineStatusTransitionIsAllowed(from: OrderLineStatus | string, to: OrderLineStatus | string): boolean {
  return canTransitionReturnDelivery(from, to);
}
