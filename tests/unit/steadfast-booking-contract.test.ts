import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CourierIntegrationError, steadfastProvider } from '@/integrations/courier/steadfast';
import { steadfastDeliveryType } from '@/integrations/courier/steadfast-booking';
import type { CourierBookingRequest, CourierCredentials } from '@/integrations/courier/types';

/*
 * Steadfast booking contract (§§3-6 of the implementation spec): request
 * construction/validation against mocked HTTP, single-response parsing and
 * error semantics, and bulk response handling. No live credentials involved.
 */

const credentials: CourierCredentials = {
  apiKey: 'api-secret-123',
  secretKey: 'secret-key-456',
  webhookSecret: 'hook-token-789',
  baseUrl: 'https://steadfast.example/api/v1',
  paymentApiPath: null,
};

const pointDeliveryCredentials: CourierCredentials = {
  ...credentials,
  fields: { defaultDeliveryType: '1' },
};

const booking = (overrides: Partial<CourierBookingRequest> = {}): CourierBookingRequest => ({
  orderId: 'order-1',
  orderCode: 'ORD-10231',
  recipientName: 'Jahid Hasan',
  recipientPhone: '01712345678',
  recipientAddress: 'House 17/1, Road 3/A, Dhanmondi, Dhaka-1209',
  codAmount: '1060.00',
  note: 'Call first',
  alternativePhone: null,
  recipientEmail: null,
  itemDescription: 'Leather bag × 1',
  totalLot: 1,
  exchange: false,
  ...overrides,
});

