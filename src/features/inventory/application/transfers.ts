import 'server-only';

import type { Prisma } from '@prisma/client';
import { prisma, type Tx } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';
import { ConflictError, DomainError, ForbiddenError, NotFoundError, ValidationError, VersionConflictError } from '@/lib/errors';
import { nextDocumentNumber } from '@/lib/documents';
import { recordActivity } from '@/lib/activity';
import { reserveIdempotencyKey } from '@/lib/idempotency';
import { parseBusinessDate } from '@/lib/dates';
import { applyMovements, getAvailability, reverseMovements } from '@/features/inventory/application/movement.service';
import { canAccessStore, type SessionUser } from '@/lib/auth/session';

/**
 * Store transfers (policy §11).
 *
 * A transfer is immediate: both legs are posted in the same transaction, so the
 * business-wide total for a variant never changes and no in-transit state exists.
 * A posted transfer is corrected only by a reversal (compensating movements).
 */

export type TransferLineInput = { stockItemId: string; quantity: number };

export type TransferInput = {
  fromStoreId: string;
  toStoreId: string;
  transferDate?: string | null;
  note?: string | null;
  lines: TransferLineInput[];
  idempotencyKey?: string | null;
};

const TRANSFER_SELECT = {
  id: true,
  code: true,
  status: true,
  transferDate: true,
  note: true,
  version: true,
  createdAt: true,
  postedAt: true,
  postedByName: true,
  reversedAt: true,
  reversedByName: true,
  reversalReason: true,
  createdByName: true,
  fromStoreId: true,
  toStoreId: true,
  fromStore: { select: { id: true, name: true, code: true } },
  toStore: { select: { id: true, name: true, code: true } },
  lines: {
    select: {
      id: true,
      stockItemId: true,
      quantity: true,
      snapshotTitle: true,
      snapshotSku: true,
      snapshotVariantLabel: true,
      stockItem: { select: { productId: true, imageUrl: true, product: { select: { primaryImage: true } } } },
    },
  },
} satisfies Prisma.TransferSelect;

export type TransferRow = Prisma.TransferGetPayload<{ select: typeof TRANSFER_SELECT }>;

const TRANSFER_LIST_SELECT = {
  id: true,
  code: true,
  status: true,
  transferDate: true,
  createdAt: true,
  note: true,
  reversedAt: true,
  fromStore: { select: { name: true } },
  toStore: { select: { name: true } },
  _count: { select: { lines: true } },
  lines: { select: { quantity: true } },
} satisfies Prisma.TransferSelect;

export type TransferListRow = Prisma.TransferGetPayload<{ select: typeof TRANSFER_LIST_SELECT }>;

function requireStores(user: SessionUser, fromStoreId: string, toStoreId: string): void {
  if (!canAccessStore(user, fromStoreId) || !canAccessStore(user, toStoreId)) {
    throw new ForbiddenError('You do not have access to one of those stores.');
  }
  if (fromStoreId === toStoreId) throw new ValidationError('Choose two different stores.', { toStoreId: ['Same store'] });
}

