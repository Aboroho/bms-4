import type { Prisma } from '@prisma/client';
import { dec, discountAmount, lineAmount, money, sum, type DecimalValue } from '@/lib/money';
import { can } from '@/lib/auth/authorize';

/**
 * Order pricing.
 *
 * Money rules:
 *  - Each line total = (unitPrice × quantity) − line discount, rounded half-up.
 *  - Order discount is computed on the sum of line totals.
 *  - The customer collectable amount = line totals − order discount + delivery.
 *  - Price overrides are flagged on the line and recorded in the activity log.
 *
 * This module is pure (no I/O) so it is shared by the server and the order form
 * preview, and it is unit-tested directly.
 */
export type PricedLine = {
  lineTotal: Prisma.Decimal;
  lineDiscount: Prisma.Decimal;
};

export type OrderTotals = {
  grossAmount: Prisma.Decimal;
  lineDiscountTotal: Prisma.Decimal;
  orderDiscountAmount: Prisma.Decimal;
  deliveryCharge: Prisma.Decimal;
  customerCollectable: Prisma.Decimal;
  lines: PricedLine[];
};

export type PricableLine = {
  quantity: number;
  unitPrice: DecimalValue;
  discountType?: 'FIXED' | 'PERCENT' | null;
  discountValue?: DecimalValue | null;
};

export function priceOrderLine(line: PricableLine): PricedLine {
  const gross = lineAmount(line.quantity, line.unitPrice);
  const discount =
    line.discountType && line.discountValue
      ? discountAmount(gross, { type: line.discountType, value: line.discountValue })
      : dec(0);
  return { lineTotal: money(gross.minus(discount)), lineDiscount: money(discount) };
}

export function priceOrder(input: {
  lines: PricableLine[];
  deliveryCharge?: DecimalValue | null;
  orderDiscountType?: 'FIXED' | 'PERCENT' | null;
  orderDiscountValue?: DecimalValue | null;
}): OrderTotals {
  const priced = input.lines.map(priceOrderLine);
  const grossAmount = sum(input.lines.map((line) => lineAmount(line.quantity, line.unitPrice)));
  const lineDiscountTotal = sum(priced.map((line) => line.lineDiscount));
  const afterLineDiscounts = grossAmount.minus(lineDiscountTotal);
  const orderDiscountAmount =
    input.orderDiscountType && input.orderDiscountValue
      ? discountAmount(afterLineDiscounts, { type: input.orderDiscountType, value: input.orderDiscountValue })
      : dec(0);
  const deliveryCharge = money(dec(input.deliveryCharge ?? 0));
  const customerCollectable = money(afterLineDiscounts.minus(orderDiscountAmount).plus(deliveryCharge));
  return {
    grossAmount: money(grossAmount),
    lineDiscountTotal: money(lineDiscountTotal),
    orderDiscountAmount: money(orderDiscountAmount),
    deliveryCharge,
    customerCollectable,
    lines: priced,
  };
}

/**
 * What the customer still owes on delivery, after any advance already taken.
 *
 * The advance is money the shop holds, so it reduces what the courier collects
 * at the door. In-store sales are paid in full at the counter and never carry an
 * advance, so their payable equals the collectable.
 */
export function payableAfterAdvance(input: { customerCollectable: DecimalValue; amountPaid?: DecimalValue | null }): Prisma.Decimal {
  const collectable = money(dec(input.customerCollectable));
  const advance = dec(input.amountPaid ?? 0);
  if (advance.lessThanOrEqualTo(0)) return collectable;
  const payable = collectable.minus(advance);
  // An advance larger than the order is a refund problem, not a negative bill.
  return payable.lessThan(0) ? money(dec(0)) : money(payable);
}

/**
 * Validates collected amounts. Collection can never exceed what the customer
 * must pay (refunds are separate records capped at the collected amount).
 */
export function assertCollectedWithinCollectable(collected: DecimalValue, collectable: DecimalValue): void {
  if (dec(collected).greaterThan(dec(collectable))) {
    throw new Error(`Collected amount (${collected}) cannot exceed the customer collectable amount (${collectable}).`);
  }
}

/** Share of an order-level amount attributable to a line, by line total. */
export function lineShare(amount: DecimalValue, lineTotal: DecimalValue, totalOfLines: DecimalValue): Prisma.Decimal {
  const total = dec(totalOfLines);
  if (total.lessThanOrEqualTo(0)) return dec(0);
  return money(dec(amount).times(dec(lineTotal)).dividedBy(total));
}
