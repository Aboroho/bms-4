import 'server-only';
import { type Tx } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';
import { ConflictError, DomainError, ForbiddenError, NotFoundError, ValidationError, VersionConflictError } from '@/lib/errors';
import { nextDocumentNumber } from '@/lib/documents';
import { recordActivity } from '@/lib/activity';
import { reserveIdempotencyKey } from '@/lib/idempotency';
import { parseBusinessDate } from '@/lib/dates';
import { applyMovements, reverseMovements } from '@/features/inventory/application/movement.service';
import { canInStore } from '@/lib/auth/authorize';
import { type SessionUser } from '@/lib/auth/session';


export type TransferLineInput = { stockItemId: string; quantity: number };

export type TransferInput = {
  fromStoreId: string;
  toStoreId: string;
  transferDate?: string | null;
  note?: string | null;
  lines: TransferLineInput[];
  idempotencyKey?: string | null;
};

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
    where: { id: { in: [input.fromStoreId, input.toStoreId] }, isActive: true, deletedAt: null },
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
  requireStores(user, input.fromStoreId, input.toStoreId, 'transfers.create');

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
  if (input.reason.trim().length < 5) throw new ValidationError('A reason of at least 5 characters is required.', { reason: ['Required'] });

  return withTransaction(async (tx) => {
    const transfer = await tx.transfer.findUnique({
      where: { id: input.transferId },
      select: { id: true, code: true, status: true, fromStoreId: true, toStoreId: true, version: true, lines: { select: { id: true } } },
    });
    if (!transfer) throw new NotFoundError('Transfer');
    requireStores(user, transfer.fromStoreId, transfer.toStoreId, 'transfers.reverse');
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

/**
 * A transfer touches two stores, so the operation's permission must hold in
 * EACH of them. Membership in both stores is not sufficient, and holding the
 * permission only in the globally selected store must never authorise a
 * transfer into or out of a store where the user lacks it.
 */
function requireStores(
  user: SessionUser,
  fromStoreId: string,
  toStoreId: string,
  permission: 'transfers.create' | 'transfers.reverse',
): void {
  if (!canInStore(user, fromStoreId, permission) || !canInStore(user, toStoreId, permission)) {
    throw new ForbiddenError(`You need the "${permission}" permission in both stores for this operation.`);
  }
  if (fromStoreId === toStoreId) throw new ValidationError('Choose two different stores.', { toStoreId: ['Same store'] });
}
