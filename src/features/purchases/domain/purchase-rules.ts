import 'server-only';
import type { Prisma } from '@prisma/client';
import type { PurchaseStatus } from '@prisma/client';
import { dec } from '@/lib/money';

export type PurchaseLineSnapshot = {
  stockItemId: string;
  quantity: number;
  unitCost: string | null;
};

/** Ordered = received + pending + lost. Pending is the remainder. */
export function pendingOf(line: { orderedQuantity: number; receivedQuantity: number; lostQuantity: number }): number {
  return line.orderedQuantity - line.receivedQuantity - line.lostQuantity;
}

/** Purchase status is derived from quantities; only Complete and Cancel are manual (§3.4). */
export function derivePurchaseStatus(
  lines: Array<{ orderedQuantity: number; receivedQuantity: number; lostQuantity: number }>,
): Exclude<PurchaseStatus, 'COMPLETE' | 'CANCELLED'> {
  const orderedLines = lines.filter((line) => line.orderedQuantity > 0);
  if (orderedLines.length === 0) return 'PENDING';
  if (orderedLines.every((line) => pendingOf(line) === 0)) return 'PARTIALLY_RECEIVED';
  if (orderedLines.every((line) => line.receivedQuantity + line.lostQuantity === 0)) return 'PENDING';
  return 'PARTIALLY_RECEIVED';
}

/** Sum of active receipt line totals — soft-deleted headers and items are history only. */
export function receivedValueOf(receipts: Array<{
  deletedAt?: Date | null;
  lines: Array<{ lineTotal: Prisma.Decimal; deletedAt?: Date | null }>;
}>): Prisma.Decimal {
  return receipts.reduce(
    (total, receipt) => receipt.deletedAt
      ? total
      : total.add(receipt.lines
          .filter((line) => !line.deletedAt)
          .reduce((inner, line) => inner.add(line.lineTotal), dec(0))),
    dec(0),
  );
}

export { pendingOf as pendingQuantityOf };
