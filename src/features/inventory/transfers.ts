import 'server-only';

import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';
import { DomainError, ForbiddenError, NotFoundError, ValidationError, VersionConflictError } from '@/lib/errors';
import { nextDocumentNumber } from '@/lib/documents';
import { recordActivity } from '@/lib/activity';
import { reserveIdempotencyKey } from '@/lib/idempotency';
import { applyStockMovements, getBalanceList } from '@/features/inventory/service';
import { canAccessStore, type SessionUser } from '@/lib/auth/session';
import type { TransferInput, TransferLineInput, UpdateTransferInput } from '@/features/inventory/transfer-schemas';

const TRANSFER_SELECT = {
  id: true,
  code: true,
  status: true,
  note: true,
  sendNote: true,
  receiveNote: true,
  version: true,
  createdByName: true,
  sentAt: true,
  receivedAt: true,
  receivedByName: true,
  cancelledAt: true,
  cancelReason: true,
  createdAt: true,
  fromStoreId: true,
  toStoreId: true,
  fromStore: { select: { id: true, name: true, code: true } },
  toStore: { select: { id: true, name: true, code: true } },
  lines: {
    select: {
      id: true,
      stockItemId: true,
      quantity: true,
      receivedQuantity: true,
      snapshotTitle: true,
      snapshotSku: true,
      snapshotVariantLabel: true,
      stockItem: { select: { productId: true, imageUrl: true, product: { select: { primaryImage: true } } } },
    },
  },
} satisfies Prisma.TransferSelect;

export type TransferRow = Prisma.TransferGetPayload<{ select: typeof TRANSFER_SELECT }>;

function requireStore(user: SessionUser, storeId: string): void {
  if (!canAccessStore(user, storeId)) throw new ForbiddenError('You do not have access to one of those stores.');
}

/**
 * Creates a DRAFT transfer. Drafts hold no stock: nothing leaves the sending
 * branch until someone sends it, so a half-finished transfer can never block a
 * sale. The sending store must have the quantity available at send time.
 */
export async function createTransfer(user: SessionUser, input: TransferInput): Promise<{ id: string; code: string }> {
  requireStore(user, input.fromStoreId);
  if (input.toStoreId !== input.fromStoreId) requireStore(user, input.toStoreId);
  if (input.fromStoreId === input.toStoreId) throw new ValidationError('Choose two different stores.', { toStoreId: ['Same store'] });

  return withTransaction(async (tx) => {
    await reserveIdempotencyKey(tx, input.idempotencyKey, 'transfer.create');
    const stores = await tx.store.findMany({
      where: { id: { in: [input.fromStoreId, input.toStoreId] }, isActive: true },
      select: { id: true },
    });
    if (stores.length !== 2) throw new ValidationError('Both stores must be active.');

    const items = await tx.stockItem.findMany({
      where: { id: { in: input.lines.map((line) => line.stockItemId) }, isActive: true },
      select: { id: true, sku: true, title: true, variantLabel: true },
    });
    if (items.length !== input.lines.length) throw new ValidationError('One or more items are no longer available.');

    const code = await nextDocumentNumber(tx, 'TRANSFER');
    const transfer = await tx.transfer.create({
      data: {
        code,
        fromStoreId: input.fromStoreId,
        toStoreId: input.toStoreId,
        note: input.note ?? null,
        status: 'DRAFT',
        createdById: user.id,
        createdByName: user.name,
        idempotencyKey: input.idempotencyKey ?? null,
        lines: {
          create: input.lines.map((line: TransferLineInput) => {
            const item = items.find((candidate) => candidate.id === line.stockItemId)!;
            return {
              stockItemId: item.id,
              quantity: line.quantity,
              snapshotTitle: item.title,
              snapshotSku: item.sku,
              snapshotVariantLabel: item.variantLabel,
            };
          }),
        },
      },
      select: { id: true, code: true },
    });
    if (input.idempotencyKey) await tx.idempotencyKey.updateMany({ where: { key: input.idempotencyKey }, data: { resultRef: transfer.id } });
    await recordActivity(tx, user, {
      module: 'transfers',
      action: 'TRANSFER_CREATED',
      entityType: 'Transfer',
      entityId: transfer.id,
      entityRef: transfer.code,
      storeId: input.fromStoreId,
      afterData: { to: input.toStoreId, lines: input.lines.length },
    });
    return transfer;
  });
}

