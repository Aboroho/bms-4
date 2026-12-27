import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHmac } from 'node:crypto';
import {
  CourierIntegrationError,
  normalizeSteadfastPaymentId,
  normalizeSteadfastStatus,
  parseFraudCheck,
  sanitizeSteadfastPayload,
  steadfastProvider,
} from '@/integrations/courier/steadfast';
import type { CourierBookingRequest, CourierCredentials } from '@/integrations/courier/types';
import { demoProvider } from '@/integrations/courier/demo';
// The stored Steadfast payment-detail response kept as the API reference for
// the documented `amount` / `due_bills` / `paid_bills` / `charges` / `total`
// fields of a real payout batch.
import steadfastPaymentResponse from '../fixtures/steadfast-payment-response.json';

const credentials: CourierCredentials = {
  apiKey: 'api-secret-123',
  secretKey: 'secret-key-456',
  webhookSecret: 'hook-token-789',
  baseUrl: 'https://steadfast.example/api/v1',
  paymentApiPath: null,
};

const booking: CourierBookingRequest = {
  orderId: 'order-1',
  orderCode: 'ORD-2026-0001',
  recipientName: 'Test Receiver',
  recipientPhone: '01712345678',
  recipientAddress: '14 Courier Lane, Bogura',
  codAmount: '1200.50',
  note: 'Leave at the front desk',
  alternativePhone: '01812345678',
  itemDescription: 'Leather bag × 1',
  totalLot: 1,
  deliveryType: 0,
  exchange: false,
};

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const originalNodeEnv = process.env.NODE_ENV;
const originalApiBaseUrl = process.env.STEADFAST_API_BASE_URL;
const mutableEnv = process.env as Record<string, string | undefined>;

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn());
});

afterEach(() => {
  vi.unstubAllGlobals();
  if (originalNodeEnv === undefined) delete mutableEnv.NODE_ENV;
  else mutableEnv.NODE_ENV = originalNodeEnv;
  if (originalApiBaseUrl === undefined) delete mutableEnv.STEADFAST_API_BASE_URL;
  else mutableEnv.STEADFAST_API_BASE_URL = originalApiBaseUrl;
});

describe('Steadfast connection test', () => {
  it('checks the authenticated account endpoint rather than the unauthenticated public ping', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({ balance: '250.00' }));
    await expect(steadfastProvider.testConnection(credentials)).resolves.toMatchObject({
      ok: true,
      message: expect.stringContaining('credentials are valid'),
    });
    const [url, init] = vi.mocked(fetch).mock.calls[0]!;
    expect(url).toBe('https://steadfast.example/api/v1/get_balance');
    expect(new Headers(init?.headers).get('Api-Key')).toBe(credentials.apiKey);
    expect(new Headers(init?.headers).get('Secret-Key')).toBe(credentials.secretKey);
  });
});

