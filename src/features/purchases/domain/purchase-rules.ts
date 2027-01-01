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

/*
 * Draft receipts reserve part of the remaining receivable quantity without
 * touching any ledger bucket or received counter. Every UI and command uses
 * this one calculation so the receiving form, the purchase editor and the
 * authoritative server validations agree:
 *
 *   available to draft = ordered − confirmed received − lost − active draft
 *
 * `receivedQuantity` and `extraReceivedQuantity` mean CONFIRMED quantities
 * only; draft receipts are tracked separately through their reservations.
 */

/** The quantity a line's active draft receipts reserve (ordinary + extra). */
export type DraftReservation = number;

/**
 * Quantity still receivable by a NEW draft: what is ordered but neither
 * confirmed received, written off as lost, nor already reserved by active
 * draft receipts. `pendingOf` stays the confirmed-only remainder; this adds
 * the draft reservations on top of it.
 */
export function availableToDraftOf(
  line: { orderedQuantity: number; receivedQuantity: number; lostQuantity: number },
  draftReserved: number,
): number {
  return pendingOf(line) - draftReserved;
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

/**
 * Sum of CONFIRMED, active receipt line totals. Draft receipts have not moved
 * any stock yet — their cost is intent, not recorded received value — and
 * soft-deleted receipts/lines are history only, so neither contributes.
 */
export function receivedValueOf(receipts: Array<{
  confirmedAt?: Date | null;
  deletedAt?: Date | null;
  lines: Array<{ lineTotal: Prisma.Decimal; deletedAt?: Date | null }>;
}>): Prisma.Decimal {
  return receipts.reduce(
    (total, receipt) => (receipt.deletedAt || !receipt.confirmedAt)
      ? total
      : total.add(receipt.lines
          .filter((line) => !line.deletedAt)
          .reduce((inner, line) => inner.add(line.lineTotal), dec(0))),
    dec(0),
  );
}

export { pendingOf as pendingQuantityOf };
