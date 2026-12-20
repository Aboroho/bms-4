import { dec, money, sum, type DecimalValue, type Decimal } from '@/lib/money';

/**
 * Order financial domain.
 *
 * This is the single implementation of the order money model. Everything that
 * needs a collected total, a charge total, a product cost, an exchange credit
 * or a profit/loss figure calls into this module: order detail, order lists,
 * reports, payment reconciliation, payment batches and accounting batches.
 *
 * Records are authoritative; nothing here reads a cached financial column from
 * `Order`.
 *
 *   Net Received   = Σ collections − Σ charges
 *   Product Cost   = Σ (productCostSnapshot × quantity) for lines in
 *                    { DELIVERED, EXCHANGED, EXCHANGE_PROCESSING }
 *   P/L            = Net Received − Σ refunds − Product Cost + Original Exchanged Cost
 *
 * Notes
 *  - "Original Exchanged Cost" is the historical cost of the *original* items
 *    the customer handed back, captured on the exchange link when the exchange
 *    was created. It is never recomputed from the replacement lines and never
 *    read from live product costs.
 *  - A missing product cost snapshot (or a missing exchange cost snapshot) makes
 *    the order unresolved. Unresolved is never treated as zero.
 */

/** Statuses whose quantities carry product cost (goods have left for the customer). */
export const COST_BEARING_LINE_STATUSES = ['DELIVERED', 'EXCHANGED', 'EXCHANGE_PROCESSING'] as const;

/** Statuses that are final outcomes, i.e. no further quantity movement is expected. */
export const FINAL_LINE_STATUSES = [
  'DELIVERED',
  'EXCHANGED',
  'EXCHANGE_PROCESSING',
  'RETURN_PROCESSING',
  'RETURNED',
  'CANCELLED',
  'DAMAGED',
  'LOST',
] as const;

const COST_BEARING = new Set<string>(COST_BEARING_LINE_STATUSES);
const FINAL = new Set<string>(FINAL_LINE_STATUSES);

export function isCostBearingLineStatus(status: string): boolean {
  return COST_BEARING.has(status);
}

export function isFinalLineStatus(status: string): boolean {
  return FINAL.has(status);
}

export type FinancialCollectionSource = 'MANUAL' | 'COURIER' | 'ONLINE';
export type FinancialPaymentMethod = 'CASH' | 'BKASH' | 'NAGAD' | 'BANK_TRANSFER' | 'OTHER';

export type FinancialCollection = {
  id: string;
  amount: DecimalValue;
  source: FinancialCollectionSource;
  paymentMethod: FinancialPaymentMethod;
  sourceKey?: string | null;
  externalRef?: string | null;
  collectedAt: Date;
};

export type FinancialChargeType =
  | 'COURIER_DELIVERY'
  | 'COURIER_COD'
  | 'COURIER_OTHER'
  | 'COURIER_RETURN'
  | 'MANUAL'
  | 'SYSTEM';

export type FinancialCharge = {
  id: string;
  amount: DecimalValue;
  chargeType: FinancialChargeType;
  source: 'COURIER' | 'MANUAL' | 'SYSTEM';
  sourceKey?: string | null;
  externalRef?: string | null;
  chargedAt: Date;
};

export type FinancialRefund = {
  id?: string;
  code?: string;
  amount: DecimalValue;
  method?: string;
  refundDate?: Date;
};

export type FinancialLine = {
  id: string;
  status: string;
  quantity: number;
  productCostSnapshot: DecimalValue | null;
  lineTotal?: DecimalValue | null;
  productTitle?: string;
  sku?: string;
};

/** Immutable cost of the original items handed back by the customer. */
export type FinancialExchangeLink = {
  id: string;
  quantity: number;
  status: string;
  originalUnitCostSnapshot: DecimalValue | null;
  originalCostSnapshot?: DecimalValue | null;
};

export type OrderFinancialInput = {
  id?: string;
  channel?: string;
  isExchange?: boolean;
  originalOrderId?: string | null;
  collectable?: DecimalValue | null;
  collections: FinancialCollection[];
  charges: FinancialCharge[];
  refunds: FinancialRefund[];
  lines: FinancialLine[];
  exchangeLinks?: FinancialExchangeLink[];
};

