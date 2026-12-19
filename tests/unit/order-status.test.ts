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
  allowedOrderTransitions,
  canTransitionOrder,
  DERIVED_ONLY_ORDER_STATUSES,
  DISPATCHED_ORDER_STATUSES,
  IN_FLIGHT_LINE_STATUSES,
  POST_DISPATCH_ORDER_STATUSES,
} from '@/features/orders/domain/status';
import { LINE_STATUS_FILTERS, RETURN_DELIVERY_TRANSITIONS, canTransitionReturnDelivery } from '@/features/orders/domain/policies/order-status.policy';

/*
 * Order & Line-Item Status Policy (2026-12-14).
 *
 * Every pre-dispatch status is reached by moving the *order* (§3); the line
 * matrix only holds the post-dispatch outcomes the courier reports (§4); and the
 * header is derived from the quantities on the lines (§5).
 */
describe('line status matrix', () => {
  it('moves a line through dispatch to its outcome', () => {
    // §3.3.5: dispatch reaches every line, then the courier reports per line.
    expect(canTransitionLine('DISPATCHED', 'DELIVERED')).toBe(true);
    expect(canTransitionLine('DISPATCHED', 'RETURN_PROCESSING')).toBe(true);
    expect(canTransitionLine('DELIVERED', 'RETURN_PROCESSING')).toBe(true);
    expect(canTransitionLine('RETURN_PROCESSING', 'RETURNED')).toBe(true);
    expect(canTransitionLine('RETURN_PROCESSING', 'DAMAGED')).toBe(true);
    expect(canTransitionLine('RETURN_PROCESSING', 'LOST')).toBe(true);
  });

  it('has no line-level edge for the order-level statuses', () => {
    // §4.1: these move only with the whole order, so a single line can never
    // be edited into one. The services enforce the same rule.
    for (const status of ['PENDING', 'CONFIRMED', 'PRE_ORDER', 'ON_HOLD', 'READY_TO_DISPATCH', 'PACKAGED', 'CANCELLED'] as const) {
      expect(allowedLineTransitions(status)).toEqual([]);
    }
    // A line never walks backwards into dispatch, and outcomes never sit behind
    // a pre-dispatch status.
    expect(canTransitionLine('READY_TO_DISPATCH', 'DELIVERED')).toBe(false);
    expect(canTransitionLine('CONFIRMED', 'DELIVERED')).toBe(false);
    expect(canTransitionLine('PENDING', 'DELIVERED')).toBe(false);
    // Only the order-level dispatch action stamps Dispatched (§3.3.5).
    expect(canTransitionLine('READY_TO_DISPATCH', 'DISPATCHED')).toBe(false);
    expect(canTransitionLine('DELIVERED', 'DISPATCHED')).toBe(false);
  });

  it('never starts an exchange by hand', () => {
    // Exchange processing is only reachable through a linked exchange order.
    for (const from of ['PENDING', 'CONFIRMED', 'PRE_ORDER', 'ON_HOLD', 'READY_TO_DISPATCH', 'DISPATCHED'] as const) {
      expect(allowedLineTransitions(from)).not.toContain('EXCHANGE_PROCESSING');
    }
    expect(canTransitionLine('DELIVERED', 'EXCHANGE_PROCESSING')).toBe(true);
    expect(canTransitionLine('EXCHANGE_PROCESSING', 'EXCHANGED')).toBe(true);
    // A dispatched line is not delivered yet, so it cannot start an exchange.
    expect(canTransitionLine('DISPATCHED', 'EXCHANGE_PROCESSING')).toBe(false);
  });

  it('moves a cancelled line only with the order being reopened', () => {
    // §3.1: Cancelled has no line-level edge; the order is reopened instead.
    expect(allowedLineTransitions('CANCELLED')).toEqual([]);
    expect(canTransitionLine('CANCELLED', 'PENDING')).toBe(false);
  });

  it('keeps terminal outcomes correctable only through an authorized reversal', () => {
    // §4: no ordinary edge leaves a terminal status; a correction is a
    // reversal that restores the previous status and reverses its movement.
    for (const status of ['RETURNED', 'EXCHANGED', 'DAMAGED', 'LOST'] as const) {
      expect(allowedLineTransitions(status)).toEqual([]);
    }
    expect(allowedLineTransitions('DELIVERED')).toEqual(['RETURN_PROCESSING', 'EXCHANGE_PROCESSING']);
  });

  it('keeps Ready Parcel Packaged lines reserved until courier dispatch', () => {
    for (const status of ['PENDING', 'CONFIRMED', 'READY_TO_DISPATCH', 'PACKAGED'] as const) {
      expect(lineStatusHoldsReservation(status)).toBe(true);
    }
    expect(IN_FLIGHT_LINE_STATUSES).toContain('PACKAGED');
    expect(LINE_STATUS_LABELS.PACKAGED).toBe('Packaged');
    expect(lineStatusHoldsReservation('PRE_ORDER')).toBe(false);
    expect(lineStatusHoldsReservation('ON_HOLD')).toBe(false);
    for (const status of ['DISPATCHED', 'DELIVERED', 'CANCELLED', 'RETURNED', 'DAMAGED', 'LOST'] as const) {
      expect(lineStatusHoldsReservation(status)).toBe(false);
    }
  });
});

