import { describe, expect, it } from 'vitest';
import type { OrderListCardRow } from '@/features/orders/application/queries/order-list';
import { buildOrderListCardData } from '@/features/orders/ui/view-models/order-list-card-data';

/**
 * §12: a Packaged order's primary card date is the Ready Parcel packaging
 * moment (`packagedAt`), with `confirmedAt` retained only as the legacy
 * fallback for rows packaged before `packagedAt` was recorded. An actual
 * dispatch timestamp always wins over both.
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

describe('order list card primary date (§12)', () => {
  it('uses packagedAt for a Packaged order instead of confirmedAt', () => {
    const data = buildOrderListCardData(row(), true, []);
    expect(data.dispatchedAtLabel).toBe('18 Dec 2026');
  });

  it('falls back to confirmedAt only for a legacy Packaged row without packagedAt', () => {
    const data = buildOrderListCardData(row({ packagedAt: null }), true, []);
    expect(data.dispatchedAtLabel).toBe('11 Dec 2026');
  });

  it('prefers an actual dispatchedAt over packagedAt', () => {
    const data = buildOrderListCardData(
      row({ dispatchedAt: new Date('2026-12-19T06:00:00.000Z') }),
      true,
      [],
    );
    expect(data.dispatchedAtLabel).toBe('19 Dec 2026');
  });

  it('shows no primary dispatch/packaged date for other undispatched statuses', () => {
    const data = buildOrderListCardData(row({ status: 'READY_TO_DISPATCH' }), true, []);
    expect(data.dispatchedAtLabel).toBeNull();
  });
});