export type OrderFinancials = {
  /** Every collection recorded against the order. */
  totalCollected: Decimal;
  /** Every charge recorded against the order (courier, manual, system). */
  totalCharges: Decimal;
  /** totalCollected − totalCharges. */
  netReceived: Decimal;
  /** Σ refund records. */
  totalRefunds: Decimal;
  /** Historical cost of delivered / exchanged / exchange-processing quantities. */
  productCost: Decimal;
  /** Historical cost of the original items an exchange handed back. */
  originalExchangedCost: Decimal;
  /** netReceived − totalRefunds − productCost + originalExchangedCost. */
  profitLoss: Decimal;
  /** False when a cost snapshot is missing or a line has no final outcome. */
  resolved: boolean;
  /** Human-readable reasons the order is not resolvable, for UI and validation. */
  unresolvedReasons: string[];
  /** Splits kept for display; they sum to totalCollected. */
  courierCollected: Decimal;
  manualCollected: Decimal;
  onlineCollected: Decimal;
  /** Splits kept for display; they sum to totalCharges. */
  courierDeliveryCharge: Decimal;
  courierCodCharge: Decimal;
  courierOtherCharges: Decimal;
  courierReturnCharges: Decimal;
  manualCharges: Decimal;
  systemCharges: Decimal;
  /** The authoritative collectable amount, when one is recorded. */
  collectable: Decimal | null;
  /** Collectable − collections (never negative; use the refund records for over-collection). */
  outstanding: Decimal;
};

/** The amount the customer must pay: gross − line discounts − order discount + delivery. */
export function computeCollectableAmount(input: {
  grossAmount: DecimalValue;
  lineDiscountTotal: DecimalValue;
  orderDiscountAmount: DecimalValue;
  deliveryCharge: DecimalValue;
}): Decimal {
  return money(
    dec(input.grossAmount).minus(dec(input.lineDiscountTotal)).minus(dec(input.orderDiscountAmount)).plus(dec(input.deliveryCharge)),
  );
}

/**
 * In-store sales are paid at the counter and never carry a delivery charge.
 * Callers use this to reject a non-zero charge with a validation error rather
 * than silently storing one.
 */
export function inStoreDeliveryChargeViolation(channel: string, deliveryCharge: DecimalValue): boolean {
  return channel === 'IN_STORE' && !dec(deliveryCharge).isZero();
}