const successBody = {
  status: 200,
  message: 'Consignment has been created successfully.',
  consignment: {
    consignment_id: 1424107,
    invoice: 'ORD-10231',
    tracking_code: '15BAEB8A',
    tracking_link: 'https://steadfast.com.bd/tl/a1b2c3d4',
    recipient_name: 'Jahid Hasan',
    recipient_phone: '01712345678',
    cod_amount: 1060,
    status: 'in_review',
    exchange: false,
    created_at: '2026-09-20T07:05:31.000000Z',
    updated_at: '2026-09-20T07:05:31.000000Z',
  },
};

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const sentBody = (call: number) => JSON.parse(String(vi.mocked(fetch).mock.calls[call]?.[1]?.body)) as Record<string, unknown>;

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn());
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Steadfast single booking request construction', () => {
  it('posts to /create_order with the documented authenticated JSON headers', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse(successBody));
    await steadfastProvider.book!(credentials, booking());
    const [url, init] = vi.mocked(fetch).mock.calls[0]!;
    expect(url).toBe('https://steadfast.example/api/v1/create_order');
    expect(init?.method).toBe('POST');
    const headers = new Headers(init?.headers);
    expect(headers.get('Api-Key')).toBe('api-secret-123');
    expect(headers.get('Secret-Key')).toBe('secret-key-456');
    expect(headers.get('Content-Type')).toBe('application/json');
    expect(headers.get('Accept')).toBe('application/json');
  });

  it('maps fields exactly and omits absent optional values instead of sending blanks', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse(successBody));
    await steadfastProvider.book!(credentials, booking({ note: '  ', alternativePhone: null, recipientEmail: null, itemDescription: undefined, totalLot: undefined }));
    expect(sentBody(0)).toEqual({
      invoice: 'ORD-10231',
      recipient_name: 'Jahid Hasan',
      recipient_phone: '01712345678',
      recipient_address: 'House 17/1, Road 3/A, Dhanmondi, Dhaka-1209',
      cod_amount: 1060,
      delivery_type: 0,
      exchange: false,
    });
  });

  it('serializes Bangladeshi phones to the 11-digit national form', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse(successBody));
    await steadfastProvider.book!(credentials, booking({
      recipientPhone: '+8801712345678',
      alternativePhone: '8801812345678',
    }));
    const body = sentBody(0);
    expect(body.recipient_phone).toBe('01712345678');
    expect(body.alternative_phone).toBe('01812345678');
    expect(body.note).toBe('Call first');
  });

  it('sends exchange per order and the documented delivery_type values', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse(successBody));
    await steadfastProvider.book!(pointDeliveryCredentials, booking({ exchange: true }));
    expect(sentBody(0)).toMatchObject({ exchange: true, delivery_type: 1 });
  });

  it('prefers an explicit delivery type over the account setting, and falls back safely', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse(successBody));
    await steadfastProvider.book!(pointDeliveryCredentials, booking({ deliveryType: 0 }));
    expect(sentBody(0).delivery_type).toBe(0);

    // Unknown stored values can never leak into a payload.
    expect(steadfastDeliveryType({ ...credentials, fields: { defaultDeliveryType: '9' } })).toBe(0);
    expect(steadfastDeliveryType({ ...credentials, fields: { defaultDeliveryType: 'point' } })).toBe(0);
    expect(steadfastDeliveryType(credentials)).toBe(0);
    expect(steadfastDeliveryType(pointDeliveryCredentials)).toBe(1);
    expect(steadfastDeliveryType(null, 1)).toBe(1);
  });

  it('rejects invalid payloads before any HTTP request', async () => {
    const invalid: Array<[string, Partial<CourierBookingRequest>]> = [
      ['invoice with spaces', { orderCode: 'ORD 10231' }],
      ['invoice over 100 chars', { orderCode: `ORD-${'x'.repeat(120)}` }],
      ['blank recipient name', { recipientName: '   ' }],
      ['recipient name over 100 chars', { recipientName: 'n'.repeat(101) }],
      ['phone with 10 digits', { recipientPhone: '0171234567' }],
      ['phone not starting 01', { recipientPhone: '02712345678' }],
      ['phone in international form that stays invalid', { recipientPhone: '+8802712345678' }],
      ['blank address', { recipientAddress: '' }],
      ['address over 490 chars', { recipientAddress: 'a'.repeat(491) }],
      ['note over 480 chars', { note: 'n'.repeat(481) }],
      ['invalid alternative phone', { alternativePhone: '12345' }],
      ['malformed email', { recipientEmail: 'not-an-email' }],
      ['email over 191 chars', { recipientEmail: `${'a'.repeat(180)}@example.com` }],
      ['item description over 255 chars', { itemDescription: 'i'.repeat(256) }],
      ['total_lot zero', { totalLot: 0 }],
      ['total_lot fractional', { totalLot: 1.5 }],
      ['negative COD', { codAmount: '-1.00' }],
      ['non-numeric COD', { codAmount: 'abc' }],
      ['blank COD', { codAmount: '' }],
      ['COD above the 1,000,000 ceiling', { codAmount: '1000000.01' }],
    ];
    for (const [label, overrides] of invalid) {
      vi.mocked(fetch).mockClear();
      await expect(steadfastProvider.book!(credentials, booking(overrides)), label).rejects.toBeInstanceOf(CourierIntegrationError);
      expect(vi.mocked(fetch), label).not.toHaveBeenCalled();
    }
  });

  it('accepts the COD boundaries 0 and 1,000,000', async () => {
    // Fresh Response per call: a body stream can only be read once.
    vi.mocked(fetch).mockImplementation(() => Promise.resolve(jsonResponse(successBody)));
    await steadfastProvider.book!(credentials, booking({ codAmount: '0' }));
    expect(sentBody(0).cod_amount).toBe(0);
    await steadfastProvider.book!(credentials, booking({ codAmount: '1000000.00' }));
    expect(sentBody(1).cod_amount).toBe(1000000);
  });
});

