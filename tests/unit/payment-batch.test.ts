import { Prisma } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import {
  PAYMENT_BATCH_LINE_STATUSES,
  buildPaymentBatchSnapshot,
  courierMetrics,
  evaluatePaymentBatchEligibility,
  paymentBatchAccountingBlockers,
  summarizePaymentBatchOrders,
} from '@/features/payment-batches/domain/payment-batch';
import {
  computeOrderFinancials,
  type FinancialCharge,
  type FinancialCollection,
  type FinancialLine,
} from '@/features/financials/domain/order-financials';

const D = (value: string | number) => new Prisma.Decimal(value);
const at = new Date('2026-12-01T00:00:00.000Z');

const collection = (amount: string, source: FinancialCollection['source']): FinancialCollection => ({
  id: `col-${source}-${amount}`,
  amount: D(amount),
  source,
  paymentMethod: 'CASH',
  collectedAt: at,
});

const charge = (amount: string, chargeType: FinancialCharge['chargeType']): FinancialCharge => ({
  id: `chg-${chargeType}-${amount}`,
  amount: D(amount),
  chargeType,
  source: 'COURIER',
  chargedAt: at,
});

const line = (status: string, quantity: number, cost: string | null = '100.00'): FinancialLine => ({
  id: `line-${status}-${quantity}-${cost ?? 'null'}`,
  status,
  quantity,
  productCostSnapshot: cost === null ? null : D(cost),
});

const delivered = {
  id: 'order-1',
  code: 'ORD-0001',
  channel: 'FACEBOOK',
  collectable: D(1060),
  collections: [collection('1060', 'COURIER')],
  charges: [charge('60', 'COURIER_DELIVERY'), charge('15', 'COURIER_COD')],
  refunds: [],
  lines: [line('DELIVERED', 1, '400.00')],
  exchangeLinks: [],
};

const eligibility = (overrides: Partial<Parameters<typeof evaluatePaymentBatchEligibility>[0]> = {}) => {
  const order = { ...delivered, ...overrides };
  return evaluatePaymentBatchEligibility({
    code: order.code,
    storeId: order.storeId ?? 'store-1',
    targetStoreId: 'store-1',
    channel: order.channel,
    lines: order.lines,
    financials: computeOrderFinancials(order),
    alreadyBatched: order.alreadyBatched ?? false,
    ...overrides,
  });
};

describe('payment batch eligibility', () => {
  it('accepts a settled delivered order and covers every terminal status', () => {
    expect(eligibility().eligible).toBe(true);
    expect(PAYMENT_BATCH_LINE_STATUSES).toEqual([
      'DELIVERED',
      'EXCHANGED',
      'EXCHANGE_PROCESSING',
      'RETURN_PROCESSING',
      'RETURNED',
      'CANCELLED',
    ]);
  });

  it('rejects another store, an order with no lines, and a non-terminal line', () => {
    const otherStore = evaluatePaymentBatchEligibility({
      code: 'ORD-0002',
      storeId: 'store-2',
      targetStoreId: 'store-1',
      lines: [line('DELIVERED', 1)],
      financials: computeOrderFinancials({ ...delivered, lines: [line('DELIVERED', 1)] }),
      alreadyBatched: false,
    });
    expect(otherStore.eligible).toBe(false);
    expect(otherStore.reasons[0]).toContain('belongs to another store');

    const empty = evaluatePaymentBatchEligibility({
      code: 'ORD-0003',
      storeId: 'store-1',
      targetStoreId: 'store-1',
      lines: [],
      financials: computeOrderFinancials({ ...delivered, lines: [] }),
      alreadyBatched: false,
    });
    expect(empty.reasons.some((reason) => reason.includes('has no lines'))).toBe(true);

    const pending = eligibility({ lines: [line('PENDING', 1)] });
    expect(pending.eligible).toBe(false);
    expect(pending.reasons.join(' ')).toContain('PENDING');
  });

  it('refuses a delivered line with no cost snapshot and an order already batched', () => {
    const missingCost = eligibility({ lines: [line('DELIVERED', 1, null)] });
    expect(missingCost.eligible).toBe(false);
    expect(missingCost.reasons.join(' ')).toContain('missing a product cost snapshot');

    const batched = eligibility({ alreadyBatched: true });
    expect(batched.eligible).toBe(false);
    expect(batched.reasons.join(' ')).toContain('already in a payment batch');
  });

  it('refuses an order whose profit/loss cannot be resolved', () => {
    // A delivered line with a missing cost snapshot is unresolved as well as
    // uncosted, so the reason list explains both.
    const result = evaluatePaymentBatchEligibility({
      code: 'ORD-0004',
      storeId: 'store-1',
      targetStoreId: 'store-1',
      lines: [line('DELIVERED', 1, null)],
      financials: computeOrderFinancials({ ...delivered, lines: [line('DELIVERED', 1, null)] }),
      alreadyBatched: false,
    });
    expect(result.eligible).toBe(false);
    expect(result.reasons.join(' ')).toContain('unresolved profit/loss');
  });
});