/**
 * Sends a draft: stock leaves the sending store (`TRANSFER_OUT`) and the goods
 * are in transit. Nothing is added to the destination until it is received, so
 * a lost parcel is visible as an in-transit shortage rather than phantom stock.
 */
export async function sendTransfer(user: SessionUser, input: { transferId: string; expectedVersion: number; sendNote?: string | null }): Promise<void> {
  await withTransaction(async (tx) => {
    const transfer = await tx.transfer.findUnique({
      where: { id: input.transferId },
      select: { ...TRANSFER_SELECT, status: true },
    });
    if (!transfer) throw new NotFoundError('Transfer');
    requireStore(user, transfer.fromStoreId);
    if (transfer.version !== input.expectedVersion) throw new VersionConflictError('transfer');
    if (transfer.status !== 'DRAFT') throw new DomainError('Only a draft transfer can be sent.', 'INVALID_TRANSITION');
    if (transfer.lines.length === 0) throw new ValidationError('Add at least one line before sending.');

    await applyStockMovements(
      tx,
      transfer.lines.map((line) => ({
        stockItemId: line.stockItemId,
        storeId: transfer.fromStoreId,
        bucket: 'SELLABLE' as const,
        quantity: -line.quantity,
        type: 'TRANSFER_OUT' as const,
        referenceType: 'Transfer',
        referenceId: transfer.id,
        referenceNumber: transfer.code,
        reason: `Transfer to ${transfer.toStore.name}`,
      })),
      { actorId: user.id, actorName: user.name, referenceLabel: transfer.code },
    );

    await tx.transfer.update({
      where: { id: transfer.id },
      data: { status: 'IN_TRANSIT', sentAt: new Date(), sentById: user.id, sendNote: input.sendNote ?? null, version: { increment: 1 } },
    });
    await recordActivity(tx, user, {
      module: 'transfers',
      action: 'TRANSFER_SENT',
      entityType: 'Transfer',
      entityId: transfer.id,
      entityRef: transfer.code,
      storeId: transfer.fromStoreId,
      beforeData: { status: 'DRAFT' },
      afterData: { status: 'IN_TRANSIT', to: transfer.toStoreId },
    });
  });
}

/**
 * Receives an in-transit transfer. Shortfalls are allowed and are recorded on
 * each line (`receivedQuantity`); only the quantity actually received enters the
 * destination's sellable balance.
 */
