import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { Tabs } from '@/components/ui/tabs';
import { OrderDetailActivityTab } from '@/features/orders/ui/components/order-detail-activity-tab';
import type { OrderDetailTabProps } from '@/features/orders/ui/components/order-detail-tab-props';
import { collapseDuplicateStatusEvents, type StatusHistoryEventLike } from '@/features/orders/domain/activity-dedup';
import { normalizeOrderActivityEvents, type RawActivityEvent } from '@/features/orders/domain/activity-events';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

afterEach(() => cleanup());

/**
 * The reported bug: one logical status event persisted twice — the staff
 * member's row ("Status history") next to its system-stamped twin ("Status
 * history · System") — displayed the same activity twice. These tests build the
 * exact reported pair, run it through the same collapse the order detail read
 * model applies, and assert on what the Activity history actually renders.
 */

let nextId = 0;
type HistoryFixture = StatusHistoryEventLike & { reason: string | null; note: string | null };
function historyEvent(overrides: Partial<HistoryFixture> = {}): HistoryFixture {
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
    reason: 'Confirmed by phone',
    note: null,
    ...overrides,
  };
}

const humanize = (status: string) =>
  status.replaceAll('_', ' ').toLowerCase().replace(/(^|\s)\S/g, (char) => char.toUpperCase());

/** The same normalization + deduplication pipeline the order detail read model applies. */
function relatedActivityFrom(events: HistoryFixture[], extra: RawActivityEvent[] = []) {
  const raw: RawActivityEvent[] = [
    ...collapseDuplicateStatusEvents(events).map((entry): RawActivityEvent => ({
      id: `status:${entry.id}`,
      sourceKind: 'status' as const,
      createdAt: new Date(entry.createdAt),
      actorId: entry.actorId ?? null,
      actorName: entry.actorName,
      isSystem: entry.isSystem,
      scope: entry.scope,
      orderLineId: entry.orderLineId,
      fromStatus: entry.fromStatus,
      toStatus: entry.toStatus,
      quantity: entry.quantity,
      title: `${entry.scope === 'ORDER' ? 'Order' : humanize(entry.scope)} status${entry.fromStatus ? `: ${humanize(entry.fromStatus)} → ${humanize(entry.toStatus)}` : `: ${humanize(entry.toStatus)}`}`,
      detail: entry.orderLineId ? `${entry.quantity ?? '—'} unit(s) · LINE-SKU` : null,
      reason: entry.reason ?? null,
      reference: null,
      beforeData: null,
      afterData: null,
    })),
    ...extra,
  ];
  return normalizeOrderActivityEvents(raw);
}

function renderActivity(relatedActivity: ReturnType<typeof relatedActivityFrom>) {
  const props = {
    order: {
      status: 'CONFIRMED',
      orderDate: null,
      createdAt: new Date('2026-02-01T09:00:00.000Z'),
      confirmedAt: new Date('2026-02-01T10:00:00.000Z'),
      packagedAt: null,
      dispatchedAt: null,
      deliveredAt: null,
      cancelledAt: null,
    },
    relatedActivity,
  } as unknown as OrderDetailTabProps;
  return render(
    <Tabs value="related-activity">
      <OrderDetailActivityTab {...props} />
    </Tabs>,
  );
}

function activityHistoryCard(): HTMLElement {
  return screen.getByText('Activity history').closest('div')!.parentElement!.parentElement as HTMLElement;
}

