import { Prisma } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import { computeOrderProfitSnapshot } from '@/features/orders/profit';

const money = (value: string | number) => new Prisma.Decimal(value);
const line = (status: string, quantity: number, cost = 100) => ({ status, quantity, productCostSnapshot: money(cost) });

describe('shared order profit snapshot', () => {
  it('counts pre-collected money once and costs only qualifying delivered/exchange quantities', () => {
    const snapshot = computeOrderProfitSnapshot({
      channel: 'FACEBOOK',
      collectedAmount: money(1000),
      amountPaid: money(200),
      courierDeductionDelivery: money(50),
      courierDeductionCod: money(20),
      refundedAmount: money(100),
      exchangeItemCost: money(300),
      lines: [
        line('DELIVERED', 2),
        line('EXCHANGED', 1),
        line('EXCHANGE_PROCESSING', 2),
        line('RETURNED', 1),
        line('CANCELLED', 1),
        line('DAMAGED', 1),
        line('LOST', 1),
        line('PENDING', 1),
      ],
    });

    // CollectedAmount already includes the advance: it is not added to AmountPaid.
    // Delivered + exchanged + exchange-processing units cost 500; all excluded
    // outcomes carry no qualifying cost in this shared calculation.
    expect(snapshot.totalCollected.toFixed(2)).toBe('1000.00');
    expect(snapshot.paidSoFar.toFixed(2)).toBe('200.00');
    expect(snapshot.courierCollected.toFixed(2)).toBe('800.00');
    expect(snapshot.resolvedLineItemCost.toFixed(2)).toBe('500.00');
    expect(snapshot.refundedAmount.toFixed(2)).toBe('100.00');
    expect(snapshot.profitLossAmount.toFixed(2)).toBe('630.00');
    expect(snapshot.resolved).toBe(false);
  });

  it('uses captured exchange-item cost and refund in the shared formula', () => {
    const snapshot = computeOrderProfitSnapshot({
      channel: 'WEBSITE',
      collectedAmount: null,
      amountPaid: money(250),
      courierDeductionDelivery: money(40),
      courierDeductionCod: money(10),
      refundedAmount: money(25),
      exchangeItemCost: money(120),
      lines: [line('EXCHANGE_PROCESSING', 1, 60)],
    });

    expect(snapshot.totalCollected.toFixed(2)).toBe('250.00');
    expect(snapshot.profitLossAmount.toFixed(2)).toBe('235.00');
  });

  it('ignores courier-only charges for in-store orders and falls back to amountPaid once', () => {
    const snapshot = computeOrderProfitSnapshot({
      channel: 'IN_STORE',
      collectedAmount: null,
      amountPaid: money(300),
      courierDeductionDelivery: money(80),
      courierDeductionCod: money(20),
      refundedAmount: money(30),
      exchangeItemCost: money(0),
      lines: [line('DELIVERED', 2, 50), line('RETURNED', 1, 50)],
    });

    expect(snapshot.totalCollected.toFixed(2)).toBe('300.00');
    expect(snapshot.courierDeliveryCharge.toFixed(2)).toBe('0.00');
    expect(snapshot.codCharge.toFixed(2)).toBe('0.00');
    expect(snapshot.resolvedLineItemCost.toFixed(2)).toBe('100.00');
    expect(snapshot.profitLossAmount.toFixed(2)).toBe('170.00');
  });
});