export async function receiveTransfer(
  user: SessionUser,
  input: { transferId: string; expectedVersion: number; receiveNote?: string | null; lines?: Array<{ lineId: string; receivedQuantity: number }> },
): Promise<void> {
  await withTransaction(async (tx) => {
    const transfer = await tx.transfer.findUnique({ where: { id: input.transferId }, select: TRANSFER_SELECT });
    if (!transfer) throw new NotFoundError('Transfer');
    requireStore(user, transfer.toStoreId);
    if (transfer.version !== input.expectedVersion) throw new VersionConflictError('transfer');
    if (transfer.status !== 'IN_TRANSIT') throw new DomainError('Only a transfer in transit can be received.', 'INVALID_TRANSITION');

    const requested = new Map((input.lines ?? []).map((line) => [line.lineId, line.receivedQuantity]));
    const receipts = transfer.lines.map((line) => {
      const quantity = requested.get(line.id) ?? line.quantity;
      if (quantity > line.quantity) throw new ValidationError('Received quantity cannot exceed the sent quantity.');
      if (quantity < 0) throw new ValidationError('Received quantity cannot be negative.');
      return { line, quantity };
    });
    if (receipts.every((receipt) => receipt.quantity === 0)) throw new ValidationError('Record at least one received unit.');

    const incoming = receipts.filter((receipt) => receipt.quantity > 0);
    if (incoming.length > 0) {
      await applyStockMovements(
        tx,
        incoming.map(({ line, quantity }) => ({
          stockItemId: line.stockItemId,
          storeId: transfer.toStoreId,
          bucket: 'SELLABLE' as const,
          quantity,
          type: 'TRANSFER_IN' as const,
          referenceType: 'Transfer',
          referenceId: transfer.id,
          referenceNumber: transfer.code,
          reason: `Transfer from ${transfer.fromStore.name}`,
        })),
        { actorId: user.id, actorName: user.name, referenceLabel: transfer.code },
      );
    }
    for (const { line, quantity } of receipts) {
      if (quantity !== line.receivedQuantity) {
        await tx.transferLine.update({ where: { id: line.id }, data: { receivedQuantity: quantity } });
      }
    }
    await tx.transfer.update({
      where: { id: transfer.id },
      data: {
        status: 'RECEIVED',
        receivedAt: new Date(),
        receivedById: user.id,
        receivedByName: user.name,
        receiveNote: input.receiveNote ?? null,
        version: { increment: 1 },
      },
    });
    const shortfall = receipts.filter((receipt) => receipt.quantity < receipt.line.quantity);
    await recordActivity(tx, user, {
      module: 'transfers',
      action: 'TRANSFER_RECEIVED',
      entityType: 'Transfer',
      entityId: transfer.id,
      entityRef: transfer.code,
      storeId: transfer.toStoreId,
      beforeData: { status: 'IN_TRANSIT' },
      afterData: { status: 'RECEIVED', shortfalls: shortfall.map((receipt) => `${receipt.line.snapshotSku}: ${receipt.quantity}/${receipt.line.quantity}`) },
    });
  });
}

/**
 * Cancels a draft (nothing moves) or an in-transit transfer, in which case the
 * goods are put back into the sending store — the physical stock never left.
 */
export async function cancelTransfer(user: SessionUser, input: { transferId: string; expectedVersion: number; reason: string }): Promise<void> {
  await withTransaction(async (tx) => {
    const transfer = await tx.transfer.findUnique({ where: { id: input.transferId }, select: TRANSFER_SELECT });
    if (!transfer) throw new NotFoundError('Transfer');
    requireStore(user, transfer.fromStoreId);
    if (transfer.version !== input.expectedVersion) throw new VersionConflictError('transfer');
    if (transfer.status === 'RECEIVED') throw new DomainError('A received transfer cannot be cancelled — record a return transfer instead.', 'ALREADY_RECEIVED');
    if (transfer.status === 'CANCELLED') return;

    if (transfer.status === 'IN_TRANSIT') {
      await applyStockMovements(
        tx,
        transfer.lines.map((line) => ({
          stockItemId: line.stockItemId,
          storeId: transfer.fromStoreId,
          bucket: 'SELLABLE' as const,
          quantity: line.quantity,
          type: 'TRANSFER_IN' as const,
          referenceType: 'Transfer',
          referenceId: transfer.id,
          referenceNumber: transfer.code,
          reason: 'Transfer cancelled — returned to sender',
        })),
        { actorId: user.id, actorName: user.name, referenceLabel: transfer.code },
      );
    }
    await tx.transfer.update({
      where: { id: transfer.id },
      data: { status: 'CANCELLED', cancelledAt: new Date(), cancelReason: input.reason, version: { increment: 1 } },
    });
    await recordActivity(tx, user, {
      module: 'transfers',
      action: 'TRANSFER_CANCELLED',
      entityType: 'Transfer',
      entityId: transfer.id,
      entityRef: transfer.code,
      storeId: transfer.fromStoreId,
      reason: input.reason,
      beforeData: { status: transfer.status },
      afterData: { status: 'CANCELLED' },
    });
  });
}

/**
 * Rewrites a DRAFT transfer (spec 4.5). Drafts hold no stock, so editing one is
 * pure record-keeping; once it is in transit the lines are frozen and any
 * correction goes through receiving and adjusting instead.
 */
