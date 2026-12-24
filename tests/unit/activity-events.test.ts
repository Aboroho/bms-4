import { describe, expect, it } from 'vitest';

import {
  normalizeOrderActivityEvents,
  type RawActivityEvent,
} from '@/features/orders/domain/activity-events';

/**
 * Regression suite for the unified activity-event normalization and
 * deduplication layer (order status changes, line status changes, courier
 * status changes, delivery log entries, and the independent events that must
 * never be merged).
 */

const AT = new Date('2026-03-01T10:00:00.000Z');

let seq = 0;
function raw(overrides: Partial<RawActivityEvent> = {}): RawActivityEvent {
  seq += 1;
  return {
    id: `row-${seq}`,
    sourceKind: 'status',
    createdAt: new Date(AT.getTime()),
    actorId: 'user-1',
    actorName: 'Rahim',
    isSystem: false,
    scope: 'ORDER',
    orderLineId: null,
    fromStatus: 'PENDING',
    toStatus: 'CONFIRMED',
    quantity: null,
    event: null,
    module: null,
    action: null,
    title: 'Order status: Pending → Confirmed',
    detail: null,
    reason: null,
    reference: null,
    beforeData: null,
    afterData: null,
    ...overrides,
  };
}

function envelope(overrides: Partial<RawActivityEvent> = {}): RawActivityEvent {
  return raw({
    sourceKind: 'activity',
    scope: null,
    fromStatus: null,
    toStatus: null,
    module: 'orders',
    action: 'ORDER_STATUS_CHANGED',
    title: 'Orders · Order Status Changed',
    reference: 'ORD-9',
    beforeData: { status: 'PENDING' },
    afterData: { status: 'CONFIRMED' },
    ...overrides,
  });
}

describe('normalizeOrderActivityEvents — cross-source duplicates', () => {
  it('merges an order status change with its ORDER_STATUS_CHANGED audit envelope', () => {
    const status = raw({ id: 'status-1', reason: 'Confirmed by phone' });
    const audit = envelope({ id: 'activity-1' });

    const events = normalizeOrderActivityEvents([status, audit]);

    expect(events).toHaveLength(1);
    expect(events[0]!.title).toBe('Order status: Pending → Confirmed');
    expect(events[0]!.sources).toEqual(['Status history', 'Activity log']);
    expect(events[0]!.reasons).toEqual([{ reason: 'Confirmed by phone', isSystem: false }]);
    // Supporting info from the envelope survives the merge.
    expect(events[0]!.reference).toBe('ORD-9');
    expect(events[0]!.beforeData).toEqual({ status: 'PENDING' });
    expect(events[0]!.afterData).toEqual({ status: 'CONFIRMED' });
  });

  it('merges a line status change with its LINE_STATUS_CHANGED envelope when it is the single line event', () => {
    const line = raw({
      id: 'line-1',
      scope: 'LINE',
      orderLineId: 'line-1',
      fromStatus: 'DISPATCHED',
      toStatus: 'RETURNED',
      quantity: 2,
      title: 'Line status: Dispatched → Returned',
      detail: '2 unit(s) · CANVAS-BLK-42',
    });
    const audit = envelope({
      id: 'activity-1',
      action: 'LINE_STATUS_CHANGED',
      beforeData: { status: 'DISPATCHED' },
      afterData: { status: 'RETURNED' },
    });

    const events = normalizeOrderActivityEvents([line, audit]);

    expect(events).toHaveLength(1);
    expect(events[0]!.title).toBe('Line status: Dispatched → Returned');
    expect(events[0]!.detail).toBe('2 unit(s) · CANVAS-BLK-42');
    expect(events[0]!.sources).toEqual(['Status history', 'Activity log']);
    expect(events[0]!.beforeData).toEqual({ status: 'DISPATCHED' });
  });

  it('keeps distinct line transitions separate and never attaches a shared envelope to an arbitrary line', () => {
    const lineA = raw({ id: 'line-a', scope: 'LINE', orderLineId: 'line-a', quantity: 1, title: 'Line status: Pending → Confirmed' });
    const lineB = raw({ id: 'line-b', scope: 'LINE', orderLineId: 'line-b', quantity: 1, title: 'Line status: Pending → Confirmed' });
    const audit = envelope({ id: 'activity-1', action: 'LINE_STATUS_CHANGED' });

    const events = normalizeOrderActivityEvents([lineA, lineB, audit]);

    // Two line records + one envelope, no ORDER record: nothing is guessed.
    expect(events).toHaveLength(3);
    expect(events.map((event) => event.title).sort()).toEqual([
      'Line status: Pending → Confirmed',
      'Line status: Pending → Confirmed',
      'Orders · Order Status Changed',
    ]);
  });

  it('attaches a line-change envelope to the derived order transition when both exist', () => {
    const order = raw({ id: 'order-1', fromStatus: 'PARTIALLY_DELIVERED', toStatus: 'DELIVERED', title: 'Order status: Partially Delivered → Delivered' });
    const line = raw({ id: 'line-1', scope: 'LINE', orderLineId: 'line-1', fromStatus: 'DISPATCHED', toStatus: 'DELIVERED', quantity: 1, title: 'Line status: Dispatched → Delivered' });
    const audit = envelope({ id: 'activity-1', action: 'LINE_STATUS_CHANGED', beforeData: { status: 'PARTIALLY_DELIVERED' }, afterData: { status: 'DELIVERED' } });

    const events = normalizeOrderActivityEvents([order, line, audit]);

    expect(events).toHaveLength(2);
    const orderEvent = events.find((event) => event.title.startsWith('Order status'))!;
    expect(orderEvent.sources).toEqual(['Status history', 'Activity log']);
    const lineEvent = events.find((event) => event.title.startsWith('Line status'))!;
    expect(lineEvent.sources).toEqual(['Status history']);
  });

  it('merges a courier status change with its COURIER_* delivery-log entry', () => {
    const courier = raw({
      id: 'courier-1',
      scope: 'COURIER',
      fromStatus: 'IN_TRANSIT',
      toStatus: 'DELIVERED',
      actorId: null,
      actorName: 'Steadfast',
      isSystem: true,
      title: 'Courier status: In Transit → Delivered',
    });
    const log = raw({
      id: 'delivery-1',
      sourceKind: 'delivery',
      scope: null,
      fromStatus: null,
      toStatus: null,
      actorId: null,
      actorName: 'Steadfast',
      isSystem: true,
      event: 'COURIER_DELIVERED',
      title: 'Courier delivered',
      detail: 'DEMO-123',
    });

    const events = normalizeOrderActivityEvents([courier, log]);

    expect(events).toHaveLength(1);
    expect(events[0]!.title).toBe('Courier status: In Transit → Delivered');
    expect(events[0]!.detail).toBe('DEMO-123');
    expect(events[0]!.sources).toEqual(['Status history', 'Delivery log']);
  });

  it('merges a delivery-log entry into the activity entry with the same event type and transaction', () => {
    const audit = envelope({ id: 'activity-1', action: 'PARCEL_DISPATCHED', title: 'Orders · Parcel Dispatched' });
    const log = raw({
      id: 'delivery-1',
      sourceKind: 'delivery',
      scope: null,
      fromStatus: null,
      toStatus: null,
      event: 'PARCEL_DISPATCHED',
      title: 'Parcel dispatched',
      detail: 'Handed to Steadfast',
    });

    const events = normalizeOrderActivityEvents([audit, log]);

    expect(events).toHaveLength(1);
    expect(events[0]!.title).toBe('Orders · Parcel Dispatched');
    expect(events[0]!.detail).toBe('Handed to Steadfast');
    expect(events[0]!.sources).toEqual(['Activity log', 'Delivery log']);
  });
});

