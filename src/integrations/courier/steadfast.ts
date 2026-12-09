import { timingSafeEqual } from 'node:crypto';
import { normalizeProviderStatus } from '@/integrations/courier/status-map';
import type {
  CourierBookingRequest,
  CourierBookingResult,
  CourierCancelResult,
  CourierCredentials,
  CourierPaymentSnapshot,
  CourierPaymentSummary,
  CourierProvider,
  CourierTrackingSnapshot,
  CourierWebhookEvent,
} from '@/integrations/courier/types';

/**
 * Steadfast adapter.
 *
 * The real API needs an API key plus a secret key and is called server-side only;
 * credentials live in the CourierAccount row and never reach the browser. Calls
 * are written against the documented REST surface:
 *
 *   POST {base}/create_order      — book a consignment
 *   POST {base}/cancel_order/{id} — cancel before dispatch
 *   GET  {base}/status_by_trackingcode/{code} — poll a parcel
 *
 * Nothing is hard-coded per environment except the default base URL. Failures are
 * surfaced as `CourierIntegrationError` with the provider's own message so staff
 * can see what the courier said instead of a generic error.
 */

const DEFAULT_BASE_URL = 'https://portal.packzy.com/api/v1';
/** Documented settlements endpoint; overridable per account in courier settings. */
const DEFAULT_PAYMENT_PATH = '/payments';
// Payloads vary between API versions, so the parser accepts the common aliases.
const asAlias = (row: Record<string, unknown> | undefined, keys: string[]): unknown => {
  if (!row) return undefined;
  for (const key of keys) if (row[key] != null) return row[key];
  return undefined;
};

export class CourierIntegrationError extends Error {
  readonly provider: string;
  readonly status: number | null;
  readonly detail: unknown;
  constructor(provider: string, message: string, status: number | null = null, detail: unknown = null) {
    super(message);
    this.name = 'CourierIntegrationError';
    this.provider = provider;
    this.status = status;
    this.detail = detail;
  }
}

type SteadfastBody = Record<string, unknown>;