describe('payment batch snapshot', () => {
  it('stores the evidence needed to explain every total', () => {
    const snapshot = buildPaymentBatchSnapshot(delivered);

    expect(snapshot.totalCollected.toFixed(2)).toBe('1060.00');
    expect(snapshot.totalCharges.toFixed(2)).toBe('75.00');
    expect(snapshot.netReceived.toFixed(2)).toBe('985.00');
    expect(snapshot.productCost.toFixed(2)).toBe('400.00');
    expect(snapshot.profitLoss.toFixed(2)).toBe('585.00');
    expect(snapshot.resolved).toBe(true);

    const breakdown = snapshot.breakdown;
    expect(breakdown.version).toBe(1);
    expect(breakdown.order).toEqual({ id: 'order-1', code: 'ORD-0001', channel: 'FACEBOOK', collectable: '1060.00' });
    expect(breakdown.collections.map((entry) => entry.amount)).toEqual(['1060.00']);
    expect(breakdown.charges.map((entry) => entry.chargeType)).toEqual(['COURIER_DELIVERY', 'COURIER_COD']);
    expect(breakdown.lines[0]).toMatchObject({ status: 'DELIVERED', quantity: 1, unitCost: '400.00', cost: '400.00' });
    expect(breakdown.courier.collected).toBe('1060.00');
    expect(breakdown.courier.received).toBe('985.00');
    expect(breakdown.totals.profitLoss).toBe('585.00');
    expect(breakdown.unresolvedReasons).toEqual([]);
  });

  it('never invents a cost for a line that has no snapshot', () => {
    const snapshot = buildPaymentBatchSnapshot({ ...delivered, lines: [line('DELIVERED', 2, null)] });
    expect(snapshot.resolved).toBe(false);
    expect(snapshot.productCost.toFixed(2)).toBe('0.00');
    expect(snapshot.breakdown.lines[0]).toMatchObject({ unitCost: null, cost: '0.00' });
    expect(snapshot.breakdown.unresolvedReasons.length).toBeGreaterThan(0);
  });

  it('keeps exchange links as their own cost evidence', () => {
    const snapshot = buildPaymentBatchSnapshot({
      ...delivered,
      exchangeLinks: [{ id: 'link-1', quantity: 1, status: 'ACCEPTED', originalUnitCostSnapshot: D('400'), originalCostSnapshot: D('400') }],
    });
    expect(snapshot.originalExchangedCost.toFixed(2)).toBe('400.00');
    expect(snapshot.breakdown.exchange[0]).toMatchObject({ id: 'link-1', cost: '400.00' });
  });

  it('reports the five courier metrics from the financial records', () => {
    const financials = computeOrderFinancials(delivered);
    const metrics = courierMetrics(financials, D('1060'));
    expect(metrics.courierCod?.toFixed(2)).toBe('1060.00');
    expect(metrics.courierCollected.toFixed(2)).toBe('1060.00');
    expect(metrics.courierDeliveryCharge.toFixed(2)).toBe('60.00');
    expect(metrics.courierCodCharge.toFixed(2)).toBe('15.00');
    expect(metrics.receivedFromCourier.toFixed(2)).toBe('985.00');
    expect(courierMetrics(financials, null).courierCod).toBeNull();
  });
});

describe('payment batch totals and blockers', () => {
  it('sums the snapshots and only reports resolved when every order is resolved', () => {
    const totals = summarizePaymentBatchOrders([
      { totalCollected: '1060', totalCharges: '75', totalRefunds: '0', productCost: '400', originalExchangedCost: '0', profitLoss: '585', resolved: true },
      { totalCollected: '500', totalCharges: '0', totalRefunds: '100', productCost: '200', originalExchangedCost: '0', profitLoss: '200', resolved: true },
    ]);
    expect(totals.totalCollected.toFixed(2)).toBe('1560.00');
    expect(totals.totalCharges.toFixed(2)).toBe('75.00');
    expect(totals.totalProductCost.toFixed(2)).toBe('600.00');
    expect(totals.totalRefunds.toFixed(2)).toBe('100.00');
    expect(totals.profitLossAmount.toFixed(2)).toBe('785.00');
    expect(totals.isResolved).toBe(true);

    const mixed = summarizePaymentBatchOrders([
      { totalCollected: '0', totalCharges: '0', totalRefunds: '0', productCost: '0', originalExchangedCost: '0', profitLoss: '0', resolved: true },
      { totalCollected: '0', totalCharges: '0', totalRefunds: '0', productCost: '0', originalExchangedCost: '0', profitLoss: '0', resolved: false },
    ]);
    expect(mixed.isResolved).toBe(false);
    // An empty batch is not "resolved": there is nothing to account.
    expect(summarizePaymentBatchOrders([]).isResolved).toBe(false);
  });

  it('explains every reason an accounting batch cannot close', () => {
    expect(paymentBatchAccountingBlockers({ isResolved: true, staleOrderCount: 0, orderCount: 2 })).toEqual([]);
    expect(paymentBatchAccountingBlockers({ isResolved: true, staleOrderCount: 0, orderCount: 0 })).toEqual([
      'The payment batch has no orders.',
    ]);
    expect(paymentBatchAccountingBlockers({ isResolved: false, staleOrderCount: 2, orderCount: 3 })).toEqual([
      'One or more orders have an unresolved profit/loss.',
      '2 order snapshot(s) are stale; re-sync the payment batch first.',
    ]);
  });
});
