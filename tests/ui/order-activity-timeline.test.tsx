import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';

import { OrderActivityTimeline, type ActivityTimelineEntry } from '@/features/orders/ui/components//order-activity-timeline';

afterEach(() => cleanup());

const entries: ActivityTimelineEntry[] = [
  {
    id: 'courier-2',
    kind: 'courier',
    fromStatus: 'IN_TRANSIT',
    toStatus: 'DELIVERED',
    fromLabel: 'In transit',
    toLabel: 'Delivered',
    reason: null,
    actorName: 'Steadfast',
    source: 'Steadfast · Webhook',
    isSystem: true,
    createdAt: new Date('2026-01-06T10:00:00.000Z'),
  },
  {
    id: 'order-2',
    kind: 'order',
    fromStatus: 'CONFIRMED',
    toStatus: 'READY_TO_DISPATCH',
    fromLabel: 'Confirmed',
    toLabel: 'Ready to dispatch',
    reason: 'Packed and handed over',
    actorName: 'Rahim',
    source: 'Rahim',
    isSystem: false,
    createdAt: new Date('2026-01-05T10:00:00.000Z'),
  },
  {
    id: 'order-1',
    kind: 'order',
    fromStatus: null,
    toStatus: 'PENDING',
    fromLabel: null,
    toLabel: 'Pending',
    reason: 'In-store sale',
    actorName: null,
    source: 'System',
    isSystem: true,
    createdAt: new Date('2026-01-01T10:00:00.000Z'),
  },
];

describe('order activity timeline', () => {
  it('combines order and courier events newest first with a visible source', () => {
    render(<OrderActivityTimeline entries={entries} />);

    const rows = within(screen.getByRole('list')).getAllByRole('listitem');
    expect(rows).toHaveLength(3);
    expect(rows.map((row) => row.getAttribute('data-activity-kind'))).toEqual(['courier', 'order', 'order']);

    expect(rows[0]!.textContent).toContain('Courier');
    expect(rows[0]!.textContent).toContain('In transit');
    expect(rows[0]!.textContent).toContain('Delivered');
    expect(rows[0]!.textContent).toContain('Steadfast · Webhook');

    expect(rows[1]!.textContent).toContain('Confirmed');
    expect(rows[1]!.textContent).toContain('Ready to dispatch');
    expect(rows[1]!.textContent).toContain('Packed and handed over');
    expect(rows[1]!.textContent).toContain('Rahim');
  });

  it('never invents a previous status for the first recorded event', () => {
    render(<OrderActivityTimeline entries={[entries[2]!]} />);

    const row = within(screen.getByRole('list')).getByRole('listitem');
    expect(row.textContent).toContain('Pending');
    expect(row.textContent).toContain('System');
    // Exactly two badges: the kind chip and the new status — no invented
    // previous-status badge and no arrow.
    expect(row.querySelectorAll('.rounded-full')).toHaveLength(2);
  });

  it('explains an empty timeline instead of restating the current status', () => {
    render(<OrderActivityTimeline entries={[]} />);
    expect(screen.getByText(/No status change has been recorded/)).toBeInTheDocument();
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
  });

  it('keeps the whole status transition on one never-wrapping line, separate from the tag row', () => {
    render(<OrderActivityTimeline entries={[entries[1]!]} />);

    const row = within(screen.getByRole('list')).getByRole('listitem');
    // The transition reads as one unit on one visual line: nowrap inside its
    // own contained overflow, never wrapping between the badges and the arrow.
    const transition = row.querySelector('[data-activity-transition-row]') as HTMLElement;
    expect(transition).toBeTruthy();
    expect(transition.className).toContain('whitespace-nowrap');
    expect(transition.className).toContain('w-max');
    const overflowContainer = transition.parentElement as HTMLElement;
    expect(overflowContainer.className).toContain('overflow-x-auto');
    expect(row.getAttribute('data-activity-transition')).toBe('Confirmed → Ready to dispatch');

    // Tag row and transition row are separate elements; the transition never
    // shares a wrapping flex with the tag chip or metadata.
    const tagRow = row.firstElementChild as HTMLElement;
    expect(tagRow.textContent).toContain('Order');
    expect(tagRow.querySelector('svg')).toBeNull();
    expect(transition.parentElement).not.toBe(tagRow);

    // Supporting information (source/time and reason) is kept.
    expect(row.textContent).toContain('Rahim');
    expect(row.textContent).toContain('Packed and handed over');
  });

  it('no longer carries the removed helper prose', () => {
    render(<OrderActivityTimeline entries={entries} />);
    expect(screen.queryByText(/Order status changes and courier updates/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Quantity outcomes stay in Return/)).not.toBeInTheDocument();
  });
});

describe('order activity timeline — legitimate events stay', () => {
  it('keeps legitimate system events on the timeline, attributed to System', () => {
    render(<OrderActivityTimeline entries={entries} />);

    // The system-recorded order creation and the courier webhook update are
    // both present — the timeline never drops isSystem rows.
    expect(screen.getAllByRole('listitem')).toHaveLength(3);
    expect(screen.getByText(/System · /)).toBeInTheDocument();
    expect(screen.getByText(/Steadfast · Webhook · /)).toBeInTheDocument();
  });

  it('keeps repeated order-level transitions at different times as separate rows', () => {
    const repeated: ActivityTimelineEntry[] = [
      {
        id: 'hold-2',
        kind: 'order',
        fromStatus: 'CONFIRMED',
        toStatus: 'ON_HOLD',
        fromLabel: 'Confirmed',
        toLabel: 'On hold',
        reason: 'Awaiting stock',
        actorName: 'Rahim',
        source: 'Rahim',
        isSystem: false,
        createdAt: new Date('2026-02-03T10:00:00.000Z'),
      },
      {
        id: 'hold-1',
        kind: 'order',
        fromStatus: 'CONFIRMED',
        toStatus: 'ON_HOLD',
        fromLabel: 'Confirmed',
        toLabel: 'On hold',
        reason: 'Awaiting stock',
        actorName: 'Rahim',
        source: 'Rahim',
        isSystem: false,
        createdAt: new Date('2026-02-01T10:00:00.000Z'),
      },
    ];
    render(<OrderActivityTimeline entries={repeated} />);

    const rows = within(screen.getByRole('list')).getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => row.getAttribute('data-activity-transition') === 'Confirmed → On hold')).toBe(true);
  });
});
