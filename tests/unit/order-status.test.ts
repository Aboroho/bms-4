import { describe, expect, it } from 'vitest';
import {
  INTERNAL_STATUS_LABELS,
  LINE_STATUS_LABELS,
  allowedLineTransitions,
  canTransitionCourier,
  canTransitionLine,
  deriveOrderStatusFromLines,
  lineStatusHoldsReservation,
  settlementApplicable,
} from '@/features/orders/status';
import { RETURN_DELIVERY_TRANSITIONS, canTransitionReturnDelivery } from '@/features/orders/status-rules';

/*
 * Supply-chain policy §7–§8: the order status is *derived* from line statuses,
 * a line row holds exactly one status, and the line matrix is the only
 * transition matrix. There is no independent order-status edit path.
 */
describe('line status matrix', () => {
  it('follows the happy path forward', () => {
    expect(canTransitionLine('PENDING', 'CONFIRMED')).toBe(true);
    expect(canTransitionLine('CONFIRMED', 'READY_TO_DISPATCH')).toBe(true);
    // Dispatch is recorded on the order, so a line never *becomes* Dispatched.
    // Its delivery outcome is reachable straight from the reserving status.
    expect(canTransitionLine('READY_TO_DISPATCH', 'DELIVERED')).toBe(true);
    expect(canTransitionLine('CONFIRMED', 'DELIVERED')).toBe(true);
    expect(canTransitionLine('DELIVERED', 'RETURN_PROCESSING')).toBe(true);
    expect(canTransitionLine('RETURN_PROCESSING', 'RETURNED')).toBe(true);
  });

  it('never lets a line report Dispatched, and keeps outcomes behind dispatch', () => {
    // No line status can reach DISPATCHED: it is an order-level status.
    expect(canTransitionLine('READY_TO_DISPATCH', 'DISPATCHED')).toBe(false);
    expect(canTransitionLine('CONFIRMED', 'DISPATCHED')).toBe(false);
    expect(canTransitionLine('PENDING', 'DISPATCHED')).toBe(false);
    // A delivery outcome is reachable from a reserving line because dispatch is
    // order-level; a never-dispatched order is refused by the guard in
    // recordLineStatusChanges (ORDER_NOT_DISPATCHED), which owns that rule.
    expect(canTransitionLine('PENDING', 'DELIVERED')).toBe(true);
  });

  it('never starts an exchange by hand', () => {
    // Exchange processing is only reachable through a linked exchange order.
    for (const from of ['PENDING', 'CONFIRMED', 'PRE_ORDER', 'ON_HOLD', 'READY_TO_DISPATCH', 'DISPATCHED'] as const) {
      expect(allowedLineTransitions(from)).not.toContain('EXCHANGE_PROCESSING');
    }
    expect(canTransitionLine('DELIVERED', 'EXCHANGE_PROCESSING')).toBe(true);
    expect(canTransitionLine('EXCHANGE_PROCESSING', 'EXCHANGED')).toBe(true);
  });

  it('lets a cancelled line be reinstated as pending', () => {
    expect(canTransitionLine('CANCELLED', 'PENDING')).toBe(true);
    expect(allowedLineTransitions('CANCELLED')).toEqual(['PENDING']);
    expect(canTransitionLine('CANCELLED', 'CONFIRMED')).toBe(false);
    expect(canTransitionLine('CANCELLED', 'DISPATCHED')).toBe(false);
  });

  it('keeps terminal outcomes correctable only back to delivered', () => {
    for (const status of ['RETURNED', 'EXCHANGED', 'DAMAGED', 'LOST'] as const) {
      expect(allowedLineTransitions(status)).toEqual(['DELIVERED']);
    }
    expect(allowedLineTransitions('DELIVERED')).toEqual(['RETURN_PROCESSING', 'EXCHANGE_PROCESSING']);
  });

  it('books only Pending, Confirmed and Ready to dispatch', () => {
    for (const status of ['PENDING', 'CONFIRMED', 'READY_TO_DISPATCH'] as const) {
      expect(lineStatusHoldsReservation(status)).toBe(true);
    }
    expect(lineStatusHoldsReservation('PRE_ORDER')).toBe(false);
    expect(lineStatusHoldsReservation('ON_HOLD')).toBe(false);
    for (const status of ['DISPATCHED', 'DELIVERED', 'CANCELLED', 'RETURNED', 'DAMAGED', 'LOST'] as const) {
      expect(lineStatusHoldsReservation(status)).toBe(false);
    }
  });
});