describe('normalizeOrderActivityEvents — genuine events stay', () => {
  it('merges records one transaction wrote milliseconds apart', () => {
    // Audit writers stamp each insert client-side, so the status record and
    // its envelope from the same transaction land a few milliseconds apart.
    const status = raw({ id: 'status-1' });
    const audit = envelope({ id: 'activity-1', createdAt: new Date(AT.getTime() + 10) });

    const events = normalizeOrderActivityEvents([status, audit]);

    expect(events).toHaveLength(1);
    expect(events[0]!.sources).toEqual(['Status history', 'Activity log']);
  });

  it('never merges independent events that merely happen close together', () => {
    // Two status records one millisecond apart — same source, never merged here.
    const first = raw({ id: 'status-1' });
    const second = raw({ id: 'status-2', createdAt: new Date(AT.getTime() + 1) });
    // A delivery-log entry one millisecond after a status record, with no
    // matching event type — independent evidence, stays its own entry.
    const status = raw({ id: 'status-3', scope: 'COURIER', fromStatus: 'BOOKED', toStatus: 'IN_TRANSIT', title: 'Courier status: Booked → In Transit' });
    const log = raw({
      id: 'delivery-1',
      sourceKind: 'delivery',
      scope: null,
      fromStatus: null,
      toStatus: null,
      event: 'CANCEL_WITH_DISPATCHED_LINES',
      title: 'Cancel With Dispatched Lines',
      createdAt: new Date(AT.getTime() + 1),
    });

    const events = normalizeOrderActivityEvents([first, second, status, log]);

    expect(events).toHaveLength(4);
  });

  it('never merges matching records beyond the transaction window', () => {
    // Identical actor, type and transition — but three seconds apart: two
    // separate transactions, two separate events.
    const status = raw({ id: 'status-1' });
    const audit = envelope({ id: 'activity-1', createdAt: new Date(AT.getTime() + 3_000) });

    const events = normalizeOrderActivityEvents([status, audit]);

    expect(events).toHaveLength(2);
  });

  it('never merges the same transition repeated at different times', () => {
    const first = raw({ id: 'status-1', fromStatus: 'CONFIRMED', toStatus: 'ON_HOLD', title: 'Order status: Confirmed → On Hold' });
    const second = raw({
      id: 'status-2',
      fromStatus: 'CONFIRMED',
      toStatus: 'ON_HOLD',
      title: 'Order status: Confirmed → On Hold',
      createdAt: new Date(AT.getTime() + 60_000),
    });

    const events = normalizeOrderActivityEvents([first, second]);

    expect(events).toHaveLength(2);
  });

  it('never merges on similar titles or reasons alone', () => {
    // Same title and same reason, different transaction and different actor.
    const status = raw({ id: 'status-1', reason: 'Awaiting stock' });
    const other = raw({
      id: 'status-2',
      reason: 'Awaiting stock',
      actorId: 'user-2',
      actorName: 'Karim',
      createdAt: new Date(AT.getTime() + 5),
    });

    const events = normalizeOrderActivityEvents([status, other]);

    expect(events).toHaveLength(2);
  });

  it('never merges across different actors in the same millisecond', () => {
    const status = raw({ id: 'status-1' });
    const audit = envelope({ id: 'activity-1', actorId: 'user-2', actorName: 'Karim' });

    const events = normalizeOrderActivityEvents([status, audit]);

    expect(events).toHaveLength(2);
  });

  it('never merges when the transition evidence disagrees', () => {
    const status = raw({ id: 'status-1', fromStatus: 'PENDING', toStatus: 'CONFIRMED' });
    const audit = envelope({ id: 'activity-1', beforeData: { status: 'ON_HOLD' }, afterData: { status: 'CONFIRMED' } });

    const events = normalizeOrderActivityEvents([status, audit]);

    expect(events).toHaveLength(2);
  });

  it('keeps unmatched delivery-log entries as their own events', () => {
    const log = raw({
      id: 'delivery-1',
      sourceKind: 'delivery',
      scope: null,
      fromStatus: null,
      toStatus: null,
      event: 'CANCEL_WITH_DISPATCHED_LINES',
      title: 'Cancel With Dispatched Lines',
      detail: '2 line(s) preserved',
    });

    const events = normalizeOrderActivityEvents([log]);

    expect(events).toHaveLength(1);
    expect(events[0]!.sources).toEqual(['Delivery log']);
    expect(events[0]!.detail).toBe('2 line(s) preserved');
  });

  it('keeps every distinct reason from the merged rows, labelled user or system', () => {
    // One user transaction: the status record and its audit envelope, each
    // carrying its own reason text.
    const status = raw({ id: 'status-1', reason: 'Confirmed by phone' });
    const audit = envelope({ id: 'activity-1', reason: 'Order moved to Confirmed' });

    const events = normalizeOrderActivityEvents([status, audit]);

    expect(events).toHaveLength(1);
    expect(events[0]!.reasons).toEqual([
      { reason: 'Confirmed by phone', isSystem: false },
      { reason: 'Order moved to Confirmed', isSystem: false },
    ]);

    // One system transaction keeps its system reasons labelled as such.
    const systemStatus = raw({ id: 'status-2', actorId: null, actorName: 'System', isSystem: true, reason: 'Derived from line statuses' });
    const systemAudit = envelope({ id: 'activity-2', actorId: null, actorName: 'System', isSystem: true, reason: 'Auto-derived order status' });

    const systemEvents = normalizeOrderActivityEvents([systemStatus, systemAudit]);

    expect(systemEvents).toHaveLength(1);
    expect(systemEvents[0]!.reasons).toEqual([
      { reason: 'Derived from line statuses', isSystem: true },
      { reason: 'Auto-derived order status', isSystem: true },
    ]);
    expect(systemEvents[0]!.isSystem).toBe(true);
  });

  it('orders events stably newest-first with an id tiebreak, without mutating the input', () => {
    const older = raw({ id: 'a', createdAt: new Date(AT.getTime() - 1000) });
    const tieA = raw({ id: 'b', createdAt: new Date(AT.getTime()) });
    const tieB = raw({ id: 'c', createdAt: new Date(AT.getTime()) });
    const input = [older, tieB, tieA];
    const snapshot = input.map((row) => row.id);

    const first = normalizeOrderActivityEvents(input);
    const second = normalizeOrderActivityEvents(input);

    expect(first.map((event) => event.id)).toEqual(['c', 'b', 'a']);
    expect(second.map((event) => event.id)).toEqual(first.map((event) => event.id));
    expect(input.map((row) => row.id)).toEqual(snapshot);
  });
});
