import { describe, expect, it } from 'vitest';
import {
  INTERNAL_STATUS_LABELS,
  allowedInternalTransitions,
  canTransitionCourier,
  canTransitionInternal,
  settlementApplicable,
  statusHoldsReservation,
} from '@/features/orders/status';

describe('order internal status matrix', () => {
  it('follows the happy path forward', () => {
    expect(canTransitionInternal('PENDING', 'CONFIRMED')).toBe(true);
    expect(canTransitionInternal('CONFIRMED', 'READY_TO_DISPATCH')).toBe(true);
    expect(canTransitionInternal('READY_TO_DISPATCH', 'DISPATCHED')).toBe(true);
    expect(canTransitionInternal('DISPATCHED', 'DELIVERED')).toBe(true);
  });

  it('blocks skipping dispatch or un-cancelling', () => {
    expect(canTransitionInternal('PENDING', 'DISPATCHED')).toBe(false);
    expect(canTransitionInternal('PENDING', 'DELIVERED')).toBe(false);
    expect(canTransitionInternal('CANCELLED', 'PENDING')).toBe(false);
    expect(allowedInternalTransitions('CANCELLED')).toEqual([]);
  });

  it('keeps terminal delivery states from re-entering pre-dispatch states', () => {
    expect(canTransitionInternal('DELIVERED', 'CONFIRMED')).toBe(false);
    expect(canTransitionInternal('DELIVERED', 'RETURN_PROCESSING')).toBe(true);
    expect(canTransitionInternal('RETURNED', 'EXCHANGE_PROCESSING')).toBe(true);
  });

  it('holds reservations for every pre-dispatch state', () => {
    for (const status of ['PENDING', 'PRE_ORDER', 'ON_HOLD', 'CONFIRMED', 'READY_TO_DISPATCH'] as const) {
      expect(statusHoldsReservation(status)).toBe(true);
    }
    for (const status of ['DISPATCHED', 'DELIVERED', 'CANCELLED', 'RETURNED'] as const) {
      expect(statusHoldsReservation(status)).toBe(false);
    }
  });
});

describe('courier status matrix', () => {
  it('moves with Steadfast lifecycle but never resurrects a cancelled consignment', () => {
    expect(canTransitionCourier('NOT_BOOKED', 'BOOKED')).toBe(true);
    expect(canTransitionCourier('BOOKED', 'IN_TRANSIT')).toBe(true);
    expect(canTransitionCourier('IN_TRANSIT', 'DELIVERED')).toBe(true);
    expect(canTransitionCourier('IN_TRANSIT', 'RETURNED')).toBe(true);
    expect(canTransitionCourier('CANCELLED', 'BOOKED')).toBe(false);
  });

  it('treats UNKNOWN as recoverable', () => {
    expect(canTransitionCourier('UNKNOWN', 'DELIVERED')).toBe(true);
  });
});

describe('settlement dimension', () => {
  it('is independent of internal status', () => {
    expect(settlementApplicable('NOT_BOOKED')).toBe(false);
    expect(settlementApplicable('BOOKED')).toBe(true);
    expect(settlementApplicable('DELIVERED')).toBe(true);
  });

  it('labels every status (no colour-only communication)', () => {
    expect(Object.keys(INTERNAL_STATUS_LABELS)).toHaveLength(15);
    for (const label of Object.values(INTERNAL_STATUS_LABELS)) expect(label.length).toBeGreaterThan(2);
  });
});
