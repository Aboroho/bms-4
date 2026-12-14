import { describe, expect, it } from 'vitest';
import {
  ADJUSTMENT_PRESETS,
  ALL_BUCKETS,
  BUSINESS_WIDE_BUCKETS,
  isAdjustmentPairAllowed,
  isBusinessWide,
  isStoreBucket,
  STORE_BUCKETS,
} from '@/features/inventory/buckets';
import { priceOrder } from '@/features/orders/pricing';
import { discountAmount, money } from '@/lib/money';

describe('inventory buckets', () => {
  it('has nine scopes over ten buckets: three business-wide, seven per store', () => {
    expect(ALL_BUCKETS).toHaveLength(10);
    expect(BUSINESS_WIDE_BUCKETS).toEqual(['NULL', 'IN_AIR', 'LOST_IN_AIR']);
    expect(STORE_BUCKETS).toEqual(['ON_HAND', 'BOOKED', 'INCOMING_TRANSIT', 'OUTGOING_TRANSIT', 'DAMAGED', 'COMPLETE', 'LOST']);
  });

  it('classifies each bucket exactly once', () => {
    for (const bucket of ALL_BUCKETS) {
      expect(isBusinessWide(bucket) !== isStoreBucket(bucket)).toBe(true);
    }
  });

  it('uses NULL as the outside world for stock increases and decreases', () => {
    expect(isAdjustmentPairAllowed('NULL', 'ON_HAND')).toBe(true);
    expect(isAdjustmentPairAllowed('ON_HAND', 'NULL')).toBe(true);
    expect(isAdjustmentPairAllowed('ON_HAND', 'DAMAGED')).toBe(true);
    expect(isAdjustmentPairAllowed('DAMAGED', 'ON_HAND')).toBe(true);
  });

  it('rejects no-op, vendor-bucket and lifecycle-bucket adjustments', () => {
    expect(isAdjustmentPairAllowed('ON_HAND', 'ON_HAND')).toBe(false);
    expect(isAdjustmentPairAllowed('IN_AIR', 'ON_HAND')).toBe(false);
    expect(isAdjustmentPairAllowed('NULL', 'IN_AIR')).toBe(false);
    expect(isAdjustmentPairAllowed('ON_HAND', 'BOOKED')).toBe(false);
    expect(isAdjustmentPairAllowed('COMPLETE', 'ON_HAND')).toBe(false);
    expect(isAdjustmentPairAllowed('DAMAGED', 'LOST')).toBe(false);
  });

  it('offers the four policy presets', () => {
    expect(ADJUSTMENT_PRESETS.map((preset) => preset.key)).toEqual(['INCREASE', 'DECREASE', 'DAMAGE', 'RECOVER']);
  });
});

describe('order pricing', () => {
  it('applies line discounts, order discount and delivery charge', () => {
    const pricing = priceOrder({
      lines: [
        { quantity: 2, unitPrice: '1000', discountType: 'FIXED', discountValue: '100' },
        { quantity: 1, unitPrice: '500', discountType: 'PERCENT', discountValue: '10' },
      ],
      deliveryCharge: '80',
      orderDiscountType: 'FIXED',
      orderDiscountValue: '50',
    });
    expect(pricing.grossAmount.toFixed(2)).toBe('2500.00');
    expect(pricing.lineDiscountTotal.toFixed(2)).toBe('150.00');
    expect(pricing.orderDiscountAmount.toFixed(2)).toBe('50.00');
    expect(pricing.customerCollectable.toFixed(2)).toBe('2380.00');
  });

  it('clamps discounts to the line amount', () => {
    expect(discountAmount(100, { type: 'FIXED', value: 500 }).toFixed(2)).toBe('100.00');
    expect(discountAmount(100, { type: 'PERCENT', value: 250 }).toFixed(2)).toBe('100.00');
  });

  it('rounds half-up at two decimals per line', () => {
    // The unit price is normalised to 2 decimals first (a price is never sent
    // as a fraction of a poisha), then multiplied and rounded half-up.
    const pricing = priceOrder({ lines: [{ quantity: 3, unitPrice: '333.333' }] });
    expect(pricing.lines[0].unitPrice.toFixed(2)).toBe('333.33');
    expect(pricing.grossAmount.toFixed(2)).toBe('999.99');
    // Half-up is exact, not banker's rounding and never float noise.
    expect(money('999.995').toFixed(2)).toBe('1000.00');
    expect(money('0.005').toFixed(2)).toBe('0.01');
  });
});