describe('Steadfast booking adapter', () => {
  it('sends the documented payload server-side and preserves the stable invoice', async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValueOnce(jsonResponse({
      status: 200,
      consignment: {
        consignment_id: 88123,
        tracking_code: 'SF-TRK-88123',
        invoice: booking.orderCode,
        delivery_status: 'in_review',
      },
    }));

    const result = await steadfastProvider.book(credentials, booking);
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://steadfast.example/api/v1/create_order');
    expect(new Headers(init?.headers).get('Api-Key')).toBe(credentials.apiKey);
    expect(new Headers(init?.headers).get('Secret-Key')).toBe(credentials.secretKey);
    expect(JSON.parse(String(init?.body))).toMatchObject({
      invoice: booking.orderCode,
      recipient_name: booking.recipientName,
      recipient_phone: booking.recipientPhone,
      recipient_address: booking.recipientAddress,
      cod_amount: 1200.5,
      delivery_type: 0,
      exchange: false,
      item_description: booking.itemDescription,
      total_lot: 1,
    });
    expect(result).toMatchObject({
      invoice: booking.orderCode,
      consignmentId: '88123',
      trackingCode: 'SF-TRK-88123',
      rawStatus: 'in_review',
      status: 'booked',
    });
  });

  it('rejects an invoice mismatch instead of attaching another merchant order', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({
      consignment: { consignment_id: 3, tracking_code: 'SF-3', invoice: 'ORD-OTHER' },
    }));
    await expect(steadfastProvider.book(credentials, booking)).rejects.toMatchObject({
      name: 'CourierIntegrationError',
      message: expect.stringContaining('different invoice'),
    });
  });

  it('uses stable invoices to recover duplicate remote bookings without creating a second invoice', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(jsonResponse({ code: 'THIS_INVOICE_ALREADY_EXISTS' }, 422))
      .mockResolvedValueOnce(jsonResponse({
        data: { consignment_id: 'existing-3', tracking_code: 'SF-EXISTING', invoice: booking.orderCode, delivery_status: 'in_review' },
      }));
    const result = await steadfastProvider.book(credentials, booking);
    expect(result.trackingCode).toBe('SF-EXISTING');
    expect(vi.mocked(fetch).mock.calls[1]?.[0]).toBe(`https://steadfast.example/api/v1/status_by_invoice/${booking.orderCode}`);
  });

  it('sanitizes both secret-like fields and literal short secrets in retained data', () => {
    const safe = sanitizeSteadfastPayload({
      token: 'visible-token',
      note: `payload includes ${credentials.webhookSecret} and ${credentials.baseUrl}`,
      url: credentials.baseUrl,
      [credentials.apiKey!]: 'sensitive-key-name',
    }, credentials);
    expect(JSON.stringify(safe)).not.toContain(credentials.apiKey);
    expect(JSON.stringify(safe)).not.toContain(credentials.secretKey);
    expect(JSON.stringify(safe)).not.toContain(credentials.webhookSecret);
    expect(JSON.stringify(safe)).not.toContain(credentials.baseUrl);
    expect(safe).toMatchObject({ token: '[REDACTED]', url: '[REDACTED]' });
  });

  it('redacts provider error details and only exposes recognized provider error codes', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({
      code: credentials.apiKey,
      message: credentials.secretKey,
      errors: { recipient_name: [credentials.webhookSecret] },
    }, 422));
    let caught: unknown;
    try {
      await steadfastProvider.book(credentials, booking);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(CourierIntegrationError);
    const error = caught as CourierIntegrationError;
    expect(error.code).toBeNull();
    expect(error.message).not.toContain(credentials.apiKey);
    expect(error.message).not.toContain(credentials.secretKey);
    expect(JSON.stringify(error.detail)).not.toContain(credentials.apiKey);
    expect(JSON.stringify(error.detail)).not.toContain(credentials.secretKey);
    expect(JSON.stringify(error.detail)).not.toContain(credentials.webhookSecret);
    expect(JSON.stringify(error.fieldErrors)).not.toContain(credentials.webhookSecret);
  });
});

describe('demo booking adapter', () => {
  it('uses the staff-entered consignment ID while keeping its simulated tracking code', async () => {
    const result = await demoProvider.book!({
      apiKey: 'demo-key',
      secretKey: null,
      baseUrl: null,
      webhookSecret: null,
    }, { ...booking, consignmentId: '  DEMO-CUSTOM-001  ' });

    expect(result.consignmentId).toBe('DEMO-CUSTOM-001');
    expect(result.trackingCode).toMatch(/^DEMO-\d{8}$/);
    expect(result.responsePayload).toMatchObject({ consignmentId: 'DEMO-CUSTOM-001' });
  });
});

