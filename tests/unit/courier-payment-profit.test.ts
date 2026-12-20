import { Prisma } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import { computeCourierPaymentProfitLoss, courierPaymentChargeTotal } from '@/features/payments/profit';

const money = (value: string | number) => new Prisma.Decimal(value);

describe('courier payment-level charges and P/L', () => {
  it('uses aggregate API charges instead of adding their payment-level breakdown', () => {
    const payment = {
      apiCharges: money(15),
      deliveryCharge: money(9),
      codCharge: money(3),
      otherCharge: money(2),
      returnCharge: money(1),
    };

    expect(courierPaymentChargeTotal(payment).toFixed(2)).toBe('15.00');
    expect(computeCourierPaymentProfitLoss([money(100), money(40)], payment).toFixed(2)).toBe('125.00');
  });

  it('falls back to payment-level charge buckets when the aggregate API value is absent', () => {
    expect(courierPaymentChargeTotal({
      apiCharges: null,
      deliveryCharge: money(9),
      codCharge: money(3),
      otherCharge: money(2),
      returnCharge: money(1),
    }).toFixed(2)).toBe('15.00');
  });

  it('treats explicit aggregate zero as authoritative rather than falling back to buckets', () => {
    expect(courierPaymentChargeTotal({
      apiCharges: money(0),
      deliveryCharge: money(9),
      codCharge: money(3),
      otherCharge: null,
      returnCharge: null,
    }).toFixed(2)).toBe('0.00');
  });
});
