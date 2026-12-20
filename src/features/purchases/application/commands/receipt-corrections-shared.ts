import 'server-only';
import { DomainError } from '@/lib/errors';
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