export function computeOrderFinancials(input: OrderFinancialInput): OrderFinancials {
  const collections = input.collections ?? [];
  const charges = input.charges ?? [];
  const refunds = input.refunds ?? [];
  const lines = input.lines ?? [];
  const exchangeLinks = input.exchangeLinks ?? [];

  const totalCollected = money(sum(collections.map((collection) => collection.amount)));
  const totalCharges = money(sum(charges.map((charge) => charge.amount)));
  const netReceived = money(totalCollected.minus(totalCharges));
  const totalRefunds = money(sum(refunds.map((refund) => refund.amount)));

  const sumBy = <T,>(rows: T[], pick: (row: T) => DecimalValue) => money(sum(rows.map(pick)));
  const courierCollected = sumBy(collections.filter((c) => c.source === 'COURIER'), (c) => c.amount);
  const manualCollected = sumBy(collections.filter((c) => c.source === 'MANUAL'), (c) => c.amount);
  const onlineCollected = sumBy(collections.filter((c) => c.source === 'ONLINE'), (c) => c.amount);
  const courierDeliveryCharge = sumBy(charges.filter((c) => c.chargeType === 'COURIER_DELIVERY'), (c) => c.amount);
  const courierCodCharge = sumBy(charges.filter((c) => c.chargeType === 'COURIER_COD'), (c) => c.amount);
  const courierOtherCharges = sumBy(charges.filter((c) => c.chargeType === 'COURIER_OTHER'), (c) => c.amount);
  const courierReturnCharges = sumBy(charges.filter((c) => c.chargeType === 'COURIER_RETURN'), (c) => c.amount);
  const manualCharges = sumBy(charges.filter((c) => c.chargeType === 'MANUAL'), (c) => c.amount);
  const systemCharges = sumBy(charges.filter((c) => c.chargeType === 'SYSTEM'), (c) => c.amount);

  const unresolvedReasons: string[] = [];
  if (lines.length === 0) unresolvedReasons.push('The order has no lines.');

  let productCost = dec(0);
  for (const line of lines) {
    if (!isCostBearingLineStatus(line.status) || line.quantity <= 0) continue;
    if (line.productCostSnapshot === null || line.productCostSnapshot === undefined) {
      unresolvedReasons.push(`Line ${line.sku ?? line.id} has no product cost snapshot.`);
      continue;
    }
    productCost = productCost.plus(dec(line.productCostSnapshot).times(line.quantity));
  }
  productCost = money(productCost);

  const openLines = lines.filter((line) => !isFinalLineStatus(line.status));
  if (openLines.length > 0) {
    unresolvedReasons.push(
      `Line status not final: ${[...new Set(openLines.map((line) => line.status))].join(', ')}.`,
    );
  }

  let originalExchangedCost = dec(0);
  for (const link of exchangeLinks) {
    if (link.status === 'CANCELLED') continue;
    if (link.originalUnitCostSnapshot === null || link.originalUnitCostSnapshot === undefined) {
      unresolvedReasons.push(`Exchange link ${link.id} has no original cost snapshot.`);
      continue;
    }
    const captured = link.originalCostSnapshot === null || link.originalCostSnapshot === undefined
      ? money(dec(link.originalUnitCostSnapshot).times(link.quantity))
      : money(dec(link.originalCostSnapshot));
    originalExchangedCost = originalExchangedCost.plus(captured);
  }
  originalExchangedCost = money(originalExchangedCost);

  const profitLoss = money(netReceived.minus(totalRefunds).minus(productCost).plus(originalExchangedCost));
  const collectable = input.collectable === null || input.collectable === undefined ? null : money(dec(input.collectable));
  const outstanding = collectable === null
    ? dec(0)
    : collectable.minus(totalCollected).lessThan(0)
      ? money(dec(0))
      : money(collectable.minus(totalCollected));

  return {
    totalCollected,
    totalCharges,
    netReceived,
    totalRefunds,
    productCost,
    originalExchangedCost,
    profitLoss,
    resolved: unresolvedReasons.length === 0,
    unresolvedReasons: [...new Set(unresolvedReasons)],
    courierCollected,
    manualCollected,
    onlineCollected,
    courierDeliveryCharge,
    courierCodCharge,
    courierOtherCharges,
    courierReturnCharges,
    manualCharges,
    systemCharges,
    collectable,
    outstanding,
  };
}

/**
 * What is still collectable after money already received. Never negative: an
 * over-collection is corrected with a refund, not a negative COD amount.
 */
export function outstandingAfterCollections(collectable: DecimalValue | null, collected: DecimalValue): Decimal {
  if (collectable === null || collectable === undefined) return dec(0);
  const outstanding = dec(collectable).minus(dec(collected));
  return outstanding.lessThan(0) ? money(dec(0)) : money(outstanding);
}

/**
 * Settlement is a separate dimension: it answers "has the customer's money
 * arrived?" and never changes a collection or a cost.
 */
export function deriveSettlementStatus(input: {
  channel?: string;
  collectable: DecimalValue | null;
  totalCollected: DecimalValue;
  hasActiveCourierPayment: boolean;
}): 'SETTLED' | 'IN_PAYMENT' | 'UNSETTLED' | 'NOT_APPLICABLE' {
  const collected = dec(input.totalCollected);
  const collectable = input.collectable === null ? null : dec(input.collectable);
  if (collectable !== null && collected.greaterThanOrEqualTo(collectable)) return 'SETTLED';
  if (input.hasActiveCourierPayment) return 'SETTLED';
  return collected.greaterThan(0) ? 'IN_PAYMENT' : 'UNSETTLED';
}
