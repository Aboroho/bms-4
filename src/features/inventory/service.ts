import 'server-only';

import { prisma, type Tx } from '@/lib/db';
import { availableOf, lockStockBalances } from '@/lib/db-utils';
import { DomainError, ValidationError } from '@/lib/errors';
import type { MovementTypeName, StockBucketName, StockMovementInput, StockMutationContext } from '@/features/inventory/types';

/**
 * Single write path for stock. Every operation that changes a balance — sale,
 * return, purchase receipt, transfer, adjustment, reservation — goes through
 * `applyStockMovements`, which
 *
 *  1. locks the affected balance rows in a deterministic order (deadlock-free),
 *  2. re-validates availability inside the transaction,
 *  3. updates the bucket and appends an immutable ledger row in the same commit.
 *
 * Balances can only be changed together with a movement row, so the ledger can
 * always be replayed to reproduce the current balance.
 */
const BUCKET_FIELD: Record<StockBucketName, 'onHand' | 'damaged' | 'pendingInspection'> = {
  SELLABLE: 'onHand',
  DAMAGED: 'damaged',
  PENDING_INSPECTION: 'pendingInspection',
};

export type AppliedMovement = {
  stockItemId: string;
  storeId: string;
  bucket: StockBucketName;
  quantity: number;
  balanceAfter: number;
};

export async function applyStockMovements(
  tx: Tx,
  movements: StockMovementInput[],
  context: StockMutationContext = {},
): Promise<AppliedMovement[]> {
  if (movements.length === 0) return [];
  const balances = await lockStockBalances(
    tx,
    movements.map((movement) => ({ stockItemId: movement.stockItemId, storeId: movement.storeId })),
  );

  const applied: AppliedMovement[] = [];
  for (const movement of movements) {
    if (!Number.isInteger(movement.quantity)) {
      throw new ValidationError('Stock quantities must be whole numbers.');
    }
    const key = `${movement.stockItemId}:${movement.storeId}`;
    const balance = balances.get(key);
    if (!balance) throw new DomainError('Stock balance row could not be locked. Please retry.', 'STOCK_LOCK');

    const isReservation = movement.type === 'RESERVATION' || movement.type === 'RESERVATION_RELEASE';
    if (movement.bucket === 'SELLABLE' && !isReservation && movement.quantity < 0) {
      const available = availableOf(balance);
      if (available + movement.quantity < 0 && !movement.allowNegative) {
        throw new DomainError(
          `Not enough available stock for this item${context.referenceLabel ? ` in ${context.referenceLabel}` : ''}. Available: ${available}, required: ${Math.abs(movement.quantity)}.`,
          'INSUFFICIENT_STOCK',
        );
      }
    }

    let balanceAfter: number;
    if (isReservation) {
      const reserved = balance.reserved + movement.quantity;
      if (reserved < 0) throw new DomainError('Reservation release exceeds reserved quantity.', 'INVALID_RESERVATION');
      /*
       * Reserving more than is on the shelf is allowed when the caller says so.
       * A pre-order is precisely that promise: the customer has ordered goods
       * that have not arrived, and the reservation records how many are owed.
       * Without this, creating an under-stocked order failed outright — which
       * made the automatic pre-order unreachable and left the availability
       * figure negative (on hand minus reserved) for everything else.
       *
       * The order-level consequences are unchanged: an over-reserved order cannot
       * be confirmed until the stock actually exists (stockShortagesFor).
       */
      if (reserved > balance.onHand && !movement.allowNegative) {
        throw new DomainError('Cannot reserve more than on-hand stock.', 'INVALID_RESERVATION');
      }
      await tx.inventoryStockBalance.update({
        where: { id: balance.id },
        data: { reserved, version: { increment: 1 } },
      });
      balance.reserved = reserved;
      balanceAfter = balance.onHand - reserved;
    } else {
      const field = BUCKET_FIELD[movement.bucket];
      const next = balance[field] + movement.quantity;
      if (next < 0 && !movement.allowNegative) {
        throw new DomainError('This operation would make stock negative.', 'NEGATIVE_STOCK');
      }
      await tx.inventoryStockBalance.update({
        where: { id: balance.id },
        data: { [field]: next, version: { increment: 1 } },
      });
      balance[field] = next;
      balanceAfter = next;
    }

    await tx.inventoryMovement.create({
      data: {
        stockItemId: movement.stockItemId,
        storeId: movement.storeId,
        bucket: movement.bucket,
        quantity: movement.quantity,
        balanceAfter,
        movementType: movement.type as MovementTypeName,
        referenceType: movement.referenceType ?? null,
        referenceId: movement.referenceId ?? null,
        referenceNumber: movement.referenceNumber ?? null,
        reason: movement.reason ?? null,
        note: movement.note ?? null,
        actorId: context.actorId ?? null,
        actorName: context.actorName ?? null,
      },
    });
    applied.push({ stockItemId: movement.stockItemId, storeId: movement.storeId, bucket: movement.bucket, quantity: movement.quantity, balanceAfter });
  }
  return applied;
}

/** Reads on-hand/reserved/available for a set of stock items in one store. */
export async function getAvailability(
  storeId: string,
  stockItemIds: string[],
): Promise<Map<string, { onHand: number; reserved: number; available: number; damaged: number; pendingInspection: number }>> {
  if (stockItemIds.length === 0) return new Map();
  const rows = await prisma.inventoryStockBalance.findMany({
    where: { storeId, stockItemId: { in: stockItemIds } },
    select: { stockItemId: true, onHand: true, reserved: true, pendingInspection: true, damaged: true },
  });
  const result = new Map<string, { onHand: number; reserved: number; available: number; damaged: number; pendingInspection: number }>();
  for (const id of stockItemIds) {
    const row = rows.find((candidate) => candidate.stockItemId === id);
    result.set(id, {
      onHand: row?.onHand ?? 0,
      reserved: row?.reserved ?? 0,
      available: (row?.onHand ?? 0) - (row?.reserved ?? 0),
      damaged: row?.damaged ?? 0,
      pendingInspection: row?.pendingInspection ?? 0,
    });
  }
  return result;
}

export async function getBalanceList(storeId: string, stockItemIds: string[]) {
  if (stockItemIds.length === 0) return [];
  return prisma.inventoryStockBalance.findMany({
    where: { storeId, stockItemId: { in: stockItemIds } },
    select: { stockItemId: true, onHand: true, reserved: true, damaged: true, pendingInspection: true },
  });
}
