import { describe, expect, it } from 'vitest';
import { pendingOf, derivePurchaseStatus } from '@/features/purchases/domain/purchase-rules';
import {
  reversalInput,
  planReceiptReversals,
  type PurchaseMovement,
} from '@/features/purchases/application/commands/receipt-corrections-shared';

/**
 * Purchase receipt correction behaviour: the ordered = received + pending + lost
 * identity, status derivation from quantities, and corrective movement
 * reversal planning (never a synthetic balance change, never a double
 * reversal).
 */

describe('purchase quantity identity (ordered = received + pending + lost)', () => {
  it('treats pending as the remainder', () => {
    expect(pendingOf({ orderedQuantity: 10, receivedQuantity: 4, lostQuantity: 1 })).toBe(5);
    expect(pendingOf({ orderedQuantity: 10, receivedQuantity: 10, lostQuantity: 0 })).toBe(0);
    expect(pendingOf({ orderedQuantity: 10, receivedQuantity: 0, lostQuantity: 0 })).toBe(10);
    expect(pendingOf({ orderedQuantity: 10, receivedQuantity: 7, lostQuantity: 3 })).toBe(0);
  });

  it('derives status from quantities, not from manual choice', () => {
    const line = (ordered: number, received: number, lost: number) => ({ orderedQuantity: ordered, receivedQuantity: received, lostQuantity: lost });
    expect(derivePurchaseStatus([])).toBe('PENDING');
    expect(derivePurchaseStatus([line(5, 0, 0)])).toBe('PENDING');
    expect(derivePurchaseStatus([line(5, 5, 0)])).toBe('PARTIALLY_RECEIVED');
    expect(derivePurchaseStatus([line(5, 0, 5)])).toBe('PARTIALLY_RECEIVED');
    expect(derivePurchaseStatus([line(5, 2, 1), line(3, 3, 0)])).toBe('PARTIALLY_RECEIVED');
    // A fully-received line and a zero-ordered line still read as received.
    expect(derivePurchaseStatus([line(0, 0, 0), line(4, 4, 0)])).toBe('PARTIALLY_RECEIVED');
  });
});

