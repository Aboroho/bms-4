import { describe, expect, it } from 'vitest';
import type { OrderListCardRow } from '@/features/orders/application/queries/order-list';
import { buildOrderListCardData } from '@/features/orders/ui/view-models/order-list-card-data';

/**
 * Card date labels: `CR` is always the creation timestamp (`createdAt`) and
 * `DSP` is the DISPATCH timestamp (`dispatchedAt`) — never `packagedAt` or
 * `confirmedAt`. A Packaged order that has not been dispatched yet shows no
 * dispatch date at all, however it was packaged or confirmed.
 */

function row(overrides: Partial<OrderListCardRow> = {}): OrderListCardRow {
  return {
    id: 'order-1',
    code: 'ORD-001',
    channel: 'FACEBOOK',
    status: 'PACKAGED',
    courierStatus: 'BOOKED',
    settlementStatus: 'UNSETTLED',
    customerName: 'Test Buyer',
    customerPhone: '01712345678',
    customerAltPhone: null,
    collectable: null,
    collections: [],
    createdByName: 'Tester',
    orderDate: new Date('2026-12-10T06:00:00.000Z'),
    holdUntil: null,
    createdAt: new Date('2026-12-10T06:00:00.000Z'),
    labels: [],
    dispatchedAt: null,
    confirmedAt: new Date('2026-12-11T06:00:00.000Z'),
    packagedAt: new Date('2026-12-18T06:00:00.000Z'),
    isExchange: false,
    originalOrderId: null,
    attentionNeeded: false,
    courierSyncStatus: 'IDLE',
    consignment: null,
    deliveryAddress: '12 Test Road',
    deliveryDistrict: 'Bogura',
    deliveryUpazila: 'Sadar',
    store: { id: 'store-1', name: 'Test Store' },
    lines: [],
    exchangeLinks: [],
    exchangeLinksAsNew: [],
    preOrderAvailability: null,
    ...overrides,
  } as unknown as OrderListCardRow;
}

describe('order list card dates (CR / DSP)', () => {
  it('shows no dispatch date for a Packaged order that has not dispatched, despite packagedAt/confirmedAt', () => {
    const data = buildOrderListCardData(row(), true, []);
    expect(data.dispatchedAtLabel).toBeNull();
  });

  it('shows no dispatch date for a legacy Packaged row without packagedAt either', () => {
    const data = buildOrderListCardData(row({ packagedAt: null }), true, []);
    expect(data.dispatchedAtLabel).toBeNull();
  });

  it('shows dispatchedAt — and only dispatchedAt — once the order has dispatched', () => {
    const data = buildOrderListCardData(
      row({ dispatchedAt: new Date('2026-12-19T06:00:00.000Z') }),
      true,
      [],
    );
    expect(data.dispatchedAtLabel).toBe('19 Dec 2026');
  });

  it('shows no dispatch date for other undispatched statuses', () => {
    const data = buildOrderListCardData(row({ status: 'READY_TO_DISPATCH' }), true, []);
    expect(data.dispatchedAtLabel).toBeNull();
  });

  it('labels CR from createdAt, never from the order (business) date', () => {
    const data = buildOrderListCardData(row(), true, []);
    // createdAt 2026-12-10T06:00Z; orderDate is the same fixture day here, so
    // move createdAt and prove the label follows it.
    const moved = buildOrderListCardData(row({ createdAt: new Date('2026-12-09T06:00:00.000Z') }), true, []);
    expect(moved.createdAtLabel).not.toBe(data.createdAtLabel);
    expect(data.createdAtLabel).toContain('2026');
  });
});