/** Posts one atomic transfer from the source store's Available balance to the destination's. */
export async function postTransferInTx(
  tx: Tx,
  user: SessionUser,
  input: {
    fromStoreId: string;
    toStoreId: string;
    transferDate: Date;
    note?: string | null;
    lines: TransferLineInput[];
    idempotencyKey?: string | null;
  },
): Promise<{ id: string; code: string }> {
  if (input.lines.length === 0) throw new ValidationError('Add at least one line to transfer.');
  if (input.lines.some((line) => !Number.isInteger(line.quantity) || line.quantity <= 0)) {
    throw new ValidationError('Transfer quantities must be whole numbers greater than zero.');
  }
  const uniqueItems = new Set(input.lines.map((line) => line.stockItemId));
  if (uniqueItems.size !== input.lines.length) throw new ValidationError('The same item appears twice. Combine the quantities.');

  const stores = await tx.store.findMany({
    where: { id: { in: [input.fromStoreId, input.toStoreId] }, isActive: true },
    select: { id: true },
  });
  if (stores.length !== 2) throw new ValidationError('Both stores must be active.');

  const items = await tx.stockItem.findMany({
    where: { id: { in: [...uniqueItems] }, isActive: true },
    select: { id: true, sku: true, title: true, variantLabel: true },
  });
  if (items.length !== uniqueItems.size) throw new ValidationError('One or more items are no longer available.');

  /*
   * Policy §4.3/§6: a transfer posts its document and its movements as one unit,
   * and a refused transfer leaves nothing behind. The wasm test engine cannot
   * roll a transaction back, so the source coverage is checked before any row is
   * written — the ledger service re-checks it under the row lock below.
   */
  const coverage = await tx.inventoryBalance.findMany({
    where: { stockItemId: { in: [...uniqueItems] }, storeId: input.fromStoreId, bucket: 'AVAILABLE' },
    select: { stockItemId: true, quantity: true },
  });
  const availableByItem = new Map(coverage.map((row) => [row.stockItemId, row.quantity]));
  for (const line of input.lines) {
    const available = availableByItem.get(line.stockItemId) ?? 0;
    if (line.quantity > available) {
      const item = items.find((candidate) => candidate.id === line.stockItemId)!;
      throw new DomainError(
        `Not enough stock in Available for ${item.sku}. Available: ${Math.max(0, available)}, required: ${line.quantity}.`,
        'INSUFFICIENT_STOCK',
      );
    }
  }

  const code = await nextDocumentNumber(tx, 'TRANSFER');
  const transfer = await tx.transfer.create({
    data: {
      code,
      fromStoreId: input.fromStoreId,
      toStoreId: input.toStoreId,
      transferDate: input.transferDate,
      note: input.note ?? null,
      status: 'POSTED',
      postedAt: new Date(),
      postedById: user.id,
      postedByName: user.name,
      createdById: user.id,
      createdByName: user.name,
      idempotencyKey: input.idempotencyKey ?? null,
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
    select: { id: true, code: true },
  });

  /*
   * Policy §4.2: a transfer is immediate and is one movement per line — source
   * Available → destination Available, with both stores on the same self-balancing
   * row. Nothing routes through Null, so a transfer neither creates nor destroys
   * stock and needs no second leg to stay consistent.
   */
  const lines = await tx.transferLine.findMany({ where: { transferId: transfer.id }, orderBy: { id: 'asc' }, select: { id: true, stockItemId: true, quantity: true } });
  const movements = lines.map((line) => ({
    stockItemId: line.stockItemId,
    sourceBucket: 'AVAILABLE' as const,
    destinationBucket: 'AVAILABLE' as const,
    sourceStoreId: input.fromStoreId,
    destinationStoreId: input.toStoreId,
    quantity: line.quantity,
    type: 'INVENTORY_TRANSFER' as const,
    referenceType: 'TRANSFER' as const,
    referenceId: transfer.id,
    referenceNumber: transfer.code,
    transferLineId: line.id,
    reason: 'Transfer between stores',
  }));
  const applied = await applyMovements(tx, movements, { actorId: user.id, actorName: user.name, referenceLabel: transfer.code });

  for (const [index, line] of lines.entries()) {
    await tx.transferLine.update({ where: { id: line.id }, data: { movementIds: [applied[index].movementId] } });
  }
  return transfer;
}

export async function createTransfer(user: SessionUser, input: TransferInput): Promise<{ id: string; code: string }> {
  if (!user.isAdministrator && !user.permissions.has('transfers.create')) {
    throw new ForbiddenError('You need the "transfers.create" permission to transfer stock.');
  }
  requireStores(user, input.fromStoreId, input.toStoreId);

  return withTransaction(async (tx) => {
    await reserveIdempotencyKey(tx, input.idempotencyKey, 'transfer.create');
    const transfer = await postTransferInTx(tx, user, {
      fromStoreId: input.fromStoreId,
      toStoreId: input.toStoreId,
      transferDate: input.transferDate ? parseBusinessDate(input.transferDate) : new Date(),
      note: input.note,
      lines: input.lines,
      idempotencyKey: input.idempotencyKey,
    });
    if (input.idempotencyKey) {
      await tx.idempotencyKey.updateMany({ where: { key: input.idempotencyKey }, data: { resultRef: transfer.id } });
    }
    await recordActivity(tx, user, {
      module: 'transfers',
      action: 'TRANSFER_POSTED',
      entityType: 'Transfer',
      entityId: transfer.id,
      entityRef: transfer.code,
      storeId: input.fromStoreId,
      afterData: { to: input.toStoreId, lines: input.lines.length },
    });
    return transfer;
  });
}

/** Reverses a posted transfer with compensating movements. */
export async function reverseTransfer(
  user: SessionUser,
  input: { transferId: string; reason: string },
): Promise<{ code: string }> {
  if (!user.isAdministrator && !user.permissions.has('transfers.reverse')) {
    throw new ForbiddenError('You need the "transfers.reverse" permission to reverse a transfer.');
  }
  if (input.reason.trim().length < 5) throw new ValidationError('A reason of at least 5 characters is required.', { reason: ['Required'] });

  return withTransaction(async (tx) => {
    const transfer = await tx.transfer.findUnique({
      where: { id: input.transferId },
      select: { id: true, code: true, status: true, fromStoreId: true, toStoreId: true, version: true, lines: { select: { id: true } } },
    });
    if (!transfer) throw new NotFoundError('Transfer');
    requireStores(user, transfer.fromStoreId, transfer.toStoreId);
    if (transfer.status !== 'POSTED') throw new DomainError('Only a posted transfer can be reversed.', 'INVALID_STATUS');

    const movementRows = await tx.inventoryMovement.findMany({
      where: { referenceType: 'TRANSFER', referenceId: transfer.id, reversesMovementId: null },
      select: {
        id: true,
        stockItemId: true,
        sourceBucket: true,
        destinationBucket: true,
        sourceStoreId: true,
        destinationStoreId: true,
        quantity: true,
        transferLineId: true,
        referenceType: true,
        referenceId: true,
        referenceNumber: true,
      },
    });
    if (movementRows.length === 0) throw new ConflictError('No posted movements were found for this transfer.');

    /*
     * §4.4: reversal is the same single movement the other way — destination
     * Available back to source Available. It needs coverage at the destination, which
     * the shared ledger service enforces.
     */
    await reverseMovements(
      tx,
      movementRows,
      { reason: `Transfer ${transfer.code} reversed: ${input.reason}` },
      { actorId: user.id, actorName: user.name, referenceLabel: transfer.code },
    );
    const claimed = await tx.transfer.updateMany({
      where: { id: transfer.id, status: 'POSTED', version: transfer.version },
      data: { status: 'REVERSED', reversedAt: new Date(), reversedById: user.id, reversedByName: user.name, reversalReason: input.reason, version: { increment: 1 } },
    });
    if (claimed.count !== 1) throw new VersionConflictError('transfer');
    await recordActivity(tx, user, {
      module: 'transfers',
      action: 'TRANSFER_REVERSED',
      entityType: 'Transfer',
      entityId: transfer.id,
      entityRef: transfer.code,
      storeId: transfer.fromStoreId,
      reason: input.reason,
    });
    return { code: transfer.code };
  });
}

export async function listTransfers(params: {
  storeId?: string | null;
  storeIds?: string[];
  q?: string;
  status?: string | null;
  page: number;
  pageSize: number;
}) {
  const conditions: Prisma.TransferWhereInput[] = [];
  if (params.storeId) conditions.push({ OR: [{ fromStoreId: params.storeId }, { toStoreId: params.storeId }] });
  else if (params.storeIds && params.storeIds.length > 0) {
    conditions.push({ OR: [{ fromStoreId: { in: params.storeIds } }, { toStoreId: { in: params.storeIds } }] });
  }
  if (params.status) conditions.push({ status: params.status as never });
  if (params.q) {
    conditions.push({
      OR: [
        { code: { contains: params.q, mode: 'insensitive' } },
        { note: { contains: params.q, mode: 'insensitive' } },
        { lines: { some: { snapshotSku: { contains: params.q, mode: 'insensitive' } } } },
      ],
    });
  }
  const where: Prisma.TransferWhereInput = conditions.length > 0 ? { AND: conditions } : {};
  const [rows, total] = await Promise.all([
    prisma.transfer.findMany({
      where,
      skip: (params.page - 1) * params.pageSize,
      take: params.pageSize,
      orderBy: { createdAt: 'desc' },
      select: TRANSFER_LIST_SELECT,
    }),
    prisma.transfer.count({ where }),
  ]);
  return { rows, total };
}

export async function getTransferDetail(id: string): Promise<TransferRow> {
  const transfer = await prisma.transfer.findUnique({ where: { id }, select: TRANSFER_SELECT });
  if (!transfer) throw new NotFoundError('Transfer');
  return transfer;
}

export async function transferStoreOptions() {
  return prisma.store.findMany({ where: { isActive: true }, orderBy: { name: 'asc' }, select: { id: true, name: true, code: true } });
}

/** Stored Available quantities used by the transfer picker and source validation. */
export async function transferAvailability(storeId: string, stockItemIds: string[]) {
  return getAvailability(storeId, stockItemIds);
}
