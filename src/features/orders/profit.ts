import { Prisma } from '@prisma/client';
import { dec, money } from '@/lib/money';

type ProfitOrderLine = {
  quantity: number;
  status: string;
  productCostSnapshot: Prisma.Decimal | null;
};

export type ProfitOrder = {
  channel: string;
  isExchange?: boolean;
  originalOrderId?: string | null;
  collectedAmount: Prisma.Decimal | null;
  amountPaid: Prisma.Decimal | null;
  courierDeductionDelivery: Prisma.Decimal | null;
  courierDeductionCod: Prisma.Decimal | null;
  refundedAmount?: Prisma.Decimal | null;
  exchangeLinksAsNew?: Array<{
    quantity: number;
    status: string;
    originalLine: { productCostSnapshot: Prisma.Decimal | null };
  }>;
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
 * P/L = Total Collected + linked original exchange-item cost - Courier Delivery
 * Charge - historical cost of Delivered, Exchanged, and Exchange Processing
 * quantities. COD charges are excluded from order P/L and applied once at the
 * courier-payment level. Missing or non-applicable fields are zero. Partial
 * outcomes use each split line's actual quantity and historical product-cost snapshot.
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

  // Exchange cost belongs to the original item attached through ExchangeLink,
  // not the replacement order's own line costs or its legacy header snapshot.
  const exchangeItemCost = order.isExchange && order.originalOrderId
    ? money((order.exchangeLinksAsNew ?? []).reduce((total, link) => {
        if (link.status === 'CANCELLED' || link.quantity <= 0) return total;
        return total.plus(dec(link.originalLine.productCostSnapshot ?? 0).times(link.quantity));
      }, dec(0)))
    : dec(0);
  const courierDeliveryCharge = isInStore ? dec(0) : money(dec(order.courierDeductionDelivery ?? 0));
  const codCharge = isInStore ? dec(0) : money(dec(order.courierDeductionCod ?? 0));
  const refundedAmount = money(dec(order.refundedAmount ?? 0));
  const profitLossAmount = money(
    totalCollected
      .plus(exchangeItemCost)
      .minus(courierDeliveryCharge)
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