describe('demo webhook sanitation', () => {
  it('redacts dynamic credential values and secret-like payload keys before audit storage', () => {
    const demoCredentials: CourierCredentials = {
      apiKey: 'demo-private-key',
      secretKey: null,
      baseUrl: null,
      webhookSecret: 'demo-webhook-secret',
      fields: { customToken: 'provider-token-123' },
    };
    const event = demoProvider.parseWebhook!({
      trackingCode: 'DEMO-1',
      status: 'in_transit',
      eventId: 'demo-event-1',
      apiKey: 'demo-private-key',
      'provider-token-123': 'credential used as an object key',
      note: 'token provider-token-123',
    })!;
    const sanitized = demoProvider.sanitizeWebhookEvent!(event, demoCredentials);

    expect(JSON.stringify(sanitized.payload)).not.toContain('demo-private-key');
    expect(JSON.stringify(sanitized.payload)).not.toContain('provider-token-123');
    expect(sanitized.note).toBe('token [REDACTED]');
    expect(sanitized.payload).toMatchObject({ apiKey: '[REDACTED]', note: 'token [REDACTED]' });
  });
});

describe('Steadfast webhook authentication and parsing', () => {
  it('requires the shared bearer token and a timing-safe HMAC of the exact body', () => {
    const rawBody = '{"event_id":"event-1","tracking_code":"SF-1"}';
    const token = credentials.webhookSecret!;
    const signature = createHmac('sha256', token).update(rawBody, 'utf8').digest('hex');
    const headers = new Headers({ authorization: `Bearer ${token}`, 'x-signature': signature });
    expect(steadfastProvider.verifyWebhook({ headers, rawBody, credentials })).toBe(true);
    expect(steadfastProvider.verifyWebhook({ headers, rawBody: `${rawBody} `, credentials })).toBe(false);
    expect(steadfastProvider.verifyWebhook({ headers: new Headers(), rawBody, credentials })).toBe(false);
  });

  it('parses status, tracking and invoice identifiers and creates a deterministic fallback ID', () => {
    const payload = { notification_type: 'delivery_status', invoice: 'ORD-8', tracking_code: 'SF-8', status: 'delivered' };
    const first = steadfastProvider.parseWebhook(payload);
    const second = steadfastProvider.parseWebhook(payload);
    expect(first).toMatchObject({
      eventType: 'delivery_status',
      invoice: 'ORD-8',
      trackingCode: 'SF-8',
      status: 'delivered',
      normalizedStatus: 'delivered',
    });
    expect(first?.providerEventId).toBe(second?.providerEventId);

    const approvalPending = steadfastProvider.parseWebhook({ ...payload, status: 'delivered_approval_pending' });
    expect(approvalPending).toMatchObject({ status: 'delivered_approval_pending', normalizedStatus: 'unknown' });
  });
});

