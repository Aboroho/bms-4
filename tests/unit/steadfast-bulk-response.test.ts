import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { steadfastProvider } from '@/integrations/courier/steadfast';
import type { CourierBookingRequest, CourierCredentials } from '@/integrations/courier/types';

const credentials: CourierCredentials = {
  apiKey: 'api-secret-123',
  secretKey: 'secret-key-456',
  webhookSecret: 'hook-token-789',
  baseUrl: 'https://steadfast.example/api/v1',
  paymentApiPath: null,
};

const booking = (orderCode: string): CourierBookingRequest => ({
  orderId: `order-${orderCode}`,
  orderCode,
  recipientName: 'Test Receiver',
  recipientPhone: '01712345678',
  recipientAddress: '14 Courier Lane, Bogura',
  codAmount: '500.00',
  note: null,
  alternativePhone: null,
  itemDescription: 'Item',
  totalLot: 1,
  deliveryType: 0,
  exchange: false,
});

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn());
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Steadfast bulk booking response handling', () => {
  it('uses the bulk endpoint even for one parcel and rejects non-OK HTTP statuses', async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValueOnce(jsonResponse({
      data: [{ consignment_id: 7, tracking_code: 'TRK-7', invoice: 'ORD-C-2', delivery_status: 'in_review' }],
    }));
    const single = await steadfastProvider.bookBulk!(credentials, [booking('ORD-C-2')]);
    const [url] = fetchMock.mock.calls[0]!;
    expect(String(url)).toContain('/create_order/bulk-order/extended');
    expect(single).toHaveLength(1);
    expect(single[0]).toMatchObject({ invoice: 'ORD-C-2', success: true, outcome: 'SUCCEEDED' });
    expect(single[0]?.booking?.consignmentId).toBe('7');

    fetchMock.mockResolvedValueOnce(jsonResponse({ message: 'Validation failed' }, 422));
    await expect(steadfastProvider.bookBulk!(credentials, [booking('ORD-C-1')]))
      .rejects.toThrow(/rejected one or more fields/);
  });

  it('matches results by stable invoice even when rows arrive out of order', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({
      data: [
        { consignment_id: 3, tracking_code: 'TRK-3', invoice: 'ORD-C-3', delivery_status: 'in_review' },
        { status: 'error', invoice: 'ORD-C-2', message: 'Invalid phone' },
        { consignment_id: 1, tracking_code: 'TRK-1', invoice: 'ORD-C-1', delivery_status: 'in_review' },
      ],
    }));
    const results = await steadfastProvider.bookBulk!(credentials, [
      booking('ORD-C-1'), booking('ORD-C-2'), booking('ORD-C-3'),
    ]);
    // Results stay in submission order, each carrying its own invoice/outcome.
    expect(results.map((r) => [r.invoice, r.outcome])).toEqual([
      ['ORD-C-1', 'SUCCEEDED'],
      ['ORD-C-2', 'FAILED'],
      ['ORD-C-3', 'SUCCEEDED'],
    ]);
    expect(results[0]?.booking?.consignmentId).toBe('1');
    expect(results[2]?.booking?.consignmentId).toBe('3');
    expect(results[1]?.message).toContain('Invalid phone');
  });

  it('returns UNKNOWN for missing or duplicate rows instead of guessing by index', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({
      data: [
        { consignment_id: 1, tracking_code: 'TRK-1', invoice: 'ORD-C-1', delivery_status: 'in_review' },
        { consignment_id: 9, tracking_code: 'TRK-9', invoice: 'ORD-C-1', delivery_status: 'in_review' },
        { consignment_id: 5, tracking_code: 'TRK-5', invoice: 'ORD-C-9', delivery_status: 'in_review' },
      ],
    }));
    const results = await steadfastProvider.bookBulk!(credentials, [
      booking('ORD-C-1'), booking('ORD-C-2'),
    ]);
    // ORD-C-1 appears twice → ambiguous → UNKNOWN; ORD-C-2 has no row → UNKNOWN.
    expect(results.map((r) => r.outcome)).toEqual(['UNKNOWN', 'UNKNOWN']);
    expect(results.every((r) => r.success === false)).toBe(true);
  });

  it('returns UNKNOWN when a reported success lacks booking identifiers', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({
      data: [{ status: 'success', invoice: 'ORD-C-1' }],
    }));
    const results = await steadfastProvider.bookBulk!(credentials, [booking('ORD-C-1')]);
    expect(results[0]?.outcome).toBe('UNKNOWN');
    expect(results[0]?.success).toBe(false);
  });
});