describe('Ready Parcel order status', () => {
  it('keeps Packaged distinct from courier dispatch and allows only dispatch or explicit release paths', () => {
    expect(allowedOrderTransitions('PACKAGED')).toEqual(['DISPATCHED', 'ON_HOLD', 'PRE_ORDER', 'CANCELLED']);
    expect(canTransitionOrder('PACKAGED', 'DISPATCHED')).toBe(true);
    expect(canTransitionOrder('PACKAGED', 'ON_HOLD')).toBe(true);
    expect(canTransitionOrder('PACKAGED', 'PRE_ORDER')).toBe(true);
    expect(canTransitionOrder('PACKAGED', 'CANCELLED')).toBe(true);
    expect(canTransitionOrder('PACKAGED', 'CONFIRMED')).toBe(false);
    expect(DERIVED_ONLY_ORDER_STATUSES).toContain('PACKAGED');
    expect(DISPATCHED_ORDER_STATUSES).not.toContain('PACKAGED');
    expect(POST_DISPATCH_ORDER_STATUSES).not.toContain('PACKAGED');
    expect(POST_DISPATCH_ORDER_STATUSES).toContain('DISPATCHED');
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

  it('names every §5 combination, specific before general', () => {
    // The partials the policy names, each derived from the quantities present.
    expect(deriveOrderStatusFromLines(['DELIVERED', 'RETURN_PROCESSING', 'RETURNED'])).toBe('PD_PROCESSING');
    expect(deriveOrderStatusFromLines(['DELIVERED', 'RETURN_PROCESSING', 'DAMAGED'])).toBe('PD_PROCESSING');
    expect(deriveOrderStatusFromLines(['DELIVERED', 'EXCHANGE_PROCESSING'])).toBe('PX_PROCESSING');
    expect(deriveOrderStatusFromLines(['DELIVERED', 'EXCHANGE_PROCESSING', 'EXCHANGED'])).toBe('EXCHANGE_PROCESSING');
    expect(deriveOrderStatusFromLines(['DELIVERED', 'EXCHANGED'])).toBe('PARTIALLY_EXCHANGED');
    expect(deriveOrderStatusFromLines(['DELIVERED', 'RETURNED'])).toBe('PARTIALLY_DELIVERED');
    // PX processing is reserved for the exact Delivered + Exchange processing mix.
    expect(deriveOrderStatusFromLines(['EXCHANGE_PROCESSING', 'DELIVERED', 'RETURNED'])).toBe('EXCHANGE_PROCESSING');
    // Other combinations containing Exchange processing use its general status.
    expect(deriveOrderStatusFromLines(['EXCHANGE_PROCESSING', 'RETURNED'])).toBe('EXCHANGE_PROCESSING');
    // Damage and loss never invent a named partial.
    expect(deriveOrderStatusFromLines(['DELIVERED', 'DAMAGED'])).toBe('MIXED');
    expect(deriveOrderStatusFromLines(['DELIVERED', 'LOST'])).toBe('MIXED');
    // Every line in one status is that status, dispatch included.
    expect(deriveOrderStatusFromLines(['DISPATCHED', 'DISPATCHED'])).toBe('DISPATCHED');
  });

  it('weighs quantities, not rows', () => {
    // The line table can hold several rows; the status follows unit counts.
    expect(deriveOrderStatusFromLines(['DELIVERED'])).toBe('DELIVERED');
    expect(deriveOrderStatusFromLines(['DAMAGED', 'DELIVERED'])).toBe('MIXED');
    expect(deriveOrderStatusFromLines(['RETURNED', 'EXCHANGED'])).toBe('MIXED');
  });
});

describe('Return & Delivery quantity status matrix', () => {
  it('offers only the courier outcomes after dispatch (§4)', () => {
    expect(RETURN_DELIVERY_TRANSITIONS).toEqual({
      PENDING: [],
      CONFIRMED: [],
      PRE_ORDER: [],
      ON_HOLD: [],
      READY_TO_DISPATCH: [],
      PACKAGED: [],
      DISPATCHED: ['DELIVERED', 'RETURN_PROCESSING', 'RETURNED'],
      DELIVERED: ['RETURN_PROCESSING', 'EXCHANGE_PROCESSING'],
      RETURN_PROCESSING: ['RETURNED', 'DAMAGED', 'LOST'],
      EXCHANGE_PROCESSING: ['EXCHANGED'],
      RETURNED: [],
      EXCHANGED: [],
      DAMAGED: [],
      LOST: [],
      CANCELLED: [],
    });
    for (const [from, targets] of Object.entries(RETURN_DELIVERY_TRANSITIONS)) {
      // Dispatch is an order-level action, never a line pick (§3.4).
      expect(targets, from).not.toContain('DISPATCHED');
      // Exchange processing is auto-started by the linked exchange order.
      if (from !== 'DELIVERED') expect(targets, from).not.toContain('EXCHANGE_PROCESSING');
    }
    expect(canTransitionReturnDelivery('EXCHANGE_PROCESSING', 'EXCHANGED')).toBe(true);
    expect(canTransitionReturnDelivery('DISPATCHED', 'EXCHANGE_PROCESSING')).toBe(false);
    // No ordinary correction out of a terminal status (§4).
    expect(canTransitionReturnDelivery('DAMAGED', 'DELIVERED')).toBe(false);
  });
});

describe('line-status filters', () => {
  it('includes dispatched quantities and every reported terminal outcome', () => {
    expect(LINE_STATUS_FILTERS).toContain('PACKAGED');
    expect(LINE_STATUS_FILTERS).toContain('DISPATCHED');
    expect(LINE_STATUS_FILTERS).toContain('LOST');
    expect(LINE_STATUS_FILTERS).toEqual([
      'PACKAGED',
      'DISPATCHED',
      'DELIVERED',
      'RETURN_PROCESSING',
      'EXCHANGE_PROCESSING',
      'RETURNED',
      'EXCHANGED',
      'DAMAGED',
      'LOST',
    ]);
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
    expect(Object.keys(INTERNAL_STATUS_LABELS)).toHaveLength(20);
    for (const label of Object.values(INTERNAL_STATUS_LABELS)) expect(label.length).toBeGreaterThan(2);
    expect(Object.keys(LINE_STATUS_LABELS)).toHaveLength(15);
    for (const label of Object.values(LINE_STATUS_LABELS)) expect(label.length).toBeGreaterThan(2);
  });
});