describe('Steadfast payment adapter', () => {
  it('paginates the documented /payments list and maps collected and received totals', async () => {
    const firstPage = Array.from({ length: 10 }, (_, index) => ({
      payment_id: `SFC-${100 + index}`,
      status_label: 'paid',
      ...(index === 0 ? { amount: '' } : { amount: '150.00', total: '120.00' }),
    }));
    vi.mocked(fetch)
      .mockResolvedValueOnce(jsonResponse({ status: 1, payments: firstPage }))
      .mockResolvedValueOnce(jsonResponse({ status: 1, payments: [{
        payment_id: 'SFC-110',
        status_label: 'paid',
        amount: '150.00',
        total_collected: '150.00',
        due_bills: '20.00',
        charges: '10.00',
        total: '120.00',
      }] }))
      .mockResolvedValueOnce(jsonResponse({ status: 1, payments: [] }));

    const result = await steadfastProvider.listPayments(credentials);
    expect(result).toHaveLength(11);
    expect(result[0]).toMatchObject({ paymentId: 'SFC-100', status: 'paid', amount: null });
    expect(result[1]).toMatchObject({ paymentId: 'SFC-101', amount: '120.00', totalCollected: '150.00', totalReceived: '120.00' });
    expect(vi.mocked(fetch).mock.calls.map(([url]) => String(url))).toEqual([
      'https://steadfast.example/api/v1/payments',
      'https://steadfast.example/api/v1/payments?page=2',
      'https://steadfast.example/api/v1/payments?page=3',
    ]);
  });

  it('rejects a malformed list payload instead of treating it as an empty payout batch', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({ status: 1, message: 'success' }));
    await expect(steadfastProvider.listPayments(credentials)).rejects.toMatchObject({
      name: 'CourierIntegrationError',
      message: expect.stringContaining('did not include a payment-row collection'),
    });

    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({ payments: [null] }));
    await expect(steadfastProvider.listPayments(credentials)).rejects.toMatchObject({
      name: 'CourierIntegrationError',
      message: expect.stringContaining('malformed payment row'),
    });
  });

  it('strips the SFC display prefix from detail requests and rejects details without a payout total', async () => {
    expect(normalizeSteadfastPaymentId(' SFC-000123 ')).toBe('SFC-000123');
    expect(normalizeSteadfastPaymentId(' SFC-AB12-X9 ')).toBe('SFC-AB12-X9');
    expect(normalizeSteadfastPaymentId('PAY-AB12-X9')).toBe('PAY-AB12-X9');
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({ data: { payment: { id: 123, payment_id: 'SFC-123', status_label: 'paid', total: '120.00', consignments: [] } } }));
    const snapshot = await steadfastProvider.fetchPayment(credentials, 'SFC-123');
    expect(snapshot.paymentId).toBe('SFC-123');
    expect(vi.mocked(fetch).mock.calls[0]?.[0]).toBe('https://steadfast.example/api/v1/payments/123');

    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({ payment: { payment_id: 'SFC-123', status_label: 'paid', consignments: [] } }));
    await expect(steadfastProvider.fetchPayment(credentials, 'SFC-123')).rejects.toMatchObject({
      name: 'CourierIntegrationError',
      message: expect.stringContaining('did not include a documented total received'),
    });

    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({ payment: {
      payment_id: 'SFC-AB12-X9',
      status_label: 'paid',
      total: '88.00',
      consignments: [],
    } }));
    const alphanumeric = await steadfastProvider.fetchPayment(credentials, 'SFC-AB12-X9');
    expect(alphanumeric.paymentId).toBe('SFC-AB12-X9');
    expect(vi.mocked(fetch).mock.calls[2]?.[0]).toBe('https://steadfast.example/api/v1/payments/SFC-AB12-X9');

    vi.mocked(fetch)
      .mockResolvedValueOnce(jsonResponse({
        payments: [{ payment_id: 'SFC-AB12-X9', status_label: 'paid', total: '88.00' }],
      }))
      .mockResolvedValueOnce(jsonResponse({ payments: [] }));
    const listed = await steadfastProvider.listPayments(credentials);
    expect(listed[0]?.paymentId).toBe('SFC-AB12-X9');
  });

  it('requires associated-order rows and a documented payout total before returning a snapshot', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({ payment: { payment_id: '101', status_label: 'paid', total: '120.00' } }));
    await expect(steadfastProvider.fetchPayment(credentials, '101')).rejects.toMatchObject({
      name: 'CourierIntegrationError',
      message: expect.stringContaining('did not include its associated order rows'),
    });

    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({ payment: { payment_id: '101', status_label: 'paid', consignments: [] } }));
    await expect(steadfastProvider.fetchPayment(credentials, '101')).rejects.toMatchObject({
      name: 'CourierIntegrationError',
      message: expect.stringContaining('did not include a documented total received'),
    });
  });

  it('reads Steadfast payout details from /payments/{numeric id} and the nested payment payload', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({
      status: 1,
      payment: {
        payment_id: 'SFC-88213',
        amount: '50250.00',
        total_collected: '50250.00',
        due_bills: '8025.00',
        charges: '423.00',
        delivery_charge: '120.00',
        cod_charge: '8.00',
        total: '41802.00',
        status_label: 'paid',
        created_at: '2026-09-10T10:00:00.000Z',
        paid_at: '2026-09-11T10:00:00.000Z',
        consignments: [{
          consignment_id: 1424107,
          invoice: 'ECO26091619',
          recipient_name: 'Nested Payment Customer',
          recipient_phone: '01712345678',
          recipient_address: '11 Courier Road, Dhaka',
          cod_amount: '1060.00',
          collected_amount: '1060.00',
          delivery_charge: '60.00',
          cod_charge: '8.00',
          status: 'delivered',
        }],
      },
    }));

    const snapshot = await steadfastProvider.fetchPayment(credentials, 'SFC-88213');
    expect(vi.mocked(fetch).mock.calls[0]?.[0]).toBe('https://steadfast.example/api/v1/payments/88213');
    expect(snapshot).toMatchObject({
      paymentId: 'SFC-88213',
      status: 'paid',
      amount: '41802.00',
      total: '41802.00',
      totalCollected: '50250.00',
      totalReceived: '41802.00',
      totalOrderCount: 1,
      deliveryCharge: '120.00',
      codCharge: '8.00',
      otherCharge: null,
      dueBills: null,
      paidBills: null,
      createdAt: '2026-09-10T10:00:00.000Z',
      paidAt: '2026-09-11T10:00:00.000Z',
      consignments: [{
        consignmentId: '1424107',
        reference: 'ECO26091619',
        invoice: 'ECO26091619',
        recipientName: 'Nested Payment Customer',
        recipientPhone: '01712345678',
        recipientAddress: '11 Courier Road, Dhaka',
        codAmount: '1060.00',
        collectedAmount: '1060.00',
        deliveryCharge: '60.00',
        codCharge: '8.00',
        status: 'delivered',
      }],
    });
  });

  it('maps batch collection and charge fields without treating consignment COD as collected', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({ data: {
      payment_id: 'SFC-1100',
      status: 'paid',
      amount: '1100.00',
      total: '1040.00',
      due_bills: '1100.00',
      charges: '60.00',
      consignments: [{
        consignment_id: 'CID-1100',
        invoice: 'ORD-1100',
        cod_amount: '1100.00',
        delivery_charge: '50.00',
        cod_charge: '10.00',
      }],
    } }));

    const snapshot = await steadfastProvider.fetchPayment(credentials, 'SFC-1100');
    expect(snapshot.totalReceived).toBe('1040.00');
    expect(snapshot.totalCollected).toBe('1100.00');
    // The documented batch fields are the payment-level charges: `due_bills`
    // is the delivery charge and `charges` is the COD charge.
    expect(snapshot.deliveryCharge).toBe('1100.00');
    expect(snapshot.codCharge).toBe('60.00');
    expect(snapshot.consignments[0]).toMatchObject({
      codAmount: '1100.00',
      collectedAmount: null,
      deliveryCharge: '50.00',
      codCharge: '10.00',
    });
  });

  it('maps camelCase payout totals and per-consignment charges inside a nested payment response', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({ data: { payment: {
      payment_id: 'SFC-88214',
      status: 'paid',
      amount: '50250.00',
      total: '41802.00',
      deliveryCharge: '120.00',
      codCharge: '8.00',
      totalOrderCount: 1,
      orders: [{
        consignmentId: '1424108',
        invoice: 'ECO26091620',
        codAmount: '1060.00',
        collectedAmount: '1060.00',
        deliveryCharge: '60.00',
        codCharge: '8.00',
        otherCharge: '2.00',
        returnCharge: '1.00',
      }],
    } } }));

    const snapshot = await steadfastProvider.fetchPayment(credentials, 'SFC-88214');
    expect(snapshot).toMatchObject({
      paymentId: 'SFC-88214',
      totalCollected: '50250.00',
      totalReceived: '41802.00',
      deliveryCharge: '120.00',
      codCharge: '8.00',
      totalOrderCount: 1,
      consignments: [{
        consignmentId: '1424108',
        collectedAmount: '1060.00',
        deliveryCharge: '60.00',
        codCharge: '8.00',
        otherCharge: '2.00',
        returnCharge: '1.00',
      }],
    });
  });

  it('maps reviewable consignment details from the payment-detail response without coercing IDs', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({ data: {
      payment_id: 'SFC-AB12-X9',
      status: 'paid',
      total_received: '88.00',
      total_order_count: 1,
      consignments: [{
        consignment_id: 'CID-AB12-X9',
        invoice: 'ORD-2026-0042',
        tracking_code: 'TRK-AB12-X9',
        tracking_link: 'https://track.example.test/TRK-AB12-X9',
        recipient_name: 'Test Receiver',
        recipient_phone: '01712345678',
        recipient_address: '14 Courier Lane, Bogura',
        total_lot: 2,
        cod_amount: '1200.50',
        exchange: true,
        delivery_status: 'delivered',
        note: 'Leave at reception',
        created_at: '2026-12-01T10:00:00.000Z',
        updated_at: '2026-12-02T10:00:00.000Z',
        collected_amount: '1200.50',
        delivery_charge: '60.00',
        cod_charge: '15.00',
      }],
    } }));

    const snapshot = await steadfastProvider.fetchPayment(credentials, 'SFC-AB12-X9');
    expect(vi.mocked(fetch).mock.calls[0]?.[0]).toBe('https://steadfast.example/api/v1/payments/SFC-AB12-X9');
    expect(snapshot.paymentId).toBe('SFC-AB12-X9');
    expect(snapshot.consignments[0]).toMatchObject({
      consignmentId: 'CID-AB12-X9',
      reference: 'ORD-2026-0042',
      invoice: 'ORD-2026-0042',
      trackingCode: 'TRK-AB12-X9',
      trackingLink: 'https://track.example.test/TRK-AB12-X9',
      recipientName: 'Test Receiver',
      recipientPhone: '01712345678',
      recipientAddress: '14 Courier Lane, Bogura',
      totalLot: 2,
      codAmount: '1200.50',
      exchange: 'Yes',
      status: 'delivered',
      note: 'Leave at reception',
      createdAt: '2026-12-01T10:00:00.000Z',
      updatedAt: '2026-12-02T10:00:00.000Z',
      collectedAmount: '1200.50',
      deliveryCharge: '60.00',
      codCharge: '15.00',
    });
  });

  it('preserves a payment-list row without an ID so the sync can fail atomically', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(jsonResponse({ data: [{ status: 'paid', amount: '100.00' }] }))
      .mockResolvedValueOnce(jsonResponse({ data: [] }));
    const result = await steadfastProvider.listPayments(credentials);
    expect(result).toHaveLength(1);
    expect(result[0].paymentId).toBe('');
  });

  it('sends API credentials only to HTTPS hosts explicitly trusted in production', async () => {
    mutableEnv.NODE_ENV = 'production';
    delete mutableEnv.STEADFAST_API_BASE_URL;
    await expect(steadfastProvider.book({ ...credentials, baseUrl: 'http://api.example.test/api/v1' }, booking)).rejects.toMatchObject({
      name: 'CourierIntegrationError',
      message: expect.stringContaining('trusted HTTPS'),
    });
    await expect(steadfastProvider.book({ ...credentials, baseUrl: 'https://attacker.example/api/v1' }, booking)).rejects.toMatchObject({
      name: 'CourierIntegrationError',
      message: expect.stringContaining('trusted HTTPS'),
    });
    expect(fetch).not.toHaveBeenCalled();

    mutableEnv.STEADFAST_API_BASE_URL = 'https://api.partner.example/api/v1';
    await expect(steadfastProvider.book({ ...credentials, baseUrl: 'https://attacker.example/api/v1' }, booking)).rejects.toMatchObject({
      name: 'CourierIntegrationError',
      message: expect.stringContaining('trusted HTTPS'),
    });
    expect(fetch).not.toHaveBeenCalled();

    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({
      consignment: { consignment_id: 'custom-1', tracking_code: 'PARTNER-1', invoice: booking.orderCode },
    }));
    await steadfastProvider.book({ ...credentials, baseUrl: mutableEnv.STEADFAST_API_BASE_URL }, booking);
    expect(vi.mocked(fetch).mock.calls[0]?.[0]).toBe('https://api.partner.example/api/v1/create_order');
    expect(new Headers(vi.mocked(fetch).mock.calls[0]?.[1]?.headers).get('Api-Key')).toBe(credentials.apiKey);
  });

  it('maps the stored payment response: due_bills is the delivery charge and charges is the COD charge', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse(steadfastPaymentResponse));
    const snapshot = await steadfastProvider.fetchPayment(credentials, 'SFC-33988829');

    expect(vi.mocked(fetch).mock.calls[0]?.[0]).toBe('https://steadfast.example/api/v1/payments/33988829');
    expect(snapshot).toMatchObject({
      paymentId: 'SFC-33988829',
      method: 'Bank',
      statusLabel: 'paid',
      // `amount` normalizes as total received, `total` reports the same payout.
      amount: '68790.00',
      total: '68790.00',
      totalCollected: '74570.00',
      totalReceived: '68790.00',
      // Documented Steadfast payment-level charges for the whole batch.
      deliveryCharge: '5085.00',
      codCharge: '695.00',
      // The monetary `due_bills` must never become the integer bill count,
      // while `paid_bills` stays a valid count of zero.
      dueBills: null,
      paidBills: 0,
      totalOrderCount: 1,
    });
    expect(snapshot.consignments).toHaveLength(1);
    expect(snapshot.consignments[0]).toMatchObject({
      consignmentId: '330671648',
      invoice: 'MXD-9H0-8T',
      trackingCode: 'SFR261207ST136AAE1BD',
      recipientName: 'Example Customer',
      codAmount: '2000.00',
      status: 'delivered',
    });
  });
});

