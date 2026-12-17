import { Prisma } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import { computeOrderProfitSnapshot } from '@/features/orders/profit';

const money = (value: string | number) => new Prisma.Decimal(value);

describe('stored order profit snapshot', () => {
  it('resolves a lost line and carries its cost as a loss', () => {
    const snapshot = computeOrderProfitSnapshot({
      channel: 'FACEBOOK',
      collectedAmount: money(0),
      amountPaid: null,
      deliveryCharge: money(60),
      courierDeductionDelivery: null,
      courierDeductionCod: null,
      courierDeductionOther: null,
      courierDeductionReturn: money(20),
      refundedAmount: money(0),
      lines: [{ quantity: 1, status: 'LOST', productCostSnapshot: money(600) }],
    });

    // Lost is terminal: it earns nothing, keeps the product cost, and does not
    // recognize the customer delivery charge because no goods were delivered.
    expect(snapshot.resolved).toBe(true);
    expect(snapshot.resolvedLineItemCost.toFixed(2)).toBe('600.00');
    expect(snapshot.customerDeliveryCharge.toFixed(2)).toBe('0.00');
    expect(snapshot.profitLossAmount?.toFixed(2)).toBe('-620.00');
  });
});
