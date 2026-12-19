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
  refundedAmount?: Prisma.Decimal | null;
  exchangeItemCost?: Prisma.Decimal | null;
  lines: ProfitOrderLine[];
};

export type OrderProfitSnapshot = {
  /** True when every line has a final delivered, cancelled, return, damage, or loss outcome. */
  resolved: boolean;
  /** Historical cost of qualifying Delivered, Exchanged, and Exchange Processing quantities. */
  resolvedLineItemCost: Prisma.Decimal;
  /** The shared order contribution, including partial delivered quantities. */
  profitLossAmount: Prisma.Decimal;
  /** Total system collection; collectedAmount already includes any pre-collected amount. */
  totalCollected: Prisma.Decimal;
  /** Collection split retained for order-detail display. */
  courierCollected: Prisma.Decimal;
  paidSoFar: Prisma.Decimal;
  courierDeliveryCharge: Prisma.Decimal;
  codCharge: Prisma.Decimal;
  exchangeItemCost: Prisma.Decimal;
  refundedAmount: Prisma.Decimal;
};

const COST_BEARING_DELIVERED_STATUSES = new Set(['DELIVERED', 'EXCHANGED', 'EXCHANGE_PROCESSING']);
const FINAL_LINE_STATUSES = new Set([
  'DELIVERED',
  'EXCHANGED',
  'EXCHANGE_PROCESSING',
  'CANCELLED',
  'RETURNED',
  'DAMAGED',
  'LOST',
]);

/**
 * One shared financial contribution for every order source.
 *
 * Total Collected uses the order's recorded total when present. In this schema,
 * `collectedAmount` already includes the advance/pre-collected amount; adding
 * `amountPaid` to it would count that money twice. `amountPaid` is only a fallback
 * for older rows where the total collection was not stored.
 *
 * P/L = Total Collected + Exchange Item Cost - COD Charge - Courier Delivery
 * Charge - Refunds - Historical cost of qualifying delivered quantities.
 * Missing or non-applicable fields are zero. Partial delivery is supported
 * because each line row carries the quantity in its single current status.
 */
export function computeOrderProfitSnapshot(order: ProfitOrder): OrderProfitSnapshot {
  const isInStore = order.channel === 'IN_STORE';
  const amountPaid = dec(order.amountPaid ?? 0);
  const totalCollected = money(order.collectedAmount === null ? amountPaid : dec(order.collectedAmount));
  const paidSoFar = isInStore ? totalCollected : amountPaid;
  const courierCollected = isInStore
    ? dec(0)
    : money(totalCollected.minus(amountPaid).greaterThan(0) ? totalCollected.minus(amountPaid) : 0);

  const resolvedLineItemCost = money(order.lines.reduce((sum, line) => {
    if (!COST_BEARING_DELIVERED_STATUSES.has(line.status) || line.quantity <= 0) return sum;
    return sum.plus(dec(line.productCostSnapshot ?? 0).times(line.quantity));
  }, dec(0)));
  const resolved = order.lines.length > 0 && order.lines.every((line) => FINAL_LINE_STATUSES.has(line.status));

  // An exchange cost is a historical snapshot captured at exchange initiation;
  // regular orders and sources without that field contribute zero.
  const exchangeItemCost = money(dec(order.exchangeItemCost ?? 0));
  const courierDeliveryCharge = isInStore ? dec(0) : money(dec(order.courierDeductionDelivery ?? 0));
  const codCharge = isInStore ? dec(0) : money(dec(order.courierDeductionCod ?? 0));
  const refundedAmount = money(dec(order.refundedAmount ?? 0));
  const profitLossAmount = money(
    totalCollected
      .plus(exchangeItemCost)
      .minus(codCharge)
      .minus(courierDeliveryCharge)
      .minus(refundedAmount)
      .minus(resolvedLineItemCost),
  );

  return {
    resolved,
    resolvedLineItemCost,
    profitLossAmount,
    totalCollected,
    courierCollected,
    paidSoFar,
    courierDeliveryCharge,
    codCharge,
    exchangeItemCost,
    refundedAmount,
  };
}
