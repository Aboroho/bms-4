import { Prisma } from '@prisma/client';
import { dec, money } from '@/lib/money';

type ProfitOrderLine = {
  quantity: number;
  status: string;
  productCostSnapshot: Prisma.Decimal | null;
};

type ProfitOrder = {
  channel: string;
  collectedAmount: Prisma.Decimal | null;
  amountPaid: Prisma.Decimal | null;
  deliveryCharge: Prisma.Decimal;
  courierDeductionDelivery: Prisma.Decimal | null;
  courierDeductionCod: Prisma.Decimal | null;
  courierDeductionOther: Prisma.Decimal | null;
  courierDeductionReturn: Prisma.Decimal | null;
  refundedAmount: Prisma.Decimal | null;
  lines: ProfitOrderLine[];
};

export type OrderProfitSnapshot = {
  /** True when every line outcome is delivered/returned/exchanged/damaged/lost. */
  resolved: boolean;
  /** Total inventory cost of resolved line-item quantities (delivered/returned/exchanged/damaged/lost). */
  resolvedLineItemCost: Prisma.Decimal;
  /**
   * Profit/loss amount when resolved; null when unresolved.
   * Formula: Courier Collected + Paid So Far - customer delivery charge (when delivered) - all courier deductions - Resolved Line-Item Cost - Refunded Amount
   */
  profitLossAmount: Prisma.Decimal | null;
  /** Customer-facing delivery charge recognized as a cost only when an online order was delivered. */
  customerDeliveryCharge: Prisma.Decimal;
  /** Actual amount collected by the courier (or 0 for in-store). */
  courierCollected: Prisma.Decimal;
  /** Total customer payments received (advance / direct payment). */
  paidSoFar: Prisma.Decimal;
};

const RESOLVED_LINE_OUTCOMES = new Set(['DELIVERED', 'RETURNED', 'EXCHANGED', 'DAMAGED', 'LOST']);

/**
 * Computes the order-level profit/loss snapshot.
 *
 * Definitions follow the Financial Summary spec:
 * - Courier Collected: actual amount collected by the courier.
 * - Paid So Far: total customer payments received.
 * - Customer delivery charge: recognized only when an online order has delivered lines.
 * - Courier charges: delivery, COD, other, and return amounts reported for the order.
 * - Resolved Line-Item Cost: inventory cost of line-item quantities whose
 *   outcomes are delivered, returned, exchanged, damaged, or lost. Lost stock
 *   is a final outcome and remains a cost even though it earned no revenue.
 *
 * Money-in is split to avoid double-counting when collectedAmount already
 * includes an advance (amountPaid) in this system's storage model.
 */
export function computeOrderProfitSnapshot(order: ProfitOrder): OrderProfitSnapshot {
  const isInStore = order.channel === 'IN_STORE';
  const totalCollectedAmount = dec(order.collectedAmount ?? 0);
  const amountPaid = dec(order.amountPaid ?? 0);

  const paidSoFar = isInStore ? totalCollectedAmount : amountPaid;
  const courierCollected = isInStore
    ? dec(0)
    : (totalCollectedAmount.greaterThan(amountPaid) ? totalCollectedAmount.minus(amountPaid) : dec(0));

  const resolved = order.lines.length > 0 && order.lines.every((line) => RESOLVED_LINE_OUTCOMES.has(line.status));
  const resolvedLineItemCost = order.lines.reduce((sum, line) => {
    if (!RESOLVED_LINE_OUTCOMES.has(line.status)) return sum;
    return sum.plus(dec(line.productCostSnapshot ?? 0).mul(line.quantity));
  }, dec(0));
  const hasDeliveredLines = order.lines.some((line) => line.status === 'DELIVERED' || line.status === 'EXCHANGED');
  const customerDeliveryCharge = !isInStore && hasDeliveredLines ? dec(order.deliveryCharge) : dec(0);

  if (!resolved) {
    return {
      resolved: false,
      resolvedLineItemCost: money(resolvedLineItemCost),
      profitLossAmount: null,
      customerDeliveryCharge: money(customerDeliveryCharge),
      courierCollected: money(courierCollected),
      paidSoFar: money(paidSoFar),
    };
  }

  const courierCharges = dec(order.courierDeductionDelivery ?? 0)
    .plus(dec(order.courierDeductionCod ?? 0))
    .plus(dec(order.courierDeductionOther ?? 0))
    .plus(dec(order.courierDeductionReturn ?? 0));
  const refundedAmount = dec(order.refundedAmount ?? 0);
  const profitLossAmount = courierCollected
    .plus(paidSoFar)
    .minus(customerDeliveryCharge)
    .minus(courierCharges)
    .minus(resolvedLineItemCost)
    .minus(refundedAmount);

  return {
    resolved: true,
    resolvedLineItemCost: money(resolvedLineItemCost),
    profitLossAmount: money(profitLossAmount),
    customerDeliveryCharge: money(customerDeliveryCharge),
    courierCollected: money(courierCollected),
    paidSoFar: money(paidSoFar),
  };
}
