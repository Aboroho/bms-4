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
  courierDeductionDelivery: Prisma.Decimal | null;
  courierDeductionCod: Prisma.Decimal | null;
  refundedAmount: Prisma.Decimal | null;
  lines: ProfitOrderLine[];
};

export type OrderProfitSnapshot = {
  /** True when every line outcome is delivered/returned/exchanged/damaged. */
  resolved: boolean;
  /** Total inventory cost of resolved line-item quantities (delivered/returned/exchanged/damaged). */
  resolvedLineItemCost: Prisma.Decimal;
  /**
   * Profit/loss amount when resolved; null when unresolved.
   * Formula: Courier Collected + Paid So Far - Courier Delivery Charge - Courier COD Charge - Resolved Line-Item Cost - Refunded Amount
   */
  profitLossAmount: Prisma.Decimal | null;
  /** Actual amount collected by the courier (or 0 for in-store). */
  courierCollected: Prisma.Decimal;
  /** Total customer payments received (advance / direct payment). */
  paidSoFar: Prisma.Decimal;
};

const RESOLVED_LINE_OUTCOMES = new Set(['DELIVERED', 'RETURNED', 'EXCHANGED', 'DAMAGED']);

/**
 * Computes the order-level profit/loss snapshot.
 *
 * Definitions follow the Financial Summary spec:
 * - Courier Collected: actual amount collected by the courier.
 * - Paid So Far: total customer payments received.
 * - Resolved Line-Item Cost: inventory cost of line-item quantities whose
 *   outcomes are delivered, returned, exchanged, or damaged.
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

  if (!resolved) {
    return {
      resolved: false,
      resolvedLineItemCost: money(resolvedLineItemCost),
      profitLossAmount: null,
      courierCollected: money(courierCollected),
      paidSoFar: money(paidSoFar),
    };
  }

  const courierDeliveryCharge = dec(order.courierDeductionDelivery ?? 0);
  const courierCodCharge = dec(order.courierDeductionCod ?? 0);
  const refundedAmount = dec(order.refundedAmount ?? 0);
  const profitLossAmount = courierCollected
    .plus(paidSoFar)
    .minus(courierDeliveryCharge)
    .minus(courierCodCharge)
    .minus(resolvedLineItemCost)
    .minus(refundedAmount);

  return {
    resolved: true,
    resolvedLineItemCost: money(resolvedLineItemCost),
    profitLossAmount: money(profitLossAmount),
    courierCollected: money(courierCollected),
    paidSoFar: money(paidSoFar),
  };
}