export const steadfastProvider: CourierProvider = {
  info: {
    id: 'steadfast',
    name: 'Steadfast',
    docsUrl: 'https://portal.packzy.com/api/v1',
    description: 'Live Steadfast API. Needs the API key and secret key from the Steadfast merchant panel; webhooks must point at this app’s webhook URL.',
    credentialFields: [
      { key: 'apiKey', label: 'API key', secret: true },
      { key: 'secretKey', label: 'Secret key', secret: true },
      { key: 'baseUrl', label: 'Base URL', hint: 'Leave empty for the Steadfast production URL.', secret: false },
    ],
  },

  isConfigured(credentials) {
    return Boolean(credentials.apiKey?.trim() && credentials.secretKey?.trim());
  },

  async book(credentials, request: CourierBookingRequest): Promise<CourierBookingResult> {
    const body = {
      invoice: request.orderCode,
      recipient_name: request.recipientName,
      recipient_phone: request.recipientPhone,
      recipient_address: request.recipientAddress,
      cod_amount: Number(request.codAmount),
      note: request.note ?? '',
    };
    const response = await callJson(credentials, '/create_order', 'POST', body);
    const consignment = (response?.consignment ?? response) as SteadfastBody;
    const trackingCode = asString(consignment?.tracking_code);
    if (!trackingCode) throw new CourierIntegrationError('steadfast', 'Steadfast did not return a tracking code.', 200, response);
    return {
      consignmentId: asString(consignment?.consignment_id) ?? String(consignment?.consignment_id ?? trackingCode),
      trackingCode,
      trackingUrl: `/courier/track/${trackingCode}`,
      status: normalizeProviderStatus(asString(consignment?.status)),
      requestPayload: body,
      responsePayload: response,
    };
  },

  async cancel(credentials, consignment): Promise<CourierCancelResult> {
    if (!consignment.consignmentId) {
      return { cancelled: false, detail: 'No Steadfast consignment id is stored on this order.', responsePayload: null };
    }
    const response = await callJson(credentials, `/cancel_order/${encodeURIComponent(consignment.consignmentId)}`, 'POST', {});
    return {
      cancelled: Boolean(response?.status === 200 || response?.status === 202 || response?.data),
      detail: asString(response?.message) ?? null,
      responsePayload: response,
    };
  },

  async track(credentials, consignment): Promise<CourierTrackingSnapshot> {
    const code = consignment.trackingCode;
    if (!code) throw new CourierIntegrationError('steadfast', 'This order has no tracking code yet.');
    const response = await callJson(credentials, `/status_by_trackingcode/${encodeURIComponent(code)}`, 'GET', null);
    const history = Array.isArray(response?.data) ? (response.data as SteadfastBody[]) : [];
    const latest = history[0];
    const status = normalizeProviderStatus(asString(latest?.delivery_status) ?? asString(response?.delivery_status));
    return {
      trackingCode: code,
      status,
      note: asString(latest?.message) ?? null,
      events: history.map((event) => ({
        at: asString(event?.created_at) ?? new Date().toISOString(),
        status: normalizeProviderStatus(asString(event?.delivery_status)),
        note: asString(event?.message) ?? null,
      })),
      responsePayload: response,
    };
  },

  /**
   * Steadfast reports settlements as payment batches. The endpoint is
   * configurable per account because the merchant panel has moved it between
   * API versions; `DEFAULT_PAYMENT_PATH` is the documented one.
   *
   * Payloads are parsed defensively: a batch without a recognisable reference is
   * dropped rather than guessed at, and the caller reports it as a failure.
   */
  async listPayments(credentials: CourierCredentials): Promise<CourierPaymentSummary[]> {
    const response = await callJson(credentials, paymentPath(credentials), 'GET', null);
    const rows = Array.isArray(response?.data) ? (response.data as SteadfastBody[]) : Array.isArray(response?.payments) ? (response.payments as SteadfastBody[]) : [];
    return rows
      .map((row) => ({
        paymentId: asString(row?.payment_id) ?? asString(row?.id) ?? '',
        status: asString(row?.status) ?? 'unknown',
        paidAt: asString(row?.paid_at) ?? asString(asAlias(row, ['created_at', 'paid_at']) as string) ?? null,
        amount: Number(row?.amount ?? 0).toFixed(2),
      }))
      .filter((row) => row.paymentId.length > 0);
  },

  async fetchPayment(credentials: CourierCredentials, paymentId: string): Promise<CourierPaymentSnapshot> {
    const response = await callJson(credentials, `${paymentPath(credentials)}/${encodeURIComponent(paymentId)}`, 'GET', null);
    const body = (response?.data ?? response) as SteadfastBody;
    const consignments = Array.isArray(body?.consignments) ? (body.consignments as SteadfastBody[]) : [];
    return {
      paymentId,
      status: asString(body?.status) ?? 'unknown',
      paidAt: asString(body?.paid_at) ?? null,
      amount: Number(body?.amount ?? 0).toFixed(2),
      deliveryCharge: body?.delivery_charge != null ? Number(body.delivery_charge).toFixed(2) : null,
      codCharge: body?.cod_charge != null ? Number(body.cod_charge).toFixed(2) : null,
      otherCharge: body?.other_charge != null ? Number(body.other_charge).toFixed(2) : null,
      returnCharge: body?.return_charge != null ? Number(body.return_charge).toFixed(2) : null,
      paidBills: Array.isArray(body?.consignments) ? consignments.length : null,
      consignments: consignments
        .map((row) => ({
          reference: asString(row?.consignment_id) ?? asString(row?.invoice) ?? asString(row?.tracking_code) ?? '',
          trackingCode: asString(row?.tracking_code) ?? null,
          collectedAmount: row?.collected_amount != null ? Number(row.collected_amount).toFixed(2) : null,
          deliveryCharge: row?.delivery_charge != null ? Number(row.delivery_charge).toFixed(2) : null,
          codCharge: row?.cod_charge != null ? Number(row.cod_charge).toFixed(2) : null,
          otherCharge: row?.other_charge != null ? Number(row.other_charge).toFixed(2) : null,
          returnCharge: row?.return_charge != null ? Number(row.return_charge).toFixed(2) : null,
        }))
        .filter((row) => row.reference.length > 0),
      responsePayload: response,
    };
  },

  verifyWebhook({ headers, credentials }) {
    // Steadfast webhooks carry a shared secret rather than a body signature. The
    // merchant panel sends it as the `x-webhook-secret` header; no secret set
    // means the account was never configured for webhooks, so reject.
    const expected = credentials.webhookSecret?.trim();
    const provided = headers.get('x-webhook-secret')?.trim();
    if (!expected || !provided) return false;
    const left = Buffer.from(provided);
    const right = Buffer.from(expected);
    return left.length === right.length && timingSafeEqual(left, right);
  },

  parseWebhook(payload): CourierWebhookEvent | null {
    if (!payload || typeof payload !== 'object') return null;
    const body = payload as SteadfastBody;
    const trackingCode = asString(body.tracking_code) ?? asString(body.trackingCode);
    if (!trackingCode) return null;
    return {
      providerEventId: asString(body.event_id) ?? `${trackingCode}:${asString(body.delivery_status) ?? 'unknown'}:${asString(body.created_at) ?? Date.now()}`,
      trackingCode,
      status: normalizeProviderStatus(asString(body.delivery_status) ?? asString(body.status)),
      note: asString(body.message) ?? asString(body.note) ?? null,
      occurredAt: asString(body.created_at) ?? new Date().toISOString(),
      payload,
    };
  },
};

/**
 * The payment endpoint for this account. Staff set it in courier settings; the
 * default matches Steadfast's documented settlements API.
 */
function paymentPath(credentials: CourierCredentials): string {
  const configured = credentials.paymentApiPath?.trim();
  return configured && configured.length > 0 ? (configured.startsWith('/') ? configured : `/${configured}`) : DEFAULT_PAYMENT_PATH;
}

async function callJson(credentials: CourierCredentials, path: string, method: 'GET' | 'POST', body: unknown) {
  const base = (credentials.baseUrl?.trim() || DEFAULT_BASE_URL).replace(/\/$/, '');
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'application/json',
    'api-key': credentials.apiKey ?? '',
    'secret-key': credentials.secretKey ?? '',
  };
  let response: Response;
  try {
    response = await fetch(`${base}${path}`, {
      method,
      headers,
      body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined,
      cache: 'no-store',
      signal: AbortSignal.timeout(15_000),
    });
  } catch (error) {
    throw new CourierIntegrationError('steadfast', `Could not reach Steadfast: ${error instanceof Error ? error.message : 'network error'}`);
  }
  const text = await response.text();
  let parsed: SteadfastBody | null = null;
  try {
    parsed = text ? (JSON.parse(text) as SteadfastBody) : null;
  } catch {
    parsed = { raw: text.slice(0, 2000) };
  }
  if (!response.ok) {
    const message = asString(parsed?.message) ?? `Steadfast returned HTTP ${response.status}`;
    throw new CourierIntegrationError('steadfast', message, response.status, parsed);
  }
  return parsed;
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value : typeof value === 'number' ? String(value) : null;
}
