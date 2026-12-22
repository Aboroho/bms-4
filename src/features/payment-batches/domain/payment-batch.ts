import { dec, money, sum, type Decimal, type DecimalValue } from '@/lib/money';
import { can } from '@/lib/auth/authorize';
import {
  computeOrderFinancials,
  isCostBearingLineStatus,
  type FinancialCharge,
  type FinancialCollection,
  type FinancialExchangeLink,
  type FinancialLine,
  type FinancialRefund,
  type OrderFinancials,
} from '@/features/financials/domain/order-financials';

/**
 * Payment batch domain.
 *
 * A payment batch is an immutable-selection group of orders submitted for
 * accounting. Every order in it carries a snapshot of the financial records the
 * batch was built from, so the accounting numbers can always be explained even
 * after the live records change.
 *
 * This module is pure: eligibility, snapshot building, courier metrics and
 * batch totals. All I/O lives in the application layer.
 */

/**
 * Statuses an order may be in and still enter a payment batch. Every line must
 * be in one of these: money has either been collected, refunded, or is settled
 * enough that no further money movement is expected.
 */
export const PAYMENT_BATCH_LINE_STATUSES = [
  'DELIVERED',
  'EXCHANGED',
  'EXCHANGE_PROCESSING',
  'RETURN_PROCESSING',
  'RETURNED',
  'CANCELLED',
] as const;

const ELIGIBLE_LINE_STATUSES = new Set<string>(PAYMENT_BATCH_LINE_STATUSES);

export type PaymentBatchEligibilityInput = {
  code: string;
  storeId: string;
  targetStoreId: string;
  channel?: string;
  lines: FinancialLine[];
  financials: OrderFinancials;
  alreadyBatched: boolean;
};

export type EligibilityResult = { eligible: boolean; reasons: string[] };

/**
 * Server-side eligibility. The UI preselects with the same rules, but this is
 * the authority: it runs again inside the creating transaction.
 */
export function evaluatePaymentBatchEligibility(order: PaymentBatchEligibilityInput): EligibilityResult {
  const reasons: string[] = [];
  if (order.storeId !== order.targetStoreId) {
    reasons.push(`Order ${order.code} belongs to another store.`);
  }
  if (order.lines.length === 0) {
    reasons.push(`Order ${order.code} has no lines.`);
  }
  const offStatus = order.lines.filter((line) => !ELIGIBLE_LINE_STATUSES.has(line.status));
  if (offStatus.length > 0) {
    const statuses = [...new Set(offStatus.map((line) => line.status))].join(', ');
    reasons.push(`Order ${order.code} still has ${statuses} lines; every line must be delivered, returned, cancelled or in return/exchange processing.`);
  }
  const missingCost = order.lines.filter((line) => isCostBearingLineStatus(line.status) && (line.productCostSnapshot === null || line.productCostSnapshot === undefined));
  if (missingCost.length > 0) {
    reasons.push(`Order ${order.code} is missing a product cost snapshot on ${missingCost.length} line(s).`);
  }
  if (!order.financials.resolved) {
    reasons.push(`Order ${order.code} has an unresolved profit/loss: ${order.financials.unresolvedReasons.join(' ')}`);
  }
  if (order.alreadyBatched) {
    reasons.push(`Order ${order.code} is already in a payment batch.`);
  }
  return { eligible: reasons.length === 0, reasons };
}

/** The five courier metrics shown on a payment batch order row. */
export type CourierMetrics = {
  /** What the courier was asked to collect at the door. */
  courierCod: Decimal | null;
  courierCollected: Decimal;
  courierDeliveryCharge: Decimal;
  courierCodCharge: Decimal;
  /** Collected − delivery charge − COD charge. */
  receivedFromCourier: Decimal;
};

