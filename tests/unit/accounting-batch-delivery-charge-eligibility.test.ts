import { describe, expect, it } from 'vitest';
import { ordersMissingCourierDeliveryCharge } from '@/features/accounting-batches/eligibility';

describe('courier accounting-batch delivery-charge eligibility', () => {
  it('blocks missing values but treats an explicitly recorded zero as a valid charge', () => {
    const orders = [
      { id: 'missing', code: 'ORD-1', courierDeductionDelivery: null },
      { id: 'zero', code: 'ORD-2', courierDeductionDelivery: '0.00' },
      { id: 'positive', code: 'ORD-3', courierDeductionDelivery: 24.5 },
    ];

    expect(ordersMissingCourierDeliveryCharge(orders)).toEqual([orders[0]]);
  });

  it('treats omitted values as missing', () => {
    expect(ordersMissingCourierDeliveryCharge([
      { id: 'undefined', code: 'ORD-4', courierDeductionDelivery: undefined },
    ])).toHaveLength(1);
  });
});
