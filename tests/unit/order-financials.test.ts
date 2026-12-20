import { Prisma } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import {
  computeCollectableAmount,
  computeOrderFinancials,
  deriveSettlementStatus,
  inStoreDeliveryChargeViolation,
  outstandingAfterCollections,
  type FinancialCharge,
  type FinancialCollection,
  type FinancialLine,
  type FinancialRefund,
} from '@/features/financials/domain/order-financials';

const D = (value: string | number) => new Prisma.Decimal(value);
const at = new Date('2026-12-01T00:00:00.000Z');

const collection = (amount: string, source: FinancialCollection['source'] = 'MANUAL'): FinancialCollection => ({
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
  source: chargeType === 'MANUAL' ? 'MANUAL' : 'COURIER',
  chargedAt: at,
});

const refund = (amount: string): FinancialRefund => ({ id: `ref-${amount}`, amount: D(amount) });
const line = (status: string, quantity: number, cost: string | null = '100'): FinancialLine => ({
  id: `line-${status}-${quantity}-${cost ?? 'null'}`,
  status,
  quantity,
  productCostSnapshot: cost === null ? null : D(cost),
});

describe('order financials', () => {
  it('derives net received, product cost, refunds and profit/loss from records', () => {
    const financials = computeOrderFinancials({
      collectable: D(1200),
      collections: [collection('200', 'ONLINE'), collection('900', 'COURIER')],
      charges: [charge('50', 'COURIER_DELIVERY'), charge('20', 'COURIER_COD')],
      refunds: [refund('100')],
      lines: [line('DELIVERED', 2), line('RETURNED', 1)],
    });

    expect(financials.totalCollected.toFixed(2)).toBe('1100.00');
    expect(financials.totalCharges.toFixed(2)).toBe('70.00');
    expect(financials.netReceived.toFixed(2)).toBe('1030.00');
    // Only delivered/exchanged/exchange-processing quantities carry cost.
    expect(financials.productCost.toFixed(2)).toBe('200.00');
    expect(financials.totalRefunds.toFixed(2)).toBe('100.00');
    expect(financials.profitLoss.toFixed(2)).toBe('730.00');
    expect(financials.resolved).toBe(true);
    expect(financials.outstanding.toFixed(2)).toBe('100.00');
  });

  it('adds the captured original exchanged cost and never the replacement cost', () => {
    const financials = computeOrderFinancials({
      isExchange: true,
      originalOrderId: 'original-order',
      collectable: D(500),
      collections: [collection('500', 'COURIER')],
      charges: [],
      refunds: [],
      lines: [line('EXCHANGED', 1, '60')],
      // The original item cost 120; the replacement line costs 60.
      exchangeLinks: [{ id: 'link-1', quantity: 1, status: 'EXCHANGED', originalUnitCostSnapshot: D(120), originalCostSnapshot: D(120) }],
    });

    expect(financials.productCost.toFixed(2)).toBe('60.00');
    expect(financials.originalExchangedCost.toFixed(2)).toBe('120.00');
    expect(financials.profitLoss.toFixed(2)).toBe('560.00');
    expect(financials.resolved).toBe(true);
  });

  it('treats a missing cost snapshot as unresolved instead of zero', () => {
    const financials = computeOrderFinancials({
      collections: [collection('400')],
      charges: [],
      refunds: [],
      lines: [line('DELIVERED', 1, null)],
    });

    expect(financials.resolved).toBe(false);
    expect(financials.unresolvedReasons.join(' ')).toContain('product cost snapshot');
    expect(financials.profitLoss.toFixed(2)).toBe('400.00');
  });

  it('treats a missing exchange cost snapshot as unresolved', () => {
    const financials = computeOrderFinancials({
      collections: [collection('400')],
      charges: [],
      refunds: [],
      lines: [line('EXCHANGED', 1)],
      exchangeLinks: [{ id: 'link-2', quantity: 1, status: 'EXCHANGED', originalUnitCostSnapshot: null }],
    });

    expect(financials.resolved).toBe(false);
    expect(financials.unresolvedReasons.join(' ')).toContain('Exchange link link-2');
    expect(financials.originalExchangedCost.toFixed(2)).toBe('0.00');
  });

  it('reports non-final line statuses and empty orders as unresolved', () => {
    expect(computeOrderFinancials({ collections: [], charges: [], refunds: [], lines: [] }).resolved).toBe(false);
    const pending = computeOrderFinancials({ collections: [], charges: [], refunds: [], lines: [line('PENDING', 1)] });
    expect(pending.resolved).toBe(false);
    expect(pending.unresolvedReasons.join(' ')).toContain('PENDING');
  });

  it('separates courier charges so a received-from-courier figure is never double counted', () => {
    const financials = computeOrderFinancials({
      collections: [collection('1000', 'COURIER')],
      charges: [charge('80', 'COURIER_DELIVERY'), charge('20', 'COURIER_COD'), charge('15', 'COURIER_OTHER'), charge('25', 'COURIER_RETURN')],
      refunds: [],
      lines: [line('DELIVERED', 1, '700')],
    });

    expect(financials.courierDeliveryCharge.toFixed(2)).toBe('80.00');
    expect(financials.courierCodCharge.toFixed(2)).toBe('20.00');
    expect(financials.courierOtherCharges.toFixed(2)).toBe('15.00');
    expect(financials.courierReturnCharges.toFixed(2)).toBe('25.00');
    expect(financials.netReceived.toFixed(2)).toBe('860.00');
    expect(financials.profitLoss.toFixed(2)).toBe('160.00');
  });
});

describe('collectable rules', () => {
  it('computes gross − line discounts − order discount + delivery', () => {
    expect(
      computeCollectableAmount({ grossAmount: D(1500), lineDiscountTotal: D(100), orderDiscountAmount: D(50), deliveryCharge: D(80) }).toFixed(2),
    ).toBe('1430.00');
  });

  it('rejects a delivery charge on in-store orders', () => {
    expect(inStoreDeliveryChargeViolation('IN_STORE', D(1))).toBe(true);
    expect(inStoreDeliveryChargeViolation('IN_STORE', D(0))).toBe(false);
    expect(inStoreDeliveryChargeViolation('WEBSITE', D(80))).toBe(false);
  });

  it('never reports a negative amount still to collect', () => {
    expect(outstandingAfterCollections(D(500), D(600)).toFixed(2)).toBe('0.00');
    expect(outstandingAfterCollections(D(500), D(200)).toFixed(2)).toBe('300.00');
    expect(outstandingAfterCollections(null, D(200)).toFixed(2)).toBe('0.00');
  });
});

describe('settlement derivation', () => {
  it('is driven by collections, not by an amount paid column', () => {
    expect(deriveSettlementStatus({ collectable: D(500), totalCollected: D(500), hasActiveCourierPayment: false })).toBe('SETTLED');
    expect(deriveSettlementStatus({ collectable: D(500), totalCollected: D(200), hasActiveCourierPayment: false })).toBe('IN_PAYMENT');
    expect(deriveSettlementStatus({ collectable: D(500), totalCollected: D(0), hasActiveCourierPayment: true })).toBe('SETTLED');
    expect(deriveSettlementStatus({ collectable: D(500), totalCollected: D(0), hasActiveCourierPayment: false })).toBe('UNSETTLED');
  });
});