export function courierMetrics(financials: OrderFinancials, codDue: DecimalValue | null | undefined): CourierMetrics {
  const delivery = financials.courierDeliveryCharge;
  const cod = financials.courierCodCharge;
  return {
    courierCod: codDue === null || codDue === undefined ? null : money(dec(codDue)),
    courierCollected: financials.courierCollected,
    courierDeliveryCharge: delivery,
    courierCodCharge: cod,
    receivedFromCourier: money(financials.courierCollected.minus(delivery).minus(cod)),
  };
}

export type PaymentBatchOrderFinancialInput = {
  id: string;
  code: string;
  channel: string;
  collectable: DecimalValue | null;
  collections: FinancialCollection[];
  charges: FinancialCharge[];
  refunds: FinancialRefund[];
  lines: FinancialLine[];
  exchangeLinks: FinancialExchangeLink[];
  consignmentCod?: DecimalValue | null;
};

export type PaymentBatchSnapshot = {
  totalCollected: Decimal;
  totalCharges: Decimal;
  netReceived: Decimal;
  totalRefunds: Decimal;
  productCost: Decimal;
  originalExchangedCost: Decimal;
  profitLoss: Decimal;
  resolved: boolean;
  breakdown: PaymentBatchBreakdown;
};

/** The immutable JSON evidence stored on `PaymentBatchOrder.breakdown`. */
export type PaymentBatchBreakdown = {
  version: 1;
  order: { id: string; code: string; channel: string; collectable: string | null };
  collections: Array<{ id: string; amount: string; source: string; paymentMethod: string; sourceKey: string | null; collectedAt: string }>;
  charges: Array<{ id: string; amount: string; chargeType: string; source: string; sourceKey: string | null; chargedAt: string }>;
  refunds: Array<{ id: string | null; code: string | null; amount: string; method: string | null }>;
  lines: Array<{ id: string; status: string; quantity: number; unitCost: string | null; cost: string }>;
  exchange: Array<{ id: string; quantity: number; status: string; unitCost: string | null; cost: string | null }>;
  courier: {
    codDue: string | null;
    collected: string;
    deliveryCharge: string;
    codCharge: string;
    otherCharge: string;
    returnCharge: string;
    received: string;
  };
  totals: {
    totalCollected: string;
    totalCharges: string;
    netReceived: string;
    totalRefunds: string;
    productCost: string;
    originalExchangedCost: string;
    profitLoss: string;
  };
  unresolvedReasons: string[];
};

