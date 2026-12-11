import { describe, expect, it } from 'vitest';
import {
  INTERNAL_STATUS_LABELS,
  allowedInternalTransitions,
  canTransitionCourier,
  canTransitionInternal,
  deriveOrderStatusFromLines,
  settlementApplicable,
  statusHoldsReservation,
} from '@/features/orders/status';
import { RETURN_DELIVERY_TRANSITIONS, canTransitionReturnDelivery } from '@/features/orders/status-rules';

describe('order internal status matrix', () => {
  it('follows the happy path forward', () => {
    expect(canTransitionInternal('PENDING', 'CONFIRMED')).toBe(true);
    expect(canTransitionInternal('CONFIRMED', 'READY_TO_DISPATCH')).toBe(true);
    expect(canTransitionInternal('READY_TO_DISPATCH', 'DISPATCHED')).toBe(true);
    expect(canTransitionInternal('DISPATCHED', 'DELIVERED')).toBe(true);
  });

  it('blocks skipping dispatch', () => {
    expect(canTransitionInternal('PENDING', 'DISPATCHED')).toBe(false);
    expect(canTransitionInternal('PENDING', 'DELIVERED')).toBe(false);
  });

  it('lets a cancelled order be reinstated as pending', () => {
    // A mis-clicked cancel must be undoable before anything has shipped. It can
    // only come back as Pending, so the normal confirmation checks re-run.
    expect(canTransitionInternal('CANCELLED', 'PENDING')).toBe(true);
    expect(allowedInternalTransitions('CANCELLED')).toEqual(['PENDING']);
    expect(canTransitionInternal('CANCELLED', 'CONFIRMED')).toBe(false);
    expect(canTransitionInternal('CANCELLED', 'DISPATCHED')).toBe(false);
  });

  it('keeps terminal delivery states from re-entering pre-dispatch states', () => {
    expect(canTransitionInternal('DELIVERED', 'CONFIRMED')).toBe(false);
    expect(canTransitionInternal('DELIVERED', 'RETURN_PROCESSING')).toBe(true);
    expect(canTransitionInternal('RETURNED', 'EXCHANGE_PROCESSING')).toBe(false);
    expect(canTransitionInternal('EXCHANGED', 'RETURN_PROCESSING')).toBe(false);
  });

  it('does not reserve stock for pre-orders', () => {
    for (const status of ['PENDING', 'ON_HOLD', 'CONFIRMED', 'READY_TO_DISPATCH'] as const) {
      expect(statusHoldsReservation(status)).toBe(true);
    }
    expect(statusHoldsReservation('PRE_ORDER')).toBe(false);
    for (const status of ['DISPATCHED', 'DELIVERED', 'CANCELLED', 'RETURNED'] as const) {
      expect(statusHoldsReservation(status)).toBe(false);
    }
  });
});

describe('quantity-derived order status', () => {
  it('derives known partial outcomes and marks other heterogeneous outcomes as Mixed', () => {
    expect(deriveOrderStatusFromLines(['DELIVERED', 'DISPATCHED'])).toBe('PARTIALLY_DELIVERED');
    expect(deriveOrderStatusFromLines(['DELIVERED', 'EXCHANGED'])).toBe('PARTIALLY_EXCHANGED');
    expect(deriveOrderStatusFromLines(['DELIVERED', 'RETURN_PROCESSING'])).toBe('MIXED');
    expect(deriveOrderStatusFromLines(['PENDING', 'PENDING'])).toBeNull();
    expect(deriveOrderStatusFromLines(['CANCELLED', 'DELIVERED'])).toBe('DELIVERED');
    expect(deriveOrderStatusFromLines(['CANCELLED', 'CANCELLED'])).toBe('CANCELLED');
  });
});

describe('Return & Delivery quantity status matrix', () => {
  it('enforces the requested transitions without reopening dispatch or manually starting exchanges', () => {
    expect(RETURN_DELIVERY_TRANSITIONS).toEqual({
      DISPATCHED: ['DELIVERED', 'RETURNED', 'RETURN_PROCESSING', 'DAMAGED'],
      DELIVERED: ['RETURNED', 'RETURN_PROCESSING', 'DAMAGED'],
      RETURN_PROCESSING: ['RETURNED', 'DAMAGED', 'DELIVERED'],
      EXCHANGE_PROCESSING: ['EXCHANGED', 'DAMAGED', 'DELIVERED'],
      RETURNED: ['DELIVERED'],
      EXCHANGED: ['DELIVERED'],
      DAMAGED: [],
    });
    for (const targets of Object.values(RETURN_DELIVERY_TRANSITIONS)) {
      expect(targets).not.toContain('DISPATCHED');
      expect(targets).not.toContain('EXCHANGE_PROCESSING');
    }
    expect(canTransitionReturnDelivery('EXCHANGE_PROCESSING', 'EXCHANGED')).toBe(true);
    expect(canTransitionReturnDelivery('DISPATCHED', 'EXCHANGE_PROCESSING')).toBe(false);
    expect(canTransitionReturnDelivery('DAMAGED', 'DELIVERED')).toBe(false);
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
    expect(Object.keys(INTERNAL_STATUS_LABELS)).toHaveLength(16);
    for (const label of Object.values(INTERNAL_STATUS_LABELS)) expect(label.length).toBeGreaterThan(2);
  });
});
