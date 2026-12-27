import { describe, expect, it } from 'vitest';
import {
  assertOrderNotCancelledForEdit,
  canEditOrderWithPermissions,
  orderEditRestrictions,
  type OrderEditFacts,
} from '@/features/orders/domain/order-editability';

/**
 * The one editability rule behind the page control, the server action and
 * the write command. The load-bearing change pinned here: a CANCELLED order
 * is never editable — for normal and exchange orders alike, and neither
 * `orders.edit_after_dispatch` nor a super administrator (who satisfies
 * every permission check) can override it. Non-cancelled orders keep the
 * existing after-dispatch behaviour exactly.
 */

const facts = (overrides: Partial<OrderEditFacts> = {}): OrderEditFacts => ({
  status: 'PENDING',
  courierStatus: 'NOT_BOOKED',
  hasConsignment: false,
  settlementStatus: 'UNPAID',
  dispatchedAt: null,
  isExchange: false,
  ...overrides,
});

const decide = (overrides: Partial<OrderEditFacts>, permissions: { canEdit: boolean; canEditAfterDispatch: boolean }) =>
  canEditOrderWithPermissions({ restrictions: orderEditRestrictions(facts(overrides)), ...permissions });

describe('cancelled orders are never editable', () => {
  it('restricts a cancelled normal order', () => {
    expect(orderEditRestrictions(facts({ status: 'CANCELLED' })).cancelled).toBe(true);
    expect(orderEditRestrictions(facts({ status: 'PENDING' })).cancelled).toBe(false);
  });

  it('refuses a cancelled normal order for a caller with both edit permissions', () => {
    expect(decide({ status: 'CANCELLED' }, { canEdit: true, canEditAfterDispatch: true })).toBe(false);
  });

  it('refuses a cancelled exchange order for a caller with both edit permissions', () => {
    expect(orderEditRestrictions(facts({ status: 'CANCELLED', isExchange: true })).cancelled).toBe(true);
    expect(decide({ status: 'CANCELLED', isExchange: true }, { canEdit: true, canEditAfterDispatch: true })).toBe(false);
  });

  it('refuses a cancelled order even when every permission check passes (super administrator shape)', () => {
    // A super administrator resolves canInStore() to true for both keys.
    expect(decide({ status: 'CANCELLED' }, { canEdit: true, canEditAfterDispatch: true })).toBe(false);
    expect(decide({ status: 'CANCELLED', isExchange: true }, { canEdit: true, canEditAfterDispatch: true })).toBe(false);
    expect(decide({ status: 'CANCELLED' }, { canEdit: true, canEditAfterDispatch: false })).toBe(false);
    expect(decide({ status: 'CANCELLED' }, { canEdit: false, canEditAfterDispatch: false })).toBe(false);
  });

  it('throws the domain guard the commands assert, with a stable code', () => {
    const restrictions = orderEditRestrictions(facts({ status: 'CANCELLED' }));
    expect(() => assertOrderNotCancelledForEdit(restrictions)).toThrowError(
      expect.objectContaining({ code: 'ORDER_CANCELLED_READ_ONLY' }),
    );
    expect(() => assertOrderNotCancelledForEdit(orderEditRestrictions(facts({ status: 'PENDING' })))).not.toThrow();
  });
});

describe('non-cancelled orders keep the existing rules', () => {
  it('allows a plain edit on a staff-editable order with orders.edit', () => {
    expect(decide({ status: 'PENDING' }, { canEdit: true, canEditAfterDispatch: false })).toBe(true);
    expect(decide({ status: 'READY_TO_DISPATCH' }, { canEdit: true, canEditAfterDispatch: false })).toBe(true);
  });

  it('refuses without orders.edit even on an editable order', () => {
    expect(decide({ status: 'PENDING' }, { canEdit: false, canEditAfterDispatch: true })).toBe(false);
  });

  it('allows an after-dispatch order only with the elevated permission', () => {
    expect(decide({ status: 'DISPATCHED' }, { canEdit: true, canEditAfterDispatch: true })).toBe(true);
    expect(decide({ status: 'DISPATCHED' }, { canEdit: true, canEditAfterDispatch: false })).toBe(false);
  });

  it('allows a courier-booked order only with the elevated permission', () => {
    expect(decide({ courierStatus: 'BOOKED' }, { canEdit: true, canEditAfterDispatch: true })).toBe(true);
    expect(decide({ courierStatus: 'BOOKED' }, { canEdit: true, canEditAfterDispatch: false })).toBe(false);
    expect(decide({ hasConsignment: true }, { canEdit: true, canEditAfterDispatch: false })).toBe(false);
  });

  it('requires the elevated permission (and reason) once settled', () => {
    const restrictions = orderEditRestrictions(facts({ settlementStatus: 'SETTLED' }));
    expect(restrictions.afterDispatchRestricted).toBe(true);
    expect(restrictions.requiresReason).toBe(true);
    expect(decide({ settlementStatus: 'SETTLED' }, { canEdit: true, canEditAfterDispatch: true })).toBe(true);
  });

  it('does not restrict a live exchange order', () => {
    expect(orderEditRestrictions(facts({ isExchange: true })).cancelled).toBe(false);
    expect(decide({ isExchange: true }, { canEdit: true, canEditAfterDispatch: false })).toBe(true);
  });
});