export function buildPaymentBatchSnapshot(input: PaymentBatchOrderFinancialInput): PaymentBatchSnapshot {
  const financials = computeOrderFinancials(input);
  const courier = courierMetrics(financials, input.consignmentCod);
  const lines = input.lines.map((line) => {
    const bearing = isCostBearingLineStatus(line.status) && line.quantity > 0;
    const missing = bearing && (line.productCostSnapshot === null || line.productCostSnapshot === undefined);
    return {
      id: line.id,
      status: line.status,
      quantity: line.quantity,
      unitCost: line.productCostSnapshot === null || line.productCostSnapshot === undefined ? null : dec(line.productCostSnapshot).toFixed(2),
      cost: missing || !bearing ? '0.00' : money(dec(line.productCostSnapshot).times(line.quantity)).toFixed(2),
    };
  });
  const exchange = (input.exchangeLinks ?? []).map((link) => ({
    id: link.id,
    quantity: link.quantity,
    status: link.status,
    unitCost: link.originalUnitCostSnapshot === null || link.originalUnitCostSnapshot === undefined ? null : dec(link.originalUnitCostSnapshot).toFixed(2),
    cost: link.originalCostSnapshot === null || link.originalCostSnapshot === undefined
      ? null
      : money(dec(link.originalCostSnapshot)).toFixed(2),
  }));

  const breakdown: PaymentBatchBreakdown = {
    version: 1,
    order: { id: input.id, code: input.code, channel: input.channel, collectable: input.collectable === null ? null : dec(input.collectable).toFixed(2) },
    collections: input.collections.map((collection) => ({
      id: collection.id,
      amount: dec(collection.amount).toFixed(2),
      source: collection.source,
      paymentMethod: collection.paymentMethod,
      sourceKey: collection.sourceKey ?? null,
      collectedAt: collection.collectedAt.toISOString(),
    })),
    charges: input.charges.map((charge) => ({
      id: charge.id,
      amount: dec(charge.amount).toFixed(2),
      chargeType: charge.chargeType,
      source: charge.source,
      sourceKey: charge.sourceKey ?? null,
      chargedAt: charge.chargedAt.toISOString(),
    })),
    refunds: input.refunds.map((refund) => ({
      id: refund.id ?? null,
      code: refund.code ?? null,
      amount: dec(refund.amount).toFixed(2),
      method: refund.method ?? null,
    })),
    lines,
    exchange,
    courier: {
      codDue: courier.courierCod === null ? null : courier.courierCod.toFixed(2),
      collected: courier.courierCollected.toFixed(2),
      deliveryCharge: courier.courierDeliveryCharge.toFixed(2),
      codCharge: courier.courierCodCharge.toFixed(2),
      otherCharge: financials.courierOtherCharges.toFixed(2),
      returnCharge: financials.courierReturnCharges.toFixed(2),
      received: courier.receivedFromCourier.toFixed(2),
    },
    totals: {
      totalCollected: financials.totalCollected.toFixed(2),
      totalCharges: financials.totalCharges.toFixed(2),
      netReceived: financials.netReceived.toFixed(2),
      totalRefunds: financials.totalRefunds.toFixed(2),
      productCost: financials.productCost.toFixed(2),
      originalExchangedCost: financials.originalExchangedCost.toFixed(2),
      profitLoss: financials.profitLoss.toFixed(2),
    },
    unresolvedReasons: financials.unresolvedReasons,
  };

  return {
    totalCollected: financials.totalCollected,
    totalCharges: financials.totalCharges,
    netReceived: financials.netReceived,
    totalRefunds: financials.totalRefunds,
    productCost: financials.productCost,
    originalExchangedCost: financials.originalExchangedCost,
    profitLoss: financials.profitLoss,
    resolved: financials.resolved,
    breakdown,
  };
}

export type PaymentBatchTotals = {
  totalCollected: Decimal;
  totalCharges: Decimal;
  totalRefunds: Decimal;
  totalProductCost: Decimal;
  totalOriginalExchangedCost: Decimal;
  profitLossAmount: Decimal;
  isResolved: boolean;
};

export function summarizePaymentBatchOrders(
  rows: Array<{
    totalCollected: DecimalValue;
    totalCharges: DecimalValue;
    totalRefunds: DecimalValue;
    productCost: DecimalValue;
    originalExchangedCost: DecimalValue;
    profitLoss: DecimalValue;
    resolved: boolean;
  }>,
): PaymentBatchTotals {
  return {
    totalCollected: money(sum(rows.map((row) => row.totalCollected))),
    totalCharges: money(sum(rows.map((row) => row.totalCharges))),
    totalRefunds: money(sum(rows.map((row) => row.totalRefunds))),
    totalProductCost: money(sum(rows.map((row) => row.productCost))),
    totalOriginalExchangedCost: money(sum(rows.map((row) => row.originalExchangedCost))),
    profitLossAmount: money(sum(rows.map((row) => row.profitLoss))),
    // An empty batch is not "resolved": it is not submittable at all.
    isResolved: rows.length > 0 && rows.every((row) => row.resolved),
  };
}

/** A payment batch can only be closed into accounting when every snapshot is current. */
export function paymentBatchAccountingBlockers(batch: {
  isResolved: boolean;
  staleOrderCount: number;
  orderCount: number;
}): string[] {
  const blockers: string[] = [];
  if (batch.orderCount === 0) blockers.push('The payment batch has no orders.');
  if (!batch.isResolved) blockers.push('One or more orders have an unresolved profit/loss.');
  if (batch.staleOrderCount > 0) blockers.push(`${batch.staleOrderCount} order snapshot(s) are stale; re-sync the payment batch first.`);
  return blockers;
}