export async function updateTransfer(user: SessionUser, input: UpdateTransferInput): Promise<void> {
  requireStore(user, input.fromStoreId);
  requireStore(user, input.toStoreId);
  if (input.fromStoreId === input.toStoreId) throw new ValidationError('Source and destination must be different.', { toStoreId: ['Same store'] });

  await withTransaction(async (tx) => {
    const transfer = await tx.transfer.findUnique({ where: { id: input.transferId }, select: { id: true, code: true, status: true, version: true } });
    if (!transfer) throw new NotFoundError('Transfer');
    if (transfer.version !== input.expectedVersion) throw new VersionConflictError('transfer');
    if (transfer.status !== 'DRAFT') throw new DomainError('Only a draft transfer can be edited.', 'INVALID_TRANSITION');

    const items = await tx.stockItem.findMany({
      where: { id: { in: input.lines.map((line) => line.stockItemId) }, isActive: true },
      select: { id: true, sku: true, title: true, variantLabel: true },
    });
    if (items.length !== input.lines.length) throw new ValidationError('One or more items are no longer available.');

    await tx.transferLine.deleteMany({ where: { transferId: transfer.id } });
    await tx.transfer.update({
      where: { id: transfer.id },
      data: {
        fromStoreId: input.fromStoreId,
        toStoreId: input.toStoreId,
        note: input.note,
        version: { increment: 1 },
        lines: {
          create: input.lines.map((line) => {
            const item = items.find((candidate) => candidate.id === line.stockItemId)!;
            return {
              stockItemId: item.id,
              quantity: line.quantity,
              snapshotTitle: item.title,
              snapshotSku: item.sku,
              snapshotVariantLabel: item.variantLabel,
            };
          }),
        },
      },
    });
    await recordActivity(tx, user, {
      module: 'transfers',
      action: 'TRANSFER_UPDATED',
      entityType: 'Transfer',
      entityId: transfer.id,
      entityRef: transfer.code,
      storeId: input.fromStoreId,
      afterData: { lines: input.lines.length },
    });
  });
}

/** Stores offered by the transfer form. */
export async function transferStoreOptions() {
  return prisma.store.findMany({ where: { isActive: true }, orderBy: { name: 'asc' }, select: { id: true, name: true } });
}

export async function getTransferDetail(id: string): Promise<TransferRow> {
  const transfer = await prisma.transfer.findUnique({ where: { id }, select: TRANSFER_SELECT });
  if (!transfer) throw new NotFoundError('Transfer');
  return transfer;
}

/** Availability in the sending store for each line, shown before sending. */
export async function transferAvailability(storeId: string, stockItemIds: string[]) {
  return getBalanceList(storeId, stockItemIds);
}

export async function listTransfers(params: {
  storeIds: string[];
  q?: string;
  status?: string;
  page: number;
  pageSize: number;
}) {
  const conditions: Prisma.TransferWhereInput[] = [];
  if (params.storeIds.length > 0) {
    conditions.push({ OR: [{ fromStoreId: { in: params.storeIds } }, { toStoreId: { in: params.storeIds } }] });
  } else {
    conditions.push({ id: '__none__' });
  }
  if (params.status) conditions.push({ status: params.status as never });
  if (params.q) {
    conditions.push({
      OR: [{ code: { contains: params.q } }, { fromStore: { name: { contains: params.q } } }, { toStore: { name: { contains: params.q } } }],
    });
  }
  const where: Prisma.TransferWhereInput = { AND: conditions };
  const [rows, total] = await Promise.all([
    prisma.transfer.findMany({
      where,
      skip: (params.page - 1) * params.pageSize,
      take: params.pageSize,
      orderBy: { createdAt: 'desc' },
      select: TRANSFER_SELECT,
    }),
    prisma.transfer.count({ where }),
  ]);
  return { rows, total };
}

export async function transferStatusCounts(storeIds: string[]): Promise<Record<string, number>> {
  const groups = await prisma.transfer.groupBy({
    by: ['status'],
    where: storeIds.length > 0 ? { OR: [{ fromStoreId: { in: storeIds } }, { toStoreId: { in: storeIds } }] } : { id: '__none__' },
    _count: { _all: true },
  });
  return Object.fromEntries(groups.map((group) => [group.status, group._count._all]));
}
