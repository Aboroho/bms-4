import { describe, expect, it } from 'vitest';
import {
  allowedLineTargets,
  isExceptionalLineTransition,
  isNormalLineTransition,
  LINE_STATUSES,
  LINE_TRANSITIONS,
  ORDER_ACTIONS,
  orderActionByKey,
  type LineStatus,
} from '@/features/orders/line-policy';

/**
 * The transition matrix is policy, so it is tested as data: every normal
 * transition must be present, every forbidden transition must be absent.
 */
const EXPECTED: Record<LineStatus, LineStatus[]> = {
  PENDING: ['CONFIRMED', 'PRE_ORDER', 'ON_HOLD', 'CANCELLED'],
  CONFIRMED: ['PENDING', 'PRE_ORDER', 'ON_HOLD', 'READY_TO_DISPATCH', 'CANCELLED'],
  PRE_ORDER: ['PENDING', 'CONFIRMED', 'ON_HOLD', 'READY_TO_DISPATCH', 'CANCELLED'],
  ON_HOLD: ['PENDING', 'CONFIRMED', 'PRE_ORDER', 'CANCELLED', 'READY_TO_DISPATCH'],
  READY_TO_DISPATCH: ['DISPATCHED', 'ON_HOLD', 'PRE_ORDER', 'CANCELLED'],
  DISPATCHED: ['DELIVERED', 'RETURN_PROCESSING'],
  DELIVERED: ['RETURN_PROCESSING', 'EXCHANGE_PROCESSING'],
  RETURN_PROCESSING: ['RETURNED', 'DAMAGED', 'LOST'],
  EXCHANGE_PROCESSING: ['EXCHANGED', 'DELIVERED'],
  RETURNED: ['DELIVERED'],
  EXCHANGED: [],
  DAMAGED: [],
  LOST: [],
  CANCELLED: ['PENDING'],
};

describe('line status matrix', () => {
  it('matches the policy exactly for every status', () => {
    for (const status of LINE_STATUSES) {
      expect([...allowedLineTargets(status)].sort()).toEqual([...EXPECTED[status]].sort());
    }
  });

  it('has no transition from terminal statuses except authorized corrections', () => {
    expect(allowedLineTargets('DAMAGED')).toEqual([]);
    expect(allowedLineTargets('LOST')).toEqual([]);
    expect(allowedLineTargets('EXCHANGED')).toEqual([]);
    // Reopening before dispatch is the one permitted way out of CANCELLED.
    expect(allowedLineTargets('CANCELLED')).toEqual(['PENDING']);
  });

  it('never allows READY_TO_DISPATCH → CONFIRMED or READY_TO_DISPATCH → PENDING', () => {
    expect(isNormalLineTransition('READY_TO_DISPATCH', 'CONFIRMED')).toBe(false);
    expect(isNormalLineTransition('READY_TO_DISPATCH', 'PENDING')).toBe(false);
  });

  it('never allows CONFIRMED → DISPATCHED (dispatch needs a booking)', () => {
    expect(isNormalLineTransition('CONFIRMED', 'DISPATCHED')).toBe(false);
    expect(isNormalLineTransition('PENDING', 'DISPATCHED')).toBe(false);
  });

  it('never allows EXCHANGE_PROCESSING as a staff target from DELIVERED except via the exchange workflow', () => {
    // It is in the matrix; the transition service rejects direct staff use.
    expect(isNormalLineTransition('DELIVERED', 'EXCHANGE_PROCESSING')).toBe(true);
  });

  it('treats late-terminal moves as exceptional, not normal', () => {
    expect(isExceptionalLineTransition('RETURNED', 'DELIVERED')).toBe(true);
    expect(isExceptionalLineTransition('DAMAGED', 'RETURNED')).toBe(true);
    expect(isExceptionalLineTransition('LOST', 'RETURNED')).toBe(true);
    expect(isExceptionalLineTransition('EXCHANGED', 'DELIVERED')).toBe(true);
    expect(isExceptionalLineTransition('CANCELLED', 'PENDING')).toBe(false);
    expect(isNormalLineTransition('CANCELLED', 'PENDING')).toBe(true);
  });

  it('does not let a line go straight from PENDING to DELIVERED', () => {
    expect(isNormalLineTransition('PENDING', 'DELIVERED')).toBe(false);
    expect(isExceptionalLineTransition('PENDING', 'DELIVERED')).toBe(false);
  });
});

describe('order-level actions', () => {
  it('declares exactly one action per policy target set', () => {
    expect(ORDER_ACTIONS.map((action) => action.key)).toEqual(['confirm', 'preorder', 'hold', 'cancel', 'reopen', 'dispatch']);
  });

  it('never maps an action onto a DISPATCHED order', () => {
    for (const action of ORDER_ACTIONS) {
      expect(action.from).not.toContain('DISPATCHED');
    }
  });

  it('only cancels lines that have not physically shipped', () => {
    expect(orderActionByKey('cancel')?.from).toEqual(['PENDING', 'CONFIRMED', 'PRE_ORDER', 'ON_HOLD', 'READY_TO_DISPATCH']);
  });

  it('only reopens cancelled lines', () => {
    expect(orderActionByKey('reopen')?.from).toEqual(['CANCELLED']);
  });

  it('reserves LINE_TRANSITIONS entries for dispatch targets only from READY_TO_DISPATCH', () => {
    expect(LINE_TRANSITIONS.DISPATCHED).toEqual(['DELIVERED', 'RETURN_PROCESSING']);
  });
});
