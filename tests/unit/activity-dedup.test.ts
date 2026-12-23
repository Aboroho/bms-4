import { describe, expect, it } from 'vitest';

import { collapseDuplicateStatusEvents, type StatusHistoryEventLike } from '@/features/orders/domain/activity-dedup';

/**
 * Regression tests for the reported duplicate activity history: one logical
 * status event persisted twice — once attributed to the staff member and once
 * stamped `isSystem` by the order re-derivation — showed as both "Status
 * history" and "Status history · System". The collapse must remove only
 * provably identical pairs; everything legitimate stays.
 */

let nextId = 0;
function event(overrides: Partial<StatusHistoryEventLike> = {}): StatusHistoryEventLike {
  nextId += 1;
  return {
    id: `event-${nextId}`,
    scope: 'ORDER',
    orderLineId: null,
    fromStatus: 'PENDING',
    toStatus: 'CONFIRMED',
    quantity: null,
    actorId: 'user-1',
    actorName: 'Rahim',
    isSystem: false,
    createdAt: new Date('2026-02-01T10:00:00.000Z'),
    ...overrides,
  };
}

describe('collapseDuplicateStatusEvents', () => {
  it('collapses the exact reported duplicate pair and keeps the user-attributed record', () => {
    // The reported pair: the staff member's confirm wrote the ORDER row, and
    // the re-derivation wrote a system-stamped twin with the same actor,
    // reason and timestamp.
    const userRow = event({ id: 'user-row', isSystem: false });
    const systemTwin = event({ id: 'system-twin', isSystem: true });

    const result = collapseDuplicateStatusEvents([userRow, systemTwin]);

    expect(result).toHaveLength(1);
    expect(result[0]!.id).toBe('user-row');
    expect(result[0]!.isSystem).toBe(false);
    // Actor, scope, transition and timestamp all survive on the kept record.
    expect(result[0]!.actorName).toBe('Rahim');
    expect(result[0]!.scope).toBe('ORDER');
    expect(result[0]!.createdAt).toEqual(new Date('2026-02-01T10:00:00.000Z'));
  });

  it('keeps the user-attributed record regardless of input order', () => {
    const userRow = event({ id: 'user-row', isSystem: false });
    const systemTwin = event({ id: 'system-twin', isSystem: true });
    const result = collapseDuplicateStatusEvents([systemTwin, userRow]);
    expect(result).toHaveLength(1);
    expect(result[0]!.id).toBe('user-row');
  });

  it('keeps legitimate standalone system events visible', () => {
    // A genuine system event with no user-attributed twin is never hidden.
    const systemOnly = event({ id: 'system-only', isSystem: true, actorId: null, actorName: 'System' });
    const result = collapseDuplicateStatusEvents([systemOnly]);
    expect(result).toHaveLength(1);
    expect(result[0]!.isSystem).toBe(true);
  });

  it('keeps legitimate repeated transitions separate when they happen at different times', () => {
    // Confirmed → On hold → Confirmed → On hold again: same from/to, different
    // timestamps — two real transitions, never deduplicated on the statuses.
    const first = event({ id: 'first-hold', fromStatus: 'CONFIRMED', toStatus: 'ON_HOLD', createdAt: new Date('2026-02-01T10:00:00.000Z') });
    const second = event({ id: 'second-hold', fromStatus: 'CONFIRMED', toStatus: 'ON_HOLD', createdAt: new Date('2026-02-03T10:00:00.000Z') });
    const result = collapseDuplicateStatusEvents([first, second]);
    expect(result.map((row) => row.id)).toEqual(['first-hold', 'second-hold']);
  });

  it('keeps distinct line-level transitions and never merges them with order-level events', () => {
    // Two lines moving Pending → Confirmed in the same transaction are two
    // legitimate records, and the order-level row beside them is a third.
    const lineA = event({ id: 'line-a', scope: 'LINE', orderLineId: 'line-a', fromStatus: 'PENDING', toStatus: 'CONFIRMED', quantity: 1 });
    const lineB = event({ id: 'line-b', scope: 'LINE', orderLineId: 'line-b', fromStatus: 'PENDING', toStatus: 'CONFIRMED', quantity: 1 });
    const orderRow = event({ id: 'order-row', scope: 'ORDER', orderLineId: null, fromStatus: 'PENDING', toStatus: 'CONFIRMED', quantity: null });

    const result = collapseDuplicateStatusEvents([lineA, lineB, orderRow]);
    expect(result.map((row) => row.id).sort()).toEqual(['line-a', 'line-b', 'order-row']);
  });

  it('never collapses courier/webhook or attention events — their own system rows stay visible', () => {
    // Courier webhook history legitimately writes system rows; identical
    // courier rows (a redelivered webhook) must not be collapsed either.
    const courierA = event({ id: 'courier-a', scope: 'COURIER', orderLineId: null, fromStatus: 'IN_TRANSIT', toStatus: 'DELIVERED', isSystem: true, actorId: null, actorName: 'Steadfast' });
    const courierB = event({ id: 'courier-b', scope: 'COURIER', orderLineId: null, fromStatus: 'IN_TRANSIT', toStatus: 'DELIVERED', isSystem: true, actorId: null, actorName: 'Steadfast' });
    const attention = event({ id: 'attention-row', scope: 'ATTENTION', orderLineId: null, fromStatus: 'DELIVERED', toStatus: 'DELIVERED', isSystem: true });

    const result = collapseDuplicateStatusEvents([courierA, courierB, attention]);
    expect(result).toHaveLength(3);
  });

  it('keeps records with different quantities, lines, actors or transitions separate', () => {
    const base = event({ id: 'base', scope: 'LINE', orderLineId: 'line-a', fromStatus: 'DISPATCHED', toStatus: 'DELIVERED', quantity: 1 });
    const differentQuantity = event({ id: 'other-qty', scope: 'LINE', orderLineId: 'line-a', fromStatus: 'DISPATCHED', toStatus: 'DELIVERED', quantity: 2 });
    const differentLine = event({ id: 'other-line', scope: 'LINE', orderLineId: 'line-b', fromStatus: 'DISPATCHED', toStatus: 'DELIVERED', quantity: 1 });
    const differentActor = event({ id: 'other-actor', scope: 'LINE', orderLineId: 'line-a', fromStatus: 'DISPATCHED', toStatus: 'DELIVERED', quantity: 1, actorId: 'user-2', actorName: 'Karim' });
    const differentTransition = event({ id: 'other-transition', scope: 'LINE', orderLineId: 'line-a', fromStatus: 'DISPATCHED', toStatus: 'RETURNED', quantity: 1 });

    const result = collapseDuplicateStatusEvents([base, differentQuantity, differentLine, differentActor, differentTransition]);
    expect(result).toHaveLength(5);
  });

  it('never collapses a line event with an order event even when every other field matches', () => {
    const lineRow = event({ id: 'line-row', scope: 'LINE', orderLineId: 'line-a' });
    const orderRow = event({ id: 'order-row', scope: 'ORDER', orderLineId: null });
    const result = collapseDuplicateStatusEvents([lineRow, orderRow]);
    expect(result).toHaveLength(2);
  });

  it('preserves input order and returns the same objects', () => {
    const first = event({ id: 'first', toStatus: 'CONFIRMED' });
    const second = event({ id: 'second', toStatus: 'ON_HOLD', fromStatus: 'CONFIRMED' });
    const third = event({ id: 'third', toStatus: 'READY_TO_DISPATCH', fromStatus: 'CONFIRMED' });
    const result = collapseDuplicateStatusEvents([third, first, second]);
    expect(result.map((row) => row.id)).toEqual(['third', 'first', 'second']);
    expect(result[0]).toBe(third);
  });

  it('leaves an empty list empty', () => {
    expect(collapseDuplicateStatusEvents([])).toEqual([]);
  });
});