describe('courier status normalization', () => {
  it('never turns approval-pending outcomes into completed deliveries', () => {
    expect(normalizeSteadfastStatus('delivered_approval_pending')).toBe('unknown');
    expect(normalizeSteadfastStatus('partial_delivered_approval_pending')).toBe('unknown');
    expect(normalizeSteadfastStatus('cancelled_approval_pending')).toBe('unknown');
    expect(normalizeSteadfastStatus('delivery processing')).toBe('in_transit');
    expect(normalizeSteadfastStatus('cancelled_return_received')).toBe('returned');
  });
});

describe('Steadfast fraud-check response', () => {
  it('retains documented metrics without inferring a merchant risk score', () => {
    expect(parseFraudCheck({ data: { delivery_ratio: '92', cancellation_ratio: null, delivered_count: 10 } })).toMatchObject({
      deliveryRatio: 92,
      cancellationRatio: null,
      deliveredCount: 10,
      score: null,
      level: null,
      reasons: [],
      scoringDisabled: true,
    });
  });

  it('calls GET /fraud_check/score/{canonical} with server-side auth headers', async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValue(jsonResponse({
      data: {
        delivery_ratio: 92,
        cancellation_ratio: 7,
        volume_band: 'high',
        volume_range: '50+',
        delivered_count: 58,
        cancelled_count: 5,
        total_reports: 4,
        fraud_categories: [
          { code: 'no_response', count: 3 },
          { code: 'refused', count: 1 },
        ],
        doubtful_reports: false,
        score: null,
        level: null,
        reasons: [],
        scoring_disabled: true,
      },
    }));

    const result = await steadfastProvider.fraudCheck!(credentials, '+880 1712-345678');
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe('https://steadfast.example/api/v1/fraud_check/score/01712345678');
    expect((init?.headers as Record<string, string>)['Api-Key']).toBe('api-secret-123');
    expect((init?.headers as Record<string, string>)['Secret-Key']).toBe('secret-key-456');
    expect(result).toMatchObject({
      deliveryRatio: 92,
      cancellationRatio: 7,
      volumeBand: 'high',
      volumeRange: '50+',
      deliveredCount: 58,
      cancelledCount: 5,
      totalReports: 4,
      doubtfulReports: false,
      score: null,
      level: null,
      reasons: [],
      scoringDisabled: true,
    });
    expect(result.fraudCategories).toEqual([
      { code: 'no_response', count: 3 },
      { code: 'refused', count: 1 },
    ]);
  });

  it.each(['8801712345678', '017-1234-5678', '(017) 1234 5678', '01712345678'])(
    'canonicalizes %s before sending it to Steadfast',
    async (input) => {
      const fetchMock = vi.mocked(fetch);
      fetchMock.mockResolvedValue(jsonResponse({ data: { delivery_ratio: 50, cancellation_ratio: 50 } }));
      await steadfastProvider.fraudCheck!(credentials, input);
      expect(String(fetchMock.mock.calls[0]![0])).toContain('/fraud_check/score/01712345678');
    },
  );

  it('rejects invalid numbers before any HTTP call', async () => {
    const fetchMock = vi.mocked(fetch);
    await expect(steadfastProvider.fraudCheck!(credentials, '017123')).rejects.toBeInstanceOf(CourierIntegrationError);
    await expect(steadfastProvider.fraudCheck!(credentials, '12345')).rejects.toBeInstanceOf(CourierIntegrationError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('preserves null ratios and null counts exactly — never zero', () => {
    const parsed = parseFraudCheck({
      data: {
        delivery_ratio: null,
        cancellation_ratio: null,
        delivered_count: null,
        cancelled_count: null,
        total_reports: null,
        fraud_categories: null,
        doubtful_reports: null,
      },
    });
    expect(parsed.deliveryRatio).toBeNull();
    expect(parsed.cancellationRatio).toBeNull();
    expect(parsed.deliveredCount).toBeNull();
    expect(parsed.cancelledCount).toBeNull();
    expect(parsed.totalReports).toBeNull();
    expect(parsed.fraudCategories).toBeNull();
    expect(parsed.doubtfulReports).toBeNull();
  });

  it('keeps real zeroes as zero', () => {
    const parsed = parseFraudCheck({ data: { delivery_ratio: 0, cancellation_ratio: 100, delivered_count: 0, cancelled_count: 3, total_reports: 0 } });
    expect(parsed.deliveryRatio).toBe(0);
    expect(parsed.deliveredCount).toBe(0);
    expect(parsed.totalReports).toBe(0);
  });

  it('parses doubtful_reports as a boolean flag in both directions', () => {
    expect(parseFraudCheck({ data: { doubtful_reports: true } }).doubtfulReports).toBe(true);
    expect(parseFraudCheck({ data: { doubtful_reports: false } }).doubtfulReports).toBe(false);
  });

  it('validates fraud categories worst-first with stable ties, without forcing the sum to match total_reports', () => {
    const parsed = parseFraudCheck({
      data: {
        total_reports: 9,
        fraud_categories: [
          { code: 'refused', count: 1 },
          { code: 'no_response', count: 3 },
          { code: 'damaged', count: 1 },
          { code: 'wrong_address', count: 2 },
          { bogus: true },
          'not-a-row',
        ],
      },
    });
    expect(parsed.fraudCategories).toEqual([
      { code: 'no_response', count: 3 },
      { code: 'wrong_address', count: 2 },
      { code: 'refused', count: 1 },
      { code: 'damaged', count: 1 },
    ]);
    expect(parsed.totalReports).toBe(9);
  });

  it('keeps score/level null, reasons empty and scoring disabled whatever the payload claims', () => {
    const parsed = parseFraudCheck({ data: { score: 87, level: 'high', reasons: ['x'], scoring_disabled: false, delivery_ratio: 10 } });
    expect(parsed.score).toBeNull();
    expect(parsed.level).toBeNull();
    expect(parsed.reasons).toEqual([]);
    expect(parsed.scoringDisabled).toBe(true);
  });
});
