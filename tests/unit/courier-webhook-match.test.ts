import { describe, expect, it } from 'vitest';
import { courierWebhookMatchKey } from '@/features/courier/webhook-match';
import { isCourierWebhookOutOfOrder } from '@/features/courier/webhook-freshness';

describe('courier webhook identity and freshness', () => {
  it('uses the consignment ID as the sole preferred key when supplied', () => {
    expect(courierWebhookMatchKey({
      consignmentId: ' CID-88 ',
      invoice: 'ORD-OTHER',
      trackingCode: 'TRACK-OTHER',
    })).toEqual({ kind: 'consignmentId', value: 'CID-88' });
  });

  it('falls back to tracking code and then invoice only when stronger identifiers are absent', () => {
    expect(courierWebhookMatchKey({ consignmentId: null, trackingCode: ' TRK-1 ', invoice: 'ORD-1' }))
      .toEqual({ kind: 'trackingCode', value: 'TRK-1' });
    expect(courierWebhookMatchKey({ consignmentId: null, trackingCode: null, invoice: ' ORD-1 ' }))
      .toEqual({ kind: 'invoice', value: 'ORD-1' });
    expect(courierWebhookMatchKey({ consignmentId: ' ', trackingCode: null, invoice: null })).toBeNull();
  });

  it('rejects older events and equal-time conflicting statuses but accepts a newer event', () => {
    const base = {
      incomingAt: new Date('2026-12-13T10:00:00.000Z'),
      latestAt: new Date('2026-12-13T10:01:00.000Z'),
      incomingStatus: 'delivered',
      latestStatus: 'in_transit',
      currentCourierStatus: 'IN_TRANSIT',
      nextCourierStatus: 'DELIVERED',
    };
    expect(isCourierWebhookOutOfOrder(base)).toBe(true);
    expect(isCourierWebhookOutOfOrder({ ...base, incomingAt: new Date('2026-12-13T10:02:00.000Z') })).toBe(false);
    expect(isCourierWebhookOutOfOrder({
      ...base,
      incomingAt: new Date('2026-12-13T10:01:00.000Z'),
    })).toBe(true);
  });

  it('holds an undated delivered/returned correction for review', () => {
    expect(isCourierWebhookOutOfOrder({
      incomingAt: null,
      latestAt: null,
      incomingStatus: 'returned',
      latestStatus: 'delivered',
      currentCourierStatus: 'DELIVERED',
      nextCourierStatus: 'RETURNED',
    })).toBe(true);
  });
});