describe('Steadfast single booking response handling', () => {
  it('parses the nested consignment, maps in_review to booked and retains the raw status', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse(successBody));
    const result = await steadfastProvider.book!(credentials, booking());
    expect(result).toMatchObject({
      consignmentId: '1424107',
      invoice: 'ORD-10231',
      trackingCode: '15BAEB8A',
      trackingUrl: 'https://steadfast.com.bd/tl/a1b2c3d4',
      status: 'booked',
      rawStatus: 'in_review',
    });
  });

  it('captures a service alert without failing the booking', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({
      ...successBody,
      consignment: { ...successBody.consignment, service_alert: { message: 'Dhaka hub congestion expected', estimated_delay: '1-2 days' } },
    }));
    const result = await steadfastProvider.book!(credentials, booking());
    expect(result.serviceAlert).toMatchObject({ message: 'Dhaka hub congestion expected', estimated_delay: '1-2 days' });
    expect(result.consignmentId).toBe('1424107');
  });

  it('maps field validation errors to booking fields with the provider messages', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({
      status: 400,
      errors: { recipient_phone: ['The recipient phone format is invalid.'] },
    }, 400));
    const error = await steadfastProvider.book!(credentials, booking()).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(CourierIntegrationError);
    const failure = error as CourierIntegrationError;
    expect(failure.fieldErrors).toEqual({ recipient_phone: ['The recipient phone format is invalid.'] });
    expect(failure.retryable).toBe(false);
    expect(failure.code).toBeNull();
  });

  it('preserves SERVICE_TEMPORARILY_SUSPENDED as a definitive failure with the provider message', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({
      status: 400,
      code: 'SERVICE_TEMPORARILY_SUSPENDED',
      message: 'Service to this destination is temporarily suspended.',
      errors: { recipient_address: ['Service to this destination is temporarily suspended.'] },
    }, 400));
    const error = await steadfastProvider.book!(credentials, booking()).catch((caught: unknown) => caught) as CourierIntegrationError;
    expect(error).toBeInstanceOf(CourierIntegrationError);
    expect(error.code).toBe('SERVICE_TEMPORARILY_SUSPENDED');
    expect(error.message).toBe('Service to this destination is temporarily suspended.');
    expect(error.retryable).toBe(false);
  });

  it('classifies SERVICE_AVAILABILITY_UNAVAILABLE as retryable with the provider message', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({
      status: 400,
      code: 'SERVICE_AVAILABILITY_UNAVAILABLE',
      message: 'We could not verify delivery availability right now. Please try again shortly.',
    }, 400));
    const error = await steadfastProvider.book!(credentials, booking()).catch((caught: unknown) => caught) as CourierIntegrationError;
    expect(error.code).toBe('SERVICE_AVAILABILITY_UNAVAILABLE');
    expect(error.message).toContain('try again shortly');
    expect(error.retryable).toBe(true);
  });

  it('marks network failures retryable with no HTTP status (ambiguous upstream)', async () => {
    vi.mocked(fetch).mockRejectedValueOnce(new Error('socket hang up'));
    const error = await steadfastProvider.book!(credentials, booking()).catch((caught: unknown) => caught) as CourierIntegrationError;
    expect(error).toBeInstanceOf(CourierIntegrationError);
    expect(error.status).toBeNull();
    expect(error.retryable).toBe(true);
    expect(error.code).toBeNull();
  });

  it('rejects a 200 response without booking identifiers as unusable', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({ status: 200, consignment: { invoice: 'ORD-10231', status: 'in_review' } }));
    await expect(steadfastProvider.book!(credentials, booking())).rejects.toThrow(/did not return a consignment ID or tracking code/);
  });
});

