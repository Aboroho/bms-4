import { describe, expect, it } from 'vitest';
import { Prisma } from '@prisma/client';
import {
  courierCodCharge,
  courierCollectedAmount,
  courierConsignmentMoney,
  courierNetReceived,
  isCancelledProviderStatus,
  normalizeProviderStatus,
} from '@/features/financials/domain/courier-money';

describe('courier consignment money', () => {
  it('derives the COD charge as 1% of collected minus delivery, rounded half-up', () => {
    // (1000 − 570) × 1% = 4.30 → 4
    expect(courierCodCharge('1000.00', '570.00')!.toFixed(2)).toBe('4.00');
    // (1000 − 550) × 1% = 4.50 → 5
    expect(courierCodCharge('1000.00', '550.00')!.toFixed(2)).toBe('5.00');
    // (1000 − 520) × 1% = 4.80 → 5
    expect(courierCodCharge('1000.00', '520.00')!.toFixed(2)).toBe('5.00');
    // (1005 − 570) × 1% = 4.35 → 4 (half-up at the decimal boundary)
    expect(courierCodCharge('1005.00', '570.00')!.toFixed(2)).toBe('4.00');
    expect(courierCodCharge('1045.00', '570.00')!.toFixed(2)).toBe('5.00');
  });

  it('uses Decimal arithmetic, never binary floating point rounding', () => {
    // 0.1 + 0.2 style inputs would drift in JS floats; the Decimal path must not.
    expect(courierCodCharge('100.10', '70.00')!.toFixed(2)).toBe('0.00');
    // 30.999999999... in floats would round the wrong way.
    expect(courierCodCharge('100.50', '50.00')!.toFixed(2)).toBe('1.00');
    const result = courierCodCharge('120.30', '20.20');
    expect(result).toBeInstanceOf(Prisma.Decimal);
    expect(result!.toFixed(2)).toBe('1.00'); // 100.10 × 1% = 1.001 → 1
  });

  it('leaves the COD charge and net received unknown when either input is missing', () => {
    expect(courierCodCharge(null, '50.00')).toBeNull();
    expect(courierCodCharge('100.00', null)).toBeNull();
    expect(courierNetReceived('100.00', null, '1.00')).toBeNull();
    expect(courierNetReceived(null, '10.00', '1.00')).toBeNull();
    expect(courierNetReceived('100.00', '10.00', null)).toBeNull();
  });

  it('computes net received as collected minus delivery minus COD charge', () => {
    expect(courierNetReceived('1000.00', '570.00', '4.00')!.toFixed(2)).toBe('426.00');
    expect(courierNetReceived('0.00', '0.00', '0.00')!.toFixed(2)).toBe('0.00');
  });

  it('normalizes provider statuses for interpretation only', () => {
    expect(normalizeProviderStatus(' In Transit ')).toBe('in_transit');
    expect(normalizeProviderStatus('CANCELLED')).toBe('cancelled');
    expect(normalizeProviderStatus('  ')).toBeNull();
    expect(isCancelledProviderStatus('canceled')).toBe(true);
    expect(isCancelledProviderStatus('delivered')).toBe(false);
  });

  it('stores zero collected for a cancelled consignment, whatever COD the courier reported', () => {
    expect(courierCollectedAmount({ providerStatus: 'cancelled', codAmount: '900.00' })!.toFixed(2)).toBe('0.00');
    expect(courierCollectedAmount({ providerStatus: 'delivered', codAmount: '900.00' })!.toFixed(2)).toBe('900.00');
    expect(courierCollectedAmount({ providerStatus: 'delivered', codAmount: null })).toBeNull();
  });

  it('reports a full consignment view without inventing missing charges', () => {
    const delivered = courierConsignmentMoney({ providerStatus: 'delivered', collected: '1000.00', deliveryCharge: '550.00' });
    expect(delivered.collected!.toFixed(2)).toBe('1000.00');
    expect(delivered.codCharge!.toFixed(2)).toBe('5.00');
    expect(delivered.netReceived!.toFixed(2)).toBe('445.00');
    expect(delivered.cancelled).toBe(false);

    const missingCharge = courierConsignmentMoney({ providerStatus: 'delivered', collected: '1000.00', deliveryCharge: null });
    expect(missingCharge.deliveryCharge).toBeNull();
    expect(missingCharge.codCharge).toBeNull();
    expect(missingCharge.netReceived).toBeNull();

    const cancelled = courierConsignmentMoney({ providerStatus: 'CANCELLED', collected: null, deliveryCharge: null });
    expect(cancelled.collected!.toFixed(2)).toBe('0.00');
    expect(cancelled.cancelled).toBe(true);
  });
});