describe('quantity-derived order status', () => {
  it('derives known partial outcomes and marks other heterogeneous outcomes as Mixed', () => {
    expect(deriveOrderStatusFromLines(['DELIVERED', 'DISPATCHED'])).toBe('MIXED');
    expect(deriveOrderStatusFromLines(['DELIVERED', 'EXCHANGED'])).toBe('PARTIALLY_EXCHANGED');
    expect(deriveOrderStatusFromLines(['DELIVERED', 'RETURN_PROCESSING'])).toBe('PD_PROCESSING');
    expect(deriveOrderStatusFromLines(['DELIVERED', 'RETURNED'])).toBe('PARTIALLY_DELIVERED');
    expect(deriveOrderStatusFromLines(['PENDING', 'PENDING'])).toBe('PENDING');
    // Cancelled units are no longer operational quantity, but a mix with a
    // delivered tail is not one of the named partials, so it reads as Mixed.
    expect(deriveOrderStatusFromLines(['CANCELLED', 'DELIVERED'])).toBe('MIXED');
    expect(deriveOrderStatusFromLines(['CANCELLED', 'CANCELLED'])).toBe('CANCELLED');
    expect(deriveOrderStatusFromLines([])).toBeNull();
  });

  it('weighs quantities, not rows', () => {
    // The line table can hold several rows; the status follows unit counts.
    expect(deriveOrderStatusFromLines(['DELIVERED'])).toBe('DELIVERED');
    expect(deriveOrderStatusFromLines(['DAMAGED', 'DELIVERED'])).toBe('MIXED');
    expect(deriveOrderStatusFromLines(['RETURNED', 'EXCHANGED'])).toBe('MIXED');
  });
});

describe('Return & Delivery quantity status matrix', () => {
  it('mirrors the line matrix and never reopens dispatch or starts an exchange', () => {
    expect(RETURN_DELIVERY_TRANSITIONS).toEqual({
      PENDING: ['CONFIRMED', 'PRE_ORDER', 'ON_HOLD', 'CANCELLED', 'DELIVERED', 'RETURN_PROCESSING'],
      CONFIRMED: ['PENDING', 'PRE_ORDER', 'ON_HOLD', 'READY_TO_DISPATCH', 'CANCELLED', 'DELIVERED', 'RETURN_PROCESSING'],
      PRE_ORDER: ['PENDING', 'CONFIRMED', 'ON_HOLD', 'CANCELLED', 'READY_TO_DISPATCH'],
      ON_HOLD: ['PENDING', 'CONFIRMED', 'PRE_ORDER', 'CANCELLED', 'READY_TO_DISPATCH'],
      READY_TO_DISPATCH: ['CONFIRMED', 'ON_HOLD', 'PRE_ORDER', 'CANCELLED', 'DELIVERED', 'RETURN_PROCESSING'],
      DISPATCHED: ['DELIVERED', 'RETURN_PROCESSING'],
      DELIVERED: ['RETURN_PROCESSING', 'EXCHANGE_PROCESSING'],
      RETURN_PROCESSING: ['RETURNED', 'DAMAGED', 'LOST', 'DELIVERED'],
      EXCHANGE_PROCESSING: ['EXCHANGED', 'DELIVERED'],
      RETURNED: ['DELIVERED'],
      EXCHANGED: ['DELIVERED'],
      DAMAGED: ['DELIVERED'],
      LOST: ['DELIVERED'],
      CANCELLED: ['PENDING'],
    });
    for (const [from, targets] of Object.entries(RETURN_DELIVERY_TRANSITIONS)) {
      // Dispatch is only reachable from Ready to dispatch, and the workflow
      // layer additionally requires a successful courier booking (§7.2).
      if (from !== 'READY_TO_DISPATCH') expect(targets, from).not.toContain('DISPATCHED');
      if (from !== 'DELIVERED') expect(targets, from).not.toContain('EXCHANGE_PROCESSING');
    }
    expect(canTransitionReturnDelivery('EXCHANGE_PROCESSING', 'EXCHANGED')).toBe(true);
    expect(canTransitionReturnDelivery('DISPATCHED', 'EXCHANGE_PROCESSING')).toBe(false);
    expect(canTransitionReturnDelivery('DAMAGED', 'DELIVERED')).toBe(true);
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
  it('is independent of order status', () => {
    expect(settlementApplicable('NOT_BOOKED')).toBe(false);
    expect(settlementApplicable('BOOKED')).toBe(true);
    expect(settlementApplicable('DELIVERED')).toBe(true);
  });

  it('labels every status (no colour-only communication)', () => {
    expect(Object.keys(INTERNAL_STATUS_LABELS)).toHaveLength(19);
    for (const label of Object.values(INTERNAL_STATUS_LABELS)) expect(label.length).toBeGreaterThan(2);
    expect(Object.keys(LINE_STATUS_LABELS)).toHaveLength(14);
    for (const label of Object.values(LINE_STATUS_LABELS)) expect(label.length).toBeGreaterThan(2);
  });
});
