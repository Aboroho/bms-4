import { describe, expect, it } from 'vitest';
import { assertCollectedWithinCollectable, lineShare, priceOrder, priceOrderLine } from '@/features/orders/pricing';

describe('order pricing', () => {
  it('prices lines with quantity and line discounts', () => {
    const priced = priceOrderLine({ quantity: 2, unitPrice: '1250.00', discountType: 'FIXED', discountValue: '100.00' });
    expect(priced.lineTotal.toString()).toBe('2400');
    expect(priced.lineDiscount.toString()).toBe('100');
  });

  it('supports percent line discounts rounded half-up', () => {
    const priced = priceOrderLine({ quantity: 3, unitPrice: '333.33', discountType: 'PERCENT', discountValue: '10' });
    expect(priced.lineTotal.toString()).toBe('899.99');
    expect(priced.lineDiscount.toString()).toBe('100');
  });

  it('applies the order discount after line discounts and adds delivery', () => {
    const totals = priceOrder({
      lines: [
        { quantity: 1, unitPrice: '1000.00' },
        { quantity: 2, unitPrice: '500.00', discountType: 'FIXED', discountValue: '50.00' },
      ],
      orderDiscountType: 'PERCENT',
      orderDiscountValue: '10',
      deliveryCharge: '120.00',
    });
    expect(totals.grossAmount.toString()).toBe('2000');
    expect(totals.lineDiscountTotal.toString()).toBe('50');
    expect(totals.orderDiscountAmount.toString()).toBe('195');
    expect(totals.deliveryCharge.toString()).toBe('120');
    expect(totals.customerCollectable.toString()).toBe('1875');
  });

  it('caps order-level fixed discounts at the payable amount', () => {
    const totals = priceOrder({
      lines: [{ quantity: 1, unitPrice: '100.00' }],
      orderDiscountType: 'FIXED',
      orderDiscountValue: '500.00',
      deliveryCharge: '0',
    });
    expect(totals.orderDiscountAmount.toString()).toBe('100');
    expect(totals.customerCollectable.toString()).toBe('0');
  });

  it('never lets a collection exceed the collectable amount', () => {
    expect(() => assertCollectedWithinCollectable('1200', '1200')).not.toThrow();
    expect(() => assertCollectedWithinCollectable('1200.01', '1200')).toThrow(/cannot exceed/i);
  });

  it('computes line shares for proportional refunds', () => {
    expect(lineShare('300', '1000', '3000').toString()).toBe('100');
    expect(lineShare('300', '0', '0').toString()).toBe('0');
  });

  it('handles an empty order safely', () => {
    const totals = priceOrder({ lines: [], deliveryCharge: '60' });
    expect(totals.customerCollectable.toString()).toBe('60');
  });
});