describe('order detail activity history', () => {
  it('shows the reported duplicate pair once, attributed to the staff member', () => {
    const userRow = historyEvent({ id: 'user-row', isSystem: false });
    const systemTwin = historyEvent({ id: 'system-twin', isSystem: true });

    renderActivity(relatedActivityFrom([userRow, systemTwin]));

    const card = activityHistoryCard();
    const rows = within(card).getAllByText(/Order status: Pending → Confirmed/);
    expect(rows).toHaveLength(1);
    // Exactly one badge, and it is the plain "Status history" one — no
    // "Status history · System" twin anywhere.
    expect(within(card).getAllByText('Status history')).toHaveLength(1);
    expect(within(card).queryByText('Status history · System')).not.toBeInTheDocument();
    // The surviving record keeps the actor and the reason.
    expect(within(card).getByText(/Rahim/)).toBeInTheDocument();
    expect(within(card).getByText(/Confirmed by phone/)).toBeInTheDocument();
  });

  it('keeps legitimate system events visible with their System badge', () => {
    const systemOnly = historyEvent({
      id: 'system-only',
      isSystem: true,
      actorId: null,
      actorName: 'System',
      fromStatus: 'CONFIRMED',
      toStatus: 'READY_TO_DISPATCH',
      reason: null,
    });

    renderActivity(relatedActivityFrom([systemOnly]));

    const card = activityHistoryCard();
    expect(within(card).getByText('Status history · System')).toBeInTheDocument();
    expect(within(card).getByText('Order status: Confirmed → Ready To Dispatch')).toBeInTheDocument();
  });

  it('keeps legitimate repeated transitions separate', () => {
    const first = historyEvent({ id: 'first', fromStatus: 'CONFIRMED', toStatus: 'ON_HOLD', reason: 'Awaiting stock', createdAt: new Date('2026-02-01T10:00:00.000Z') });
    const second = historyEvent({ id: 'second', fromStatus: 'CONFIRMED', toStatus: 'ON_HOLD', reason: 'Awaiting stock', createdAt: new Date('2026-02-03T10:00:00.000Z') });

    renderActivity(relatedActivityFrom([first, second]));

    const card = activityHistoryCard();
    expect(within(card).getAllByText('Order status: Confirmed → On Hold')).toHaveLength(2);
  });

  it('preserves distinct line-level transitions beside the order-level record', () => {
    const orderRow = historyEvent({ id: 'order-row', scope: 'ORDER' });
    const lineA = historyEvent({ id: 'line-a', scope: 'LINE', orderLineId: 'line-a', quantity: 1 });
    const lineB = historyEvent({ id: 'line-b', scope: 'LINE', orderLineId: 'line-b', quantity: 1 });

    renderActivity(relatedActivityFrom([orderRow, lineA, lineB]));

    const card = activityHistoryCard();
    // The order-level record and each line-level transition stay separate rows.
    expect(within(card).getAllByText('Order status: Pending → Confirmed')).toHaveLength(1);
    expect(within(card).getAllByText('Line status: Pending → Confirmed')).toHaveLength(2);
    expect(within(card).getAllByText(/unit\(s\) · LINE-SKU/)).toHaveLength(2);
  });

  it('preserves courier and delivery-log entries untouched', () => {
    const courier = historyEvent({ id: 'courier-row', scope: 'COURIER', fromStatus: 'IN_TRANSIT', toStatus: 'DELIVERED', isSystem: true, actorId: null, actorName: 'Steadfast', reason: null });
    const booked: RawActivityEvent = {
      id: 'delivery:1',
      sourceKind: 'delivery',
      createdAt: new Date('2026-02-02T10:00:00.000Z'),
      actorId: 'user-1',
      actorName: 'Rahim',
      isSystem: false,
      event: 'COURIER_BOOKED',
      title: 'Courier booked',
      detail: 'DEMO-123',
      reason: null,
      reference: null,
      beforeData: null,
      afterData: null,
    };

    renderActivity(relatedActivityFrom([courier], [booked]));

    const card = activityHistoryCard();
    expect(within(card).getByText('Status history · System')).toBeInTheDocument();
    expect(within(card).getByText('Delivery log')).toBeInTheDocument();
    expect(within(card).getByText('Courier booked')).toBeInTheDocument();
  });

  it('never hides every system record — a mixed list keeps both kinds', () => {
    const userRow = historyEvent({ id: 'user-row', isSystem: false });
    const systemRow = historyEvent({
      id: 'system-row',
      scope: 'COURIER',
      fromStatus: 'NOT_BOOKED',
      toStatus: 'BOOKED',
      isSystem: true,
      actorId: null,
      actorName: 'Steadfast',
      reason: null,
      createdAt: new Date('2026-02-02T10:00:00.000Z'),
    });

    renderActivity(relatedActivityFrom([userRow, systemRow]));

    const card = activityHistoryCard();
    expect(within(card).getByText('Status history')).toBeInTheDocument();
    expect(within(card).getByText('Status history · System')).toBeInTheDocument();
  });

  it('merges a cross-source duplicate into one entry carrying both sources', () => {
    // One logical order status change, written to Status history AND as the
    // ORDER_STATUS_CHANGED audit envelope in the same transaction.
    const at = new Date('2026-02-05T10:00:00.000Z');
    const statusRow = historyEvent({ id: 'order-row', createdAt: at });
    const envelope: RawActivityEvent = {
      id: 'activity:env-1',
      sourceKind: 'activity',
      createdAt: new Date(at.getTime()),
      actorId: 'user-1',
      actorName: 'Rahim',
      isSystem: false,
      module: 'orders',
      action: 'ORDER_STATUS_CHANGED',
      title: 'Orders · Order Status Changed',
      detail: null,
      reason: null,
      reference: 'ORD-1',
      beforeData: { status: 'PENDING' },
      afterData: { status: 'CONFIRMED' },
    };

    renderActivity(relatedActivityFrom([statusRow], [envelope]));

    const card = activityHistoryCard();
    // The same transition renders once, and the single entry carries evidence
    // from both sources plus the audit before/after and reference.
    expect(within(card).getAllByText(/Order status: Pending → Confirmed/)).toHaveLength(1);
    expect(within(card).queryByText('Orders · Order Status Changed')).not.toBeInTheDocument();
    expect(within(card).getByText('Status history + Activity log')).toBeInTheDocument();
    expect(within(card).getByText(/Reference:/)).toBeInTheDocument();
    expect(within(card).getByText('Before')).toBeInTheDocument();
    expect(within(card).getByText('After')).toBeInTheDocument();
  });

  it('keeps user and system reasons visible on one merged entry', () => {
    const at = new Date('2026-02-06T10:00:00.000Z');
    const statusRow = historyEvent({ id: 'order-row', createdAt: at, reason: 'Confirmed by phone' });
    const envelope: RawActivityEvent = {
      id: 'activity:env-2',
      sourceKind: 'activity',
      createdAt: new Date(at.getTime()),
      actorId: 'user-1',
      actorName: 'Rahim',
      isSystem: true,
      module: 'orders',
      action: 'ORDER_STATUS_CHANGED',
      title: 'Orders · Order Status Changed',
      detail: null,
      reason: 'Auto-derived order status',
      reference: null,
      beforeData: { status: 'PENDING' },
      afterData: { status: 'CONFIRMED' },
    };

    renderActivity(relatedActivityFrom([statusRow], [envelope]));

    const card = activityHistoryCard();
    expect(within(card).getByText(/Confirmed by phone/)).toBeInTheDocument();
    expect(within(card).getByText(/Auto-derived order status \(system\)/)).toBeInTheDocument();
  });
});