describe('Steadfast bulk booking contract', () => {
  const bulkBooking = (orderCode: string, overrides: Partial<CourierBookingRequest> = {}) => booking({ orderId: `order-${orderCode}`, orderCode, ...overrides });

  it('posts { data: [...] } to the extended endpoint with per-order exchange flags', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({
      status: 200,
      message: 'Processed bulk order entries.',
      data: [
        { invoice: 'ORD-10231', status: 'success', consignment_id: 1424107, tracking_code: '15BAEB8A', tracking_link: 'https://steadfast.com.bd/tl/a1b2c3d4' },
        { invoice: 'ORD-10232', status: 'success', consignment_id: 1424108, tracking_code: '9C77D1E2' },
      ],
    }));
    const results = await steadfastProvider.bookBulk!(pointDeliveryCredentials, [
      bulkBooking('ORD-10231', { exchange: false }),
      bulkBooking('ORD-10232', { exchange: true, recipientPhone: '+8801812345678' }),
    ]);
    const [url] = vi.mocked(fetch).mock.calls[0]!;
    expect(url).toBe('https://steadfast.example/api/v1/create_order/bulk-order/extended');
    const body = sentBody(0) as { data: Array<Record<string, unknown>> };
    expect(body.data).toHaveLength(2);
    expect(body.data[0]).toMatchObject({ invoice: 'ORD-10231', exchange: false, delivery_type: 1, recipient_phone: '01712345678' });
    expect(body.data[1]).toMatchObject({ invoice: 'ORD-10232', exchange: true, recipient_phone: '01812345678' });
    expect(results.map((r) => r.outcome)).toEqual(['SUCCEEDED', 'SUCCEEDED']);
    expect(results[0]?.booking).toMatchObject({ consignmentId: '1424107', trackingCode: '15BAEB8A', trackingUrl: 'https://steadfast.com.bd/tl/a1b2c3d4' });
  });

  it('settles mixed success and failure independently and keeps the readable error sentence', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({
      status: 200,
      message: 'Processed bulk order entries.',
      data: [
        { invoice: 'ORD-10231', status: 'success', consignment_id: 1424107, tracking_code: '15BAEB8A', tracking_link: 'https://steadfast.com.bd/tl/a1b2c3d4' },
        { invoice: 'ORD-10232', status: 'error', error: ['The recipient phone format is invalid.'], consignment_id: null, tracking_code: null },
      ],
    }));
    const results = await steadfastProvider.bookBulk!(credentials, [bulkBooking('ORD-10231'), bulkBooking('ORD-10232')]);
    expect(results[0]).toMatchObject({ success: true, outcome: 'SUCCEEDED' });
    expect(results[1]).toMatchObject({ success: false, outcome: 'FAILED' });
    expect(results[1]?.message).toContain('The recipient phone format is invalid.');
    expect(results[1]?.message).not.toContain('did not book this parcel');
  });

  it('reads error as a string, errors record, validation_errors and provider codes', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({
      status: 200,
      data: [
        { invoice: 'ORD-10231', status: 'error', error: 'The address is too long.' },
        { invoice: 'ORD-10232', status: 'error', errors: { recipient_phone: ['The recipient phone format is invalid.'] } },
        { invoice: 'ORD-10233', status: 'error', validation_errors: { cod_amount: ['The cod amount field is required.'] } },
        { invoice: 'ORD-10234', status: 'error', code: 'SERVICE_TEMPORARILY_SUSPENDED', error: ['Service to this destination is temporarily suspended.'] },
        { invoice: 'ORD-10235', status: 'error', code: 'SERVICE_AVAILABILITY_UNAVAILABLE', error: 'Availability check failed; retry shortly.' },
      ],
    }));
    const results = await steadfastProvider.bookBulk!(credentials, [
      bulkBooking('ORD-10231'), bulkBooking('ORD-10232'), bulkBooking('ORD-10233'), bulkBooking('ORD-10234'), bulkBooking('ORD-10235'),
    ]);
    expect(results[0]?.message).toContain('The address is too long.');
    expect(results[1]?.fieldErrors).toEqual({ recipient_phone: ['The recipient phone format is invalid.'] });
    expect(results[2]?.fieldErrors).toEqual({ cod_amount: ['The cod amount field is required.'] });
    // Suspension and availability failures are definitive FAILED rows carrying
    // their provider code — never UNKNOWN, never a generic failure message.
    expect(results[3]).toMatchObject({ outcome: 'FAILED', code: 'SERVICE_TEMPORARILY_SUSPENDED' });
    expect(results[3]?.message).toContain('temporarily suspended');
    expect(results[4]).toMatchObject({ outcome: 'FAILED', code: 'SERVICE_AVAILABILITY_UNAVAILABLE' });
    expect(results[4]?.message).toContain('retry shortly');
  });

  it('returns UNKNOWN for a row whose invoice belongs to a different submitted order', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({
      status: 200,
      data: [
        { invoice: 'ORD-99999', status: 'success', consignment_id: 555, tracking_code: 'TRK-X' },
      ],
    }));
    const results = await steadfastProvider.bookBulk!(credentials, [bulkBooking('ORD-10231')]);
    // No row proves ORD-10231's outcome (the only row names another invoice).
    expect(results[0]).toMatchObject({ success: false, outcome: 'UNKNOWN' });
  });

  it('refuses more than 500 parcels before any HTTP request', async () => {
    const requests = Array.from({ length: 501 }, (_, index) => bulkBooking(`ORD-${10000 + index}`));
    await expect(steadfastProvider.bookBulk!(credentials, requests)).rejects.toThrow(/500/);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('validates every item before sending anything', async () => {
    await expect(steadfastProvider.bookBulk!(credentials, [
      bulkBooking('ORD-10231'),
      bulkBooking('ORD-10232', { recipientPhone: '123' }),
    ])).rejects.toBeInstanceOf(CourierIntegrationError);
    expect(fetch).not.toHaveBeenCalled();
  });
});