describe('corrective movement reversals', () => {
  const movement = (overrides: Partial<PurchaseMovement> = {}): PurchaseMovement => ({
    id: 'mv-1',
    stockItemId: 'stock-1',
    sourceBucket: 'IN_AIR',
    destinationBucket: 'AVAILABLE',
    sourceStoreId: 'store-1',
    destinationStoreId: 'store-1',
    quantity: 5,
    purchaseLineId: 'pl-1',
    receiptLineId: 'rl-1',
    reversesMovementId: null,
    referenceType: 'PURCHASE',
    referenceId: 'po-1',
    referenceNumber: 'PO-1',
    createdAt: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  });

  it('reverses the original movement by swapping buckets and stores', () => {
    const input = reversalInput(movement(), 'receipt corrected', 'op-1');
    expect(input.type).toBe('REVERSAL');
    expect(input.sourceBucket).toBe('AVAILABLE');
    expect(input.destinationBucket).toBe('IN_AIR');
    expect(input.sourceStoreId).toBe('store-1');
    expect(input.quantity).toBe(5);
    expect(input.reversesMovementId).toBe('mv-1');
    expect(input.operationId).toBe('op-1');
    expect(input.reason).toBe('receipt corrected');
    expect(input.referenceId).toBe('po-1');
    expect(input.purchaseLineId).toBe('pl-1');
    expect(input.receiptLineId).toBe('rl-1');
  });

  it('plans reversals only against un-reversed receipt movements in the expected buckets', () => {
    const original = movement();
    const otherBucket = movement({ id: 'mv-2', sourceBucket: 'AVAILABLE', destinationBucket: 'DAMAGED' });
    const planned = planReceiptReversals([original, otherBucket], 3, 'IN_AIR', 'AVAILABLE');
    expect(planned).toHaveLength(1);
    expect(planned[0]!.id).toBe('mv-1');
    expect(planned[0]!.quantity).toBe(3);
  });

  it('spans multiple original movements and stops at the requested quantity', () => {
    const first = movement({ id: 'mv-1', quantity: 2 });
    const second = movement({ id: 'mv-2', quantity: 4 });
    const planned = planReceiptReversals([first, second], 5, 'IN_AIR', 'AVAILABLE');
    expect(planned.map((row) => [row.id, row.quantity])).toEqual([
      ['mv-1', 2],
      ['mv-2', 3],
    ]);
  });

  it('accounts for movements already reversed when computing what is left', () => {
    const original = movement({ quantity: 10 });
    const priorReversal = movement({ id: 'mv-r', quantity: 6, reversesMovementId: 'mv-1' });
    const planned = planReceiptReversals([original, priorReversal], 4, 'IN_AIR', 'AVAILABLE');
    expect(planned).toHaveLength(1);
    expect(planned[0]!.quantity).toBe(4);
    // Only 4 of the original 10 remain un-reversed: asking for 5 must fail.
    expect(() => planReceiptReversals([original, priorReversal], 5, 'IN_AIR', 'AVAILABLE')).toThrowError(
      expect.objectContaining({ code: 'RECEIPT_ALREADY_REVERSED' }),
    );
  });

  it('never double-reverses: a fully reversed receipt has nothing left to plan', () => {
    const original = movement({ quantity: 5 });
    const reversal = movement({ id: 'mv-r', quantity: 5, reversesMovementId: 'mv-1' });
    expect(() => planReceiptReversals([original, reversal], 1, 'IN_AIR', 'AVAILABLE')).toThrowError(
      expect.objectContaining({ code: 'RECEIPT_ALREADY_REVERSED' }),
    );
  });

  it('rejects an inconsistent reversal history instead of overshooting', () => {
    const original = movement({ quantity: 5 });
    const overshoot = movement({ id: 'mv-r', quantity: 8, reversesMovementId: 'mv-1' });
    expect(() => planReceiptReversals([original, overshoot], 1, 'IN_AIR', 'AVAILABLE')).toThrowError(
      expect.objectContaining({ code: 'RECEIPT_REVERSAL_CONFLICT' }),
    );
  });
});

describe('receipt corrections stay out of courier reconciliation', () => {
  it('the receipt-correction command never imports courier payment modules', async () => {
    const { readFileSync } = await import('node:fs');
    const source = readFileSync('src/features/purchases/application/commands/receipt-corrections.ts', 'utf8');
    expect(source).not.toContain('payment-sync');
    expect(source).not.toContain('courier');
    expect(source).not.toContain('@/integrations/courier');
  });

  it('payment sync never imports purchase receipt correction modules', async () => {
    const { readFileSync } = await import('node:fs');
    const source = readFileSync('src/features/payments/application/commands/payment-sync.ts', 'utf8');
    expect(source).not.toContain('receipt-corrections');
    expect(source).not.toContain('purchase-rules');
  });
});

describe('draft-stage receivable quantities', () => {
  it('subtracts draft reservations from the pending quantity', async () => {
    const { availableToDraftOf } = await import('@/features/purchases/domain/purchase-rules');
    const line = { orderedQuantity: 10, receivedQuantity: 4, lostQuantity: 1 };
    expect(pendingOf(line)).toBe(5);
    // Two draft receipts already reserve 3 units between them.
    expect(availableToDraftOf(line, 3)).toBe(2);
    expect(availableToDraftOf(line, 5)).toBe(0);
    // Reservations above pending go negative; every caller treats <= 0 as
    // "nothing receivable", so the helper itself stays a plain subtraction.
    expect(availableToDraftOf(line, 7)).toBe(-2);
    expect(availableToDraftOf(line, 0)).toBe(5);
  });
});
