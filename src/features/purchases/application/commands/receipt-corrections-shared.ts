import 'server-only';
import { DomainError } from '@/lib/errors';
import type { Tx } from '@/lib/db';
import type { BucketName, MovementInput } from '@/features/inventory/shared';

/**
 * Replaces the active items on one receipt. Existing item costs remain historical;
 * only their quantities may change. Each delta is posted as a new movement or a
 * compensating reversal, while the receipt line itself reflects its active
 * quantity. Omitted items are soft-deleted, never physically removed.
 */
export const PURCHASE_MOVEMENT_SELECT = {
  id: true,
  stockItemId: true,
  sourceBucket: true,
  destinationBucket: true,
  sourceStoreId: true,
  destinationStoreId: true,
  quantity: true,
  purchaseLineId: true,
  receiptLineId: true,
  reversesMovementId: true,
  referenceType: true,
  referenceId: true,
  referenceNumber: true,
  createdAt: true,
} as const;

export type PurchaseMovement = {
  id: string;
  stockItemId: string;
  sourceBucket: BucketName;
  destinationBucket: BucketName;
  sourceStoreId: string | null;
  destinationStoreId: string | null;
  quantity: number;
  purchaseLineId: string | null;
  receiptLineId: string | null;
  reversesMovementId: string | null;
  referenceType: 'PURCHASE';
  referenceId: string;
  referenceNumber: string | null;
  createdAt: Date;
};

/** Plans reversals against the un-reversed receipt movements, never against a
 * synthetic balance change. The caller applies all rows in its transaction. */
export function reversalInput(movement: PurchaseMovement, reason: string, operationId: string): MovementInput {
  return {
    stockItemId: movement.stockItemId,
    sourceBucket: movement.destinationBucket,
    destinationBucket: movement.sourceBucket,
    sourceStoreId: movement.destinationStoreId,
    destinationStoreId: movement.sourceStoreId,
    quantity: movement.quantity,
    type: 'REVERSAL',
    referenceType: 'PURCHASE',
    referenceId: movement.referenceId,
    referenceNumber: movement.referenceNumber,
    purchaseLineId: movement.purchaseLineId,
    receiptLineId: movement.receiptLineId,
    reversesMovementId: movement.id,
    operationId,
    reason,
  };
}

export function planReceiptReversals(
  movements: PurchaseMovement[],
  quantity: number,
  expectedSource: BucketName,
  expectedDestination: BucketName,
): PurchaseMovement[] {
  let remaining = quantity;
  const planned: PurchaseMovement[] = [];
  const originals = movements.filter((movement) =>
    movement.reversesMovementId === null &&
    movement.sourceBucket === expectedSource &&
    movement.destinationBucket === expectedDestination,
  );

  for (const original of originals) {
    if (remaining === 0) break;
    const alreadyReversed = movements
      .filter((movement) => movement.reversesMovementId === original.id)
      .reduce((sum, movement) => sum + movement.quantity, 0);
    const available = original.quantity - alreadyReversed;
    if (available < 0) throw new DomainError('The receipt has inconsistent reversal history.', 'RECEIPT_REVERSAL_CONFLICT');
    const amount = Math.min(remaining, available);
    if (amount <= 0) continue;
    planned.push({ ...original, quantity: amount });
    remaining -= amount;
  }

  if (remaining > 0) {
    throw new DomainError('The receipt item has no remaining movement quantity to reverse.', 'RECEIPT_ALREADY_REVERSED');
  }
  return planned;
}

/**
 * Active draft-receipt reservations per purchase line, inside the caller's
 * transaction. A draft (unconfirmed, not deleted) receipt reserves part of the
 * remaining receivable quantity without touching any ledger bucket or received
 * counter; these sums are the draft side of
 *
 *   available to draft = ordered − confirmed received − lost − draft reserved
 *
 * Ordinary and extra receipts are tracked separately: ordinary reservations
 * compete for the ordered quantity, extra receipts sit outside it.
 */
export async function draftReservationsByLine(
  tx: Tx,
  purchaseId: string,
): Promise<Map<string, { ordinary: number; extra: number }>> {
  const rows = await tx.purchaseReceiptLine.findMany({
    where: {
      deletedAt: null,
      quantity: { gt: 0 },
      receipt: { is: { purchaseId, deletedAt: null, confirmedAt: null } },
    },
    select: { purchaseLineId: true, quantity: true, isExtraReceived: true },
  });
  const reservations = new Map<string, { ordinary: number; extra: number }>();
  for (const row of rows) {
    const current = reservations.get(row.purchaseLineId) ?? { ordinary: 0, extra: 0 };
    if (row.isExtraReceived) current.extra += row.quantity;
    else current.ordinary += row.quantity;
    reservations.set(row.purchaseLineId, current);
  }
  return reservations;
}

/** Receipt history blocks cancellation the moment any receipt record exists —
 * active or deleted, draft or confirmed — or any received quantity stands. */
export async function purchaseHasReceiptHistory(tx: Tx, purchaseId: string): Promise<boolean> {
  const receiptCount = await tx.purchaseReceipt.count({ where: { purchaseId } });
  if (receiptCount > 0) return true;
  const lines = await tx.purchaseLine.findMany({
    where: { purchaseId },
    select: { receivedQuantity: true, extraReceivedQuantity: true },
  });
  return lines.some((line) => line.receivedQuantity > 0 || line.extraReceivedQuantity > 0);
}
