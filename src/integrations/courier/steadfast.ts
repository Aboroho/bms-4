import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { isValidPhone } from '@/lib/validation/phone';
import { CourierIntegrationError } from '@/integrations/courier/types';
import type {
  CourierBookingRequest,
  CourierBookingResult,
  CourierBulkBookingResult,
  CourierCancelResult,
  CourierCredentials,
  CourierPaymentConsignment,
  CourierPaymentListOptions,
  CourierPaymentSnapshot,
  CourierFraudCheck,
  CourierPageOptions,
  CourierPaymentSummary,
  CourierPickupRequest,
  CourierProvider,
  CourierProviderStatus,
  CourierReturnRequest,
  CourierTrackingEvent,
  CourierTrackingSnapshot,
  CourierWebhookEvent,
} from '@/integrations/courier/types';

/** Steadfast's versioned API root. Deployments may override this per account or by env. */
export const STEADFAST_DEFAULT_BASE_URL = 'https://portal.packzy.com/api/v1';
const MAX_BULK_ORDERS = 500;
const MAX_STEADFAST_PAYMENT_PAGES = 100;
const POLICE_STATION_CACHE_MS = 6 * 60 * 60 * 1000;

type SteadfastBody = Record<string, unknown>;
type PageOptions = CourierPageOptions;
type PickupRequest = {
  address_id: string | number;
  police_station_id: string | number;
  address: string;
  contact_number: string;
  note?: string;
  estim_qty?: number;
};
type ReturnRequest = {
  consignment_id?: string | number;
  invoice?: string;
  tracking_code?: string;
  reason?: string;
};

export { CourierIntegrationError };

export type SteadfastProvider = CourierProvider
  & Required<Pick<CourierProvider, 'book' | 'cancel' | 'track' | 'verifyWebhook' | 'parseWebhook' | 'sanitizeWebhookEvent' | 'testConnection'>>
  & {
  ping(credentials: CourierCredentials): Promise<{ ok: boolean; message: string; response: unknown }>;
  listPayments(credentials: CourierCredentials, options?: CourierPaymentListOptions): Promise<CourierPaymentSummary[]>;
  fetchPayment(credentials: CourierCredentials, paymentId: string): Promise<CourierPaymentSnapshot>;
  normalizePaymentId(paymentId: string): string;
  fraudCheck(credentials: CourierCredentials, phone: string): Promise<CourierFraudCheck>;
  getBalance(credentials: CourierCredentials): Promise<unknown>;
  getParcelStates(credentials: CourierCredentials): Promise<unknown>;
  getParcelsByState(credentials: CourierCredentials, state: string, options?: CourierPageOptions): Promise<unknown>;
  getStats(credentials: CourierCredentials, query?: Record<string, string>): Promise<unknown>;
  createPickupRequest(credentials: CourierCredentials, request: CourierPickupRequest): Promise<unknown>;
  createReturnRequest(credentials: CourierCredentials, request: CourierReturnRequest): Promise<unknown>;
  getReturnRequests(credentials: CourierCredentials, options?: CourierPageOptions): Promise<unknown>;
  getReturnRequest(credentials: CourierCredentials, id: string | number): Promise<unknown>;
  getPoliceStations(credentials: CourierCredentials, forceRefresh?: boolean): Promise<unknown>;
  statusByConsignmentId(credentials: CourierCredentials, id: string | number): Promise<unknown>;
  statusWithReturnByConsignmentId(credentials: CourierCredentials, id: string | number): Promise<unknown>;
  statusByInvoice(credentials: CourierCredentials, invoice: string): Promise<unknown>;
  statusByTrackingCode(credentials: CourierCredentials, trackingCode: string): Promise<unknown>;
  trackingsByInvoice(credentials: CourierCredentials, invoice: string): Promise<unknown>;
};

const asObject = (value: unknown): SteadfastBody | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as SteadfastBody) : null;

const asString = (value: unknown): string | null => {
  if (typeof value === 'string' && value.trim().length > 0) return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
};

const asFiniteNumber = (value: unknown): number | null => {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  if (typeof value === 'string' && !value.trim()) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};

const moneyString = (value: unknown): string | null => {
  const number = asFiniteNumber(value);
  return number === null ? null : number.toFixed(2);
};

function paymentMoney(row: SteadfastBody, keys: string[]): string | null {
  const sources = [row, asObject(row.payment), asObject(row.amounts), asObject(row.charges), asObject(row.settlement)]
    .filter((source): source is SteadfastBody => source !== null);
  for (const key of keys) {
    for (const source of sources) {
      const amount = moneyString(source[key]);
      if (amount !== null) return amount;
    }
  }
  return null;
}

const asRows = (value: unknown): SteadfastBody[] => (Array.isArray(value) ? value.map(asObject).filter((row): row is SteadfastBody => row !== null) : []);

function steadfastPaymentId(row: SteadfastBody, fallback?: string): string | null {
  const candidates = [asString(row.payment_id), asString(row.paymentId), asString(row.id)].filter((value): value is string => Boolean(value));
  const displayId = candidates.find((value) => /^SFC[-_ ]?[A-Za-z0-9][A-Za-z0-9._/-]*$/i.test(value));
  return displayId ? normalizeSteadfastPaymentId(displayId) : candidates[0] ?? fallback ?? null;
}

/** Steadfast payout routes accept the numeric part of display IDs such as SFC-88213. */
function steadfastPaymentRequestId(value: string): string {
  const canonical = normalizeSteadfastPaymentId(value);
  const match = /^(?:SFC[-_ ]?)?(\d+)$/i.exec(canonical);
  return match?.[1] ?? canonical;
}

function steadfastPaymentStatus(row: SteadfastBody): string | null {
  return asString(row.payment_status) ?? asString(row.paymentStatus) ?? asString(row.status_label) ?? asString(row.statusLabel)
    ?? (typeof row.status === 'string' ? asString(row.status) : null);
}

function responseRows(body: SteadfastBody | null, keys: string[] = ['data', 'payments']): SteadfastBody[] {
  if (!body) return [];
  for (const key of keys) {
    if (Array.isArray(body[key])) return asRows(body[key]);
    const nested = asObject(body[key]);
    if (nested) {
      for (const nestedKey of ['data', 'items', 'results', 'payments']) {
        if (Array.isArray(nested[nestedKey])) return asRows(nested[nestedKey]);
      }
    }
  }
  return [];
}

function hasRowsContainer(body: SteadfastBody | null, keys: string[]): boolean {
  if (!body) return false;
  return keys.some((key) => {
    if (Array.isArray(body[key])) return true;
    const nested = asObject(body[key]);
    return Boolean(nested && ['data', 'items', 'results'].some((nestedKey) => Array.isArray(nested[nestedKey])));
  });
}

function paymentListRows(body: SteadfastBody | null, depth = 0): unknown[] | null {
  if (!body || depth > 4) return null;
  for (const key of ['payments', 'data', 'results', 'items']) {
    if (Array.isArray(body[key])) return body[key];
    const nested = asObject(body[key]);
    if (!nested) continue;
    const rows = paymentListRows(nested, depth + 1);
    if (rows !== null) return rows;
  }
  return null;
}

function unwrapObject(body: SteadfastBody | null): SteadfastBody | null {
  if (!body) return null;
  const nested = asObject(body.data) ?? asObject(body.payment) ?? asObject(body.consignment);
  return nested ? unwrapObject(nested) : body;
}

function safeJson(text: string): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return { raw: text.slice(0, 1000) };
  }
}

function redact(value: unknown, secrets: Array<string | null | undefined>): unknown {
  const safeSecrets = secrets.filter((secret): secret is string => Boolean(secret));
  const redactString = (input: string) => safeSecrets.reduce((current, secret) => current.split(secret).join('[REDACTED]'), input);
  if (typeof value === 'string') return redactString(value);
  if (Array.isArray(value)) return value.map((entry) => redact(entry, safeSecrets));
  const row = asObject(value);
  if (!row) return value;
  return Object.fromEntries(
    Object.entries(row).map(([key, entry]) => {
      const safeKey = safeSecrets.reduce((current, secret) => current.split(secret).join('[REDACTED]'), key);
      const sensitiveKey = /api[-_]?key|secret|authorization|token|password/i.test(key);
      return [safeKey, sensitiveKey ? '[REDACTED]' : redact(entry, safeSecrets)];
    }),
  );
}

export function sanitizeSteadfastPayload(value: unknown, credentials: CourierCredentials): unknown {
  return redact(value, [credentials.apiKey, credentials.secretKey, credentials.baseUrl, credentials.webhookSecret, credentials.paymentApiPath, ...Object.values(credentials.fields ?? {})]);
}

function messageFrom(body: SteadfastBody | null): string | null {
  return asString(body?.message) ?? asString(body?.error_description) ?? asString(body?.error);
}

function apiCodeFrom(body: SteadfastBody | null): string | null {
  return asString(body?.error_code) ?? asString(body?.code) ?? asString(body?.error);
}

function fieldErrorsFrom(value: unknown): Record<string, string[]> | undefined {
  const row = asObject(value);
  if (!row) return undefined;
  const errors: Record<string, string[]> = {};
  for (const [field, messages] of Object.entries(row)) {
    const values = Array.isArray(messages) ? messages : [messages];
    const normalized = values.map(asString).filter((entry): entry is string => Boolean(entry));
    if (normalized.length > 0) errors[field] = normalized;
  }
  return Object.keys(errors).length > 0 ? errors : undefined;
}

function statusMessage(status: number | null, code: string | null, fallback: string): { message: string; retryable: boolean } {
  const normalized = (code ?? '').toUpperCase();
  if (normalized === 'THIS_INVOICE_ALREADY_EXISTS') return { message: 'Steadfast already has this invoice. Checking the existing booking is safe; do not create a new invoice.', retryable: false };
  if (normalized === 'SERVICE_TEMPORARILY_SUSPENDED') return { message: 'Steadfast has temporarily suspended booking. Wait for its service alert to clear before trying again.', retryable: false };
  if (normalized === 'SERVICE_AVAILABILITY_UNAVAILABLE') return { message: 'Steadfast booking is temporarily unavailable. Try again later using the same invoice.', retryable: true };
  if (status === 401) return { message: 'Steadfast rejected the API credentials (HTTP 401). Check the API key and secret key in Courier settings.', retryable: false };
  if (status === 403) return { message: 'Steadfast denied this account (HTTP 403). Check account permissions and KYC status.', retryable: false };
  if (status === 422) return { message: 'Steadfast rejected one or more fields. Correct the highlighted values and try again.', retryable: false };
  if (status === 429) return { message: 'Steadfast rate limit reached. Wait before trying again.', retryable: true };
  if (status !== null && status >= 500) return { message: 'Steadfast returned a server error. It is safe to retry with the same invoice.', retryable: true };
  return { message: fallback, retryable: false };
}

function baseUrl(credentials: CourierCredentials): string {
  const configured = credentials.baseUrl?.trim() || process.env.STEADFAST_API_BASE_URL?.trim() || STEADFAST_DEFAULT_BASE_URL;
  return configured.replace(/\/+$/, '');
}

function assertBaseUrl(credentials: CourierCredentials): void {
  const configured = baseUrl(credentials);
  try {
    const url = new URL(configured);
    const developmentLoopback = process.env.NODE_ENV !== 'production' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    const validProtocol = url.protocol === 'https:' || (developmentLoopback && url.protocol === 'http:');
    const canonicalBase = (candidate: URL) => `${candidate.origin}${candidate.pathname.replace(/\/+$/, '')}`;
    const defaultUrl = new URL(STEADFAST_DEFAULT_BASE_URL);
    const configuredBaseUrl = process.env.STEADFAST_API_BASE_URL?.trim();
    const trustedDefault = canonicalBase(url) === canonicalBase(defaultUrl);
    const trustedCustom = configuredBaseUrl ? canonicalBase(url) === canonicalBase(new URL(configuredBaseUrl)) : false;
    const trustedHost = process.env.NODE_ENV !== 'production' || trustedDefault || trustedCustom;
    if (!validProtocol || !trustedHost || !url.hostname || url.username || url.password || url.search || url.hash) throw new Error('url');
  } catch {
    throw new CourierIntegrationError('steadfast', 'The Steadfast API base URL must be a trusted HTTPS URL without embedded credentials, query parameters or a fragment. Configure custom production hosts with STEADFAST_API_BASE_URL.');
  }
}

async function callJson(
  credentials: CourierCredentials,
  path: string,
  method: 'GET' | 'POST',
  body?: unknown,
  options: { authenticated?: boolean; query?: Record<string, string> } = {},
): Promise<SteadfastBody | null> {
  assertBaseUrl(credentials);
  const root = baseUrl(credentials);
  const query = new URLSearchParams(options.query ?? {}).toString();
  const url = `${root}${path}${query ? `?${query}` : ''}`;
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (options.authenticated !== false) {
    if (!credentials.apiKey?.trim() || !credentials.secretKey?.trim()) {
      throw new CourierIntegrationError('steadfast', 'Steadfast API key and secret key are required for this endpoint.');
    }
    headers['Api-Key'] = credentials.apiKey;
    headers['Secret-Key'] = credentials.secretKey;
  }
  if (method === 'POST') headers['Content-Type'] = 'application/json';

  let response: Response;
  try {
    response = await fetch(url, {
      method,
      headers,
      body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined,
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new CourierIntegrationError('steadfast', 'Could not reach Steadfast. Check the connection and try again.', null, null, { retryable: true });
  }

  const parsed = asObject(safeJson(await response.text()));
  if (!response.ok) {
    const providerCode = apiCodeFrom(parsed)?.trim().toUpperCase() ?? null;
    const knownCodes = new Set(['THIS_INVOICE_ALREADY_EXISTS', 'SERVICE_TEMPORARILY_SUSPENDED', 'SERVICE_AVAILABILITY_UNAVAILABLE']);
    const code = providerCode && knownCodes.has(providerCode) ? providerCode : null;
    const generic = `Steadfast returned HTTP ${response.status}.`;
    const failure = statusMessage(response.status, code, generic);
    const sanitizedErrors = redact(parsed?.errors ?? parsed?.validation_errors, [credentials.apiKey, credentials.secretKey, credentials.baseUrl, credentials.webhookSecret, credentials.paymentApiPath, ...Object.values(credentials.fields ?? {})]);
    const errors = fieldErrorsFrom(sanitizedErrors);
    throw new CourierIntegrationError(
      'steadfast',
      failure.message,
      response.status,
      redact(parsed, [credentials.apiKey, credentials.secretKey, credentials.baseUrl, credentials.webhookSecret, credentials.paymentApiPath, ...Object.values(credentials.fields ?? {})]),
      { code, retryable: failure.retryable, fieldErrors: errors },
    );
  }
  return parsed ? (redact(parsed, [credentials.apiKey, credentials.secretKey, credentials.baseUrl, credentials.webhookSecret, credentials.paymentApiPath, ...Object.values(credentials.fields ?? {})]) as SteadfastBody) : null;
}

function normalizePageOptions(options: PageOptions = {}): Record<string, string> {
  const page = Number.isInteger(options.page) && (options.page ?? 0) > 0 ? options.page! : 1;
  const requested = Number.isInteger(options.perPage) ? options.perPage! : 20;
  const perPage = Math.min(Math.max(requested, 1), 100);
  return { page: String(page), per_page: String(perPage), sort: options.sort === 'asc' ? 'asc' : 'desc' };
}

function stableInvoice(request: CourierBookingRequest): string {
  return request.orderCode;
}

function validateBookingRequest(request: CourierBookingRequest): Record<string, string[]> {
  const errors: Record<string, string[]> = {};
  const invoice = stableInvoice(request);
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(invoice)) errors.invoice = ['Use only letters, digits, hyphens, and underscores (maximum 100 characters).'];
  if (!request.recipientName.trim()) errors.recipient_name = ['Enter the recipient name.'];
  else if (request.recipientName.length > 100) errors.recipient_name = ['Maximum 100 characters.'];
  if (!isValidPhone(request.recipientPhone)) errors.recipient_phone = ['Enter a valid Bangladeshi mobile number before booking.'];
  else if (request.recipientPhone.length > 40) errors.recipient_phone = ['Maximum 40 characters.'];
  if (!request.recipientAddress.trim()) errors.recipient_address = ['Enter the delivery address.'];
  else if (request.recipientAddress.length > 490) errors.recipient_address = ['Maximum 490 characters.'];
  if (request.note && request.note.length > 480) errors.note = ['Maximum 480 characters.'];
  if (request.alternativePhone && (!isValidPhone(request.alternativePhone) || request.alternativePhone.length > 40)) {
    errors.alternative_phone = ['Enter a valid Bangladeshi mobile number of at most 40 characters.'];
  }
  if (request.recipientEmail && request.recipientEmail.length > 191) errors.recipient_email = ['Maximum 191 characters.'];
  if (request.itemDescription && request.itemDescription.length > 255) errors.item_description = ['Maximum 255 characters.'];
  if (request.totalLot !== undefined && (!Number.isInteger(request.totalLot) || request.totalLot < 1)) errors.total_lot = ['Must be a positive whole-number quantity.'];
  if (request.deliveryType !== undefined && request.deliveryType !== 0 && request.deliveryType !== 1) errors.delivery_type = ['Choose home delivery (0) or point delivery (1).'];
  if (!Number.isFinite(Number(request.codAmount)) || Number(request.codAmount) < 0) errors.cod_amount = ['Enter a valid non-negative COD amount.'];
  return errors;
}

function buildBookingBody(request: CourierBookingRequest): SteadfastBody {
  const body: SteadfastBody = {
    invoice: stableInvoice(request),
    recipient_name: request.recipientName.trim(),
    recipient_phone: request.recipientPhone.trim(),
    recipient_address: request.recipientAddress.trim(),
    cod_amount: Number(request.codAmount),
    note: request.note?.trim() ?? '',
    delivery_type: request.deliveryType ?? 0,
    exchange: request.exchange ?? false,
  };
  if (request.alternativePhone) body.alternative_phone = request.alternativePhone.trim();
  if (request.recipientEmail) body.recipient_email = request.recipientEmail.trim();
  if (request.itemDescription) body.item_description = request.itemDescription;
  if (request.totalLot !== undefined) body.total_lot = request.totalLot;
  return body;
}

function validateOrThrow(request: CourierBookingRequest): void {
  const fieldErrors = validateBookingRequest(request);
  if (Object.keys(fieldErrors).length > 0) {
    throw new CourierIntegrationError('steadfast', 'Check the booking details before sending them to Steadfast.', null, null, { fieldErrors });
  }
}

function parseBooking(response: SteadfastBody | null, request: CourierBookingRequest, requestPayload: unknown): CourierBookingResult {
  const row = unwrapObject(response);
  const invoice = asString(row?.invoice) ?? stableInvoice(request);
  const consignmentId = asString(row?.consignment_id) ?? asString(row?.consignmentId) ?? asString(row?.cid);
  const trackingCode = asString(row?.tracking_code) ?? asString(row?.trackingCode);
  const trackingUrl = asString(row?.tracking_link) ?? asString(row?.tracking_url) ?? asString(row?.trackingUrl);
  const reportedStatus = asString(row?.delivery_status) ?? asString(row?.parcel_status) ?? (typeof row?.status === 'string' ? row.status : null);
  const rawStatus = reportedStatus ?? 'in_review';
  const serviceAlert = row?.service_alert ?? response?.service_alert ?? null;
  if (invoice !== stableInvoice(request)) {
    throw new CourierIntegrationError('steadfast', 'Steadfast returned a different invoice than the one submitted. The booking was not attached to this order.', 200, response);
  }
  if (!consignmentId && !trackingCode) {
    throw new CourierIntegrationError('steadfast', 'Steadfast accepted the request but did not return a consignment ID or tracking code.', 200, response);
  }
  return {
    consignmentId,
    invoice,
    trackingCode,
    trackingUrl,
    status: normalizeSteadfastStatus(rawStatus),
    rawStatus,
    requestPayload,
    responsePayload: response,
    ...(serviceAlert ? { serviceAlert } : {}),
  };
}

function itemMessage(row: SteadfastBody): string {
  const message = messageFrom(row);
  if (message) return message;
  const errors = fieldErrorsFrom(row.errors ?? row.validation_errors);
  if (errors) return Object.entries(errors).map(([field, values]) => `${field}: ${values.join(', ')}`).join('; ');
  return 'Steadfast did not book this parcel.';
}

function bulkItemSucceeded(row: SteadfastBody): boolean {
  const statusValue = row.success ?? row.status;
  if (statusValue === false || statusValue === 0 || statusValue === '0') return false;
  const code = asFiniteNumber(row.status_code ?? row.http_status);
  if (code !== null && code >= 400) return false;
  const explicit = typeof statusValue === 'string' ? statusValue.trim().toLowerCase() : statusValue;
  if (['failed', 'error', 'invalid', 'rejected', 'false', 'failed_validation'].includes(String(explicit))) return false;
  return Boolean(
    statusValue === true ||
      ['success', 'successful', 'created', 'booked', 'ok', '200', '201'].includes(String(explicit)) ||
      asString(row.consignment_id) ||
      asString(row.tracking_code) ||
      asString(asObject(row.consignment)?.consignment_id) ||
      asString(asObject(row.consignment)?.tracking_code),
  );
}

function bulkRowToResult(row: SteadfastBody, request: CourierBookingRequest): CourierBulkBookingResult {
  const nested = asObject(row.consignment) ?? asObject(row.data) ?? row;
  const invoice = asString(nested.invoice) ?? asString(row.invoice);
  const fieldErrors = fieldErrorsFrom(row.errors ?? row.validation_errors);
  const success = bulkItemSucceeded(row) && invoice === stableInvoice(request);
  if (!success) {
    const mismatch = invoice && invoice !== stableInvoice(request);
    return {
      invoice,
      success: false,
      message: mismatch ? `Steadfast returned invoice ${invoice} in the response slot for ${stableInvoice(request)}. This result was not attached to either order.` : itemMessage(row),
      fieldErrors,
      responsePayload: row,
    };
  }
  try {
    return {
      invoice,
      success: true,
      booking: parseBooking(nested, request, { ...buildBookingBody(request), response: row }),
      responsePayload: row,
    };
  } catch (error) {
    return { invoice, success: false, message: error instanceof Error ? error.message : 'Could not read Steadfast booking result.', fieldErrors, responsePayload: row };
  }
}

const STEADFAST_STATUS_ALIASES: Record<string, CourierProviderStatus> = {
  in_review: 'booked', pending: 'booked', booked: 'booked', accepted: 'booked', pickup_pending: 'booked',
  delivery_processing: 'in_transit', cod_processing: 'in_transit', picked: 'in_transit', picked_up: 'in_transit',
  in_transit: 'in_transit', transit: 'in_transit', out_for_delivery: 'in_transit',
  partial_delivered_return_proccessing: 'in_transit', partial_delivered_return_rider_assigned: 'in_transit',
  cancelled_return_proccessing: 'in_transit', cancelled_return_rider_assigned: 'in_transit',
  delivered: 'delivered', partial_delivered: 'partial_delivered', partially_delivered: 'partial_delivered',
  cancelled: 'cancelled', canceled: 'cancelled', partial_delivered_return_received: 'returned',
  cancelled_return_received: 'returned', returned: 'returned', return: 'returned', returned_to_merchant: 'returned',
  hold: 'unknown', delivered_approval_pending: 'unknown', partial_delivered_approval_pending: 'unknown',
  cancelled_approval_pending: 'unknown', unknown_approval_pending: 'unknown', exceptional: 'unknown',
  lost: 'unknown', damaged: 'unknown', unknown: 'unknown',
};

/** Steadfast raw status strings are translated here, never in application services. */
export function normalizeSteadfastStatus(raw: string | null | undefined): CourierProviderStatus {
  if (!raw) return 'unknown';
  const key = raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
  return STEADFAST_STATUS_ALIASES[key] ?? 'unknown';
}

function extractStatus(row: SteadfastBody | null): string | null {
  return asString(row?.delivery_status) ?? asString(row?.parcel_status) ?? asString(row?.status);
}

function extractReturnStatus(row: SteadfastBody | null): string | null {
  return asString(row?.return_status) ?? asString(row?.returnStatus);
}

function eventFromTrackingRow(row: SteadfastBody): CourierTrackingEvent {
  const rawStatus = asString(row.delivery_status) ?? asString(row.status) ?? 'unknown';
  return {
    at: asString(row.updated_at) ?? asString(row.created_at) ?? asString(row.event_time) ?? '',
    status: normalizeSteadfastStatus(rawStatus),
    rawStatus,
    note: asString(row.tracking_message) ?? asString(row.message) ?? asString(row.note),
    payload: row,
  };
}

function timestampMillis(value: string): number {
  const parsed = Date.parse(value.replace(' ', 'T'));
  return Number.isFinite(parsed) ? parsed : 0;
}

function safeWebhookKey(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function optionalWebhookMoney(body: SteadfastBody, key: string): { valid: boolean; value: string | null } {
  if (!Object.prototype.hasOwnProperty.call(body, key) || body[key] === null || body[key] === undefined || body[key] === '') {
    return { valid: true, value: null };
  }
  const value = moneyString(body[key]);
  if (value === null || Number(value) < 0) return { valid: false, value: null };
  return { valid: true, value };
}

function compareText(provided: string, expected: string): boolean {
  const left = Buffer.from(provided);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}

const policeStationCache = new Map<string, { expiresAt: number; payload: unknown }>();

export const steadfastProvider: SteadfastProvider = {
  info: {
    id: 'steadfast',
    name: 'Steadfast',
    docsUrl: 'https://portal.packzy.com/api/v1',
    description: 'Live Steadfast API. Configure the API key, secret key and separate webhook token. Credentials are sent server-side only.',
    credentialFields: [
      { key: 'apiKey', label: 'API key', secret: true, required: true },
      { key: 'secretKey', label: 'Secret key', secret: true, required: true },
      { key: 'baseUrl', label: 'API base URL', hint: 'Leave empty to use https://portal.packzy.com/api/v1.', inputType: 'url' },
      { key: 'webhookSecret', label: 'Webhook token', hint: 'Same token configured with Steadfast for signed webhooks.', secret: true },
    ],
    capabilities: ['booking', 'bulkBooking', 'cancellation', 'tracking', 'webhooks', 'connectionTest', 'payments', 'fraudCheck', 'balance', 'parcelStates', 'statistics', 'pickups', 'returns', 'policeStations'],
  },

  isConfigured(credentials) {
    return Boolean(credentials.apiKey?.trim() && credentials.secretKey?.trim());
  },

  environmentCredentials() {
    return {
      apiKey: process.env.STEADFAST_API_KEY?.trim() || null,
      secretKey: process.env.STEADFAST_SECRET_KEY?.trim() || null,
      baseUrl: process.env.STEADFAST_API_BASE_URL?.trim() || null,
      webhookSecret: process.env.STEADFAST_WEBHOOK_TOKEN?.trim() || null,
    };
  },

  async ping(credentials) {
    // Steadfast documents GET /ping as public: deliberately send no API credentials.
    const response = await callJson(credentials, '/ping', 'GET', undefined, { authenticated: false });
    return { ok: true, message: messageFrom(response) ?? 'Steadfast API is reachable.', response };
  },

  async testConnection(credentials) {
    // The public /ping endpoint cannot confirm credentials. Use the authenticated
    // balance endpoint so this test verifies both reachability and API keys.
    await this.getBalance(credentials);
    return { ok: true, message: 'Steadfast credentials are valid and the account endpoint responded.' };
  },

  normalizePaymentId(paymentId) {
    return normalizeSteadfastPaymentId(paymentId);
  },

  async book(credentials, request: CourierBookingRequest): Promise<CourierBookingResult> {
    validateOrThrow(request);
    const payload = buildBookingBody(request);
    try {
      const response = await callJson(credentials, '/create_order', 'POST', payload);
      return parseBooking(response, request, payload);
    } catch (error) {
      if (!(error instanceof CourierIntegrationError) || error.code?.toUpperCase() !== 'THIS_INVOICE_ALREADY_EXISTS') throw error;
      // A lost response after a successful remote booking is reconciled by the
      // stable invoice. Never invent a second invoice on a retry.
      try {
        const existing = await this.statusByInvoice(credentials, stableInvoice(request));
        const candidate = unwrapObject(asObject(existing));
        if (asString(candidate?.consignment_id) || asString(candidate?.tracking_code)) {
          return parseBooking(asObject(existing), request, payload);
        }
      } catch {
        // Preserve the original duplicate-invoice error; it contains the safe
        // staff instruction and does not expose credentials.
      }
      throw error;
    }
  },

  async bookBulk(credentials, requests: CourierBookingRequest[]): Promise<CourierBulkBookingResult[]> {
    if (requests.length < 1 || requests.length > MAX_BULK_ORDERS) {
      throw new CourierIntegrationError('steadfast', `Steadfast bulk booking accepts 1 to ${MAX_BULK_ORDERS} parcels per request.`);
    }
    const validation = requests.map((request) => ({ request, errors: validateBookingRequest(request) })).filter((entry) => Object.keys(entry.errors).length > 0);
    if (validation.length > 0) {
      throw new CourierIntegrationError('steadfast', 'Correct the booking details before sending the bulk request.', null, null, {
        fieldErrors: Object.fromEntries(validation.flatMap(({ request, errors }) => Object.entries(errors).map(([field, messages]) => [`${request.orderId}.${field}`, messages]))),
      });
    }
    const response = await callJson(credentials, '/create_order/bulk-order/extended', 'POST', {
      data: requests.map(buildBookingBody),
    });
    const rows = responseRows(response, ['data', 'results']);
    const results: CourierBulkBookingResult[] = [];
    for (let index = 0; index < requests.length; index += 1) {
      const request = requests[index]!;
      const row = rows[index];
      if (!row) {
        results.push({ invoice: request.orderCode, success: false, message: 'Steadfast returned no result for this parcel.', responsePayload: response });
        continue;
      }
      const result = bulkRowToResult(row, request);
      // The extended endpoint promises request-order results. Validate both the
      // invoice and its position to avoid attaching a parcel to the wrong order.
      if (result.invoice !== request.orderCode) {
        result.success = false;
        result.booking = undefined;
        result.message = `Response at position ${index + 1} did not match invoice ${request.orderCode}; no order was updated.`;
      }
      results.push(result);
    }
    return results;
  },

  async cancel(credentials, consignment): Promise<CourierCancelResult> {
    if (!consignment.consignmentId) {
      return { cancelled: false, detail: 'No Steadfast consignment ID is stored on this order.', responsePayload: null };
    }
    // Keep the existing cancellation capability for merchants whose Steadfast
    // account exposes it; the webhook remains the authoritative external result.
    const response = await callJson(credentials, `/cancel_order/${encodeURIComponent(consignment.consignmentId)}`, 'POST', {});
    return {
      cancelled: Boolean(response?.status === 200 || response?.status === 202 || response?.data),
      detail: messageFrom(response),
      responsePayload: response,
    };
  },

  async track(credentials, consignment): Promise<CourierTrackingSnapshot> {
    let current: SteadfastBody | null = null;
    if (consignment.consignmentId) {
      current = unwrapObject(asObject(await this.statusWithReturnByConsignmentId(credentials, consignment.consignmentId)));
    } else if (consignment.invoice) {
      current = unwrapObject(asObject(await this.statusByInvoice(credentials, consignment.invoice)));
    } else if (consignment.trackingCode) {
      current = unwrapObject(asObject(await this.statusByTrackingCode(credentials, consignment.trackingCode)));
    } else {
      throw new CourierIntegrationError('steadfast', 'This order has no Steadfast consignment ID, invoice or tracking code yet.');
    }

    let historyPayload: unknown = current;
    if (consignment.invoice) {
      historyPayload = await this.trackingsByInvoice(credentials, consignment.invoice);
    }
    const historyBody = asObject(historyPayload);
    let historyRows = responseRows(historyBody, ['data', 'trackings', 'history', 'events']);
    if (historyRows.length === 0 && Array.isArray(historyPayload)) historyRows = asRows(historyPayload);
    const events = historyRows.map(eventFromTrackingRow).sort((a, b) => timestampMillis(a.at) - timestampMillis(b.at));
    const rawStatus = extractStatus(current) ?? events.at(-1)?.rawStatus ?? 'in_review';
    const trackingCode = asString(current?.tracking_code) ?? asString(current?.trackingCode) ?? consignment.trackingCode;
    return {
      trackingCode,
      status: normalizeSteadfastStatus(rawStatus),
      rawStatus,
      returnStatus: extractReturnStatus(current),
      note: asString(current?.tracking_message) ?? asString(current?.message) ?? events.at(-1)?.note ?? null,
      events,
      responsePayload: { status: current, history: historyPayload },
    };
  },

  webhookConfigured(credentials) {
    return Boolean(credentials.webhookSecret?.trim());
  },

  verifyWebhook({ headers, rawBody, credentials }) {
    const token = credentials.webhookSecret?.trim();
    if (!token) return false;
    const authorization = headers.get('authorization')?.trim() ?? '';
    const match = /^Bearer\s+(.+)$/i.exec(authorization);
    if (!match || !compareText(match[1]!, token)) return false;
    const signature = headers.get('x-signature')?.trim() ?? '';
    if (!/^[a-f\d]{64}$/i.test(signature)) return false;
    const expected = createHmac('sha256', token).update(rawBody, 'utf8').digest('hex');
    return compareText(signature.toLowerCase(), expected);
  },

  parseWebhook(payload): CourierWebhookEvent | null {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
    const body = payload as SteadfastBody;
    const trackingCode = asString(body.tracking_code) ?? asString(body.trackingCode);
    const consignmentId = asString(body.consignment_id) ?? asString(body.consignmentId);
    const invoice = asString(body.invoice);
    if (!trackingCode && !consignmentId && !invoice) return null;

    const status = asString(body.status) ?? asString(body.delivery_status) ?? asString(body.deliveryStatus);
    const note = asString(body.tracking_message) ?? asString(body.trackingMessage) ?? asString(body.message) ?? asString(body.note);
    const eventType = asString(body.notification_type) ?? asString(body.event_type) ?? (status ? 'delivery_status' : note ? 'tracking_update' : 'unknown');
    const occurredAt = asString(body.updated_at) ?? asString(body.updatedAt) ?? asString(body.created_at) ?? asString(body.createdAt);
    if (occurredAt && !Number.isFinite(Date.parse(occurredAt.replace(' ', 'T')))) return null;

    const codAmount = optionalWebhookMoney(body, 'cod_amount');
    const camelCodAmount = codAmount.value === null ? optionalWebhookMoney(body, 'codAmount') : codAmount;
    const deliveryCharge = optionalWebhookMoney(body, 'delivery_charge');
    const camelDeliveryCharge = deliveryCharge.value === null ? optionalWebhookMoney(body, 'deliveryCharge') : deliveryCharge;
    if (!codAmount.valid || !camelCodAmount.valid || !deliveryCharge.valid || !camelDeliveryCharge.valid) return null;

    const eventId = asString(body.event_id) ?? asString(body.eventId);
    return {
      providerEventId: eventId ?? safeWebhookKey(JSON.stringify(payload)),
      eventType,
      consignmentId,
      invoice,
      trackingCode,
      status,
      normalizedStatus: normalizeSteadfastStatus(status),
      note,
      occurredAt,
      codAmount: camelCodAmount.value,
      deliveryCharge: camelDeliveryCharge.value,
      payload,
    };
  },

  sanitizeWebhookEvent(event, credentials) {
    const clean = (value: string | null) => {
      if (value === null) return null;
      return sanitizeSteadfastPayload(value, credentials) as string;
    };
    const normalizedStatus = clean(event.normalizedStatus);
    const safeNormalizedStatus = normalizedStatus === null
      ? null
      : (['booked', 'in_transit', 'delivered', 'partial_delivered', 'returned', 'cancelled', 'unknown'].includes(normalizedStatus)
        ? normalizedStatus as CourierProviderStatus
        : 'unknown');
    return {
      ...event,
      providerEventId: clean(event.providerEventId) ?? 'unknown',
      eventType: clean(event.eventType) ?? 'unknown',
      consignmentId: clean(event.consignmentId),
      invoice: clean(event.invoice),
      trackingCode: clean(event.trackingCode),
      status: clean(event.status),
      normalizedStatus: safeNormalizedStatus,
      note: clean(event.note),
      occurredAt: clean(event.occurredAt),
      codAmount: event.codAmount === undefined ? undefined : clean(event.codAmount),
      deliveryCharge: event.deliveryCharge === undefined ? undefined : clean(event.deliveryCharge),
      payload: sanitizeSteadfastPayload(event.payload, credentials),
    };
  },

  // Steadfast payout routes are `/payments` and `/payments/{payment_id}`.
  async listPayments(credentials: CourierCredentials, options: CourierPaymentListOptions = {}): Promise<CourierPaymentSummary[]> {
    const payments: CourierPaymentSummary[] = [];
    const firstPage = Number.isInteger(options.page) && (options.page ?? 0) > 0 ? options.page! : 1;
    const singlePage = options.page !== undefined;
    const finalPage = singlePage ? firstPage : firstPage + MAX_STEADFAST_PAYMENT_PAGES - 1;
    for (let page = firstPage; page <= finalPage; page += 1) {
      const response = await callJson(credentials, '/payments', 'GET', undefined, {
        query: page > 1 ? { page: String(page) } : {},
      });
      const rawRows = paymentListRows(response);
      if (!rawRows) throw new CourierIntegrationError('steadfast', 'Steadfast payment list did not include a payment-row collection.');
      const rows = rawRows.map(asObject);
      if (rows.some((row) => !row)) throw new CourierIntegrationError('steadfast', 'Steadfast payment list contains a malformed payment row.');
      for (const row of rows as SteadfastBody[]) {
        const rawPaymentId = steadfastPaymentId(row);
        // Preserve malformed list entries so the payment service can reject the
        // entire sync atomically instead of silently importing only some batches.
        payments.push({
          paymentId: rawPaymentId ?? '',
          status: steadfastPaymentStatus(row) ?? 'unknown',
          statusLabel: asString(row.status_label),
          method: asString(row.method),
          createdAt: asString(row.created_at),
          readyAt: asString(row.ready_at),
          paidAt: asString(row.paid_at),
          amount: paymentMoney(row, ['total_received', 'totalReceived', 'received_amount', 'receivedAmount', 'total', 'amount']),
          total: paymentMoney(row, ['total']),
          // Steadfast uses `amount` for collected value when the batch response
          // also separates the net payout as `total`.
          totalCollected: paymentMoney(row, ['total_collected', 'totalCollected', 'total_collection', 'totalCollection', 'total_amount', 'totalAmount', 'collected_amount', 'collectedAmount', 'amount_collected', 'amountCollected', 'amount']),
          totalReceived: paymentMoney(row, ['total_received', 'totalReceived', 'received_amount', 'receivedAmount', 'total', 'amount']),
          totalOrderCount: asFiniteNumber(row.total_order_count ?? row.totalOrderCount ?? row.total_orders ?? row.totalOrders ?? row.consignment_count ?? row.consignmentCount),
          dueBills: asFiniteNumber(row.due_bill_count ?? row.dueBillCount ?? row.due_bills_count ?? row.dueBillsCount),
          paidBills: asFiniteNumber(row.paid_bill_count ?? row.paidBillCount ?? row.paid_bills_count ?? row.paidBillsCount),
          responsePayload: row,
        });
      }
      const data = asObject(response?.data);
      const pageInfo = asObject(response?.meta) ?? asObject(response?.pagination) ?? asObject(data?.meta);
      const lastPage = asFiniteNumber(pageInfo?.last_page ?? pageInfo?.total_pages);
      if (singlePage || rows.length === 0 || (lastPage !== null && page >= lastPage)) break;
      if (page === finalPage) {
        throw new CourierIntegrationError('steadfast', `Steadfast payment list exceeded the ${MAX_STEADFAST_PAYMENT_PAGES}-page sync limit. Nothing was imported.`);
      }
    }
    return payments;
  },

  async fetchPayment(credentials: CourierCredentials, paymentId: string): Promise<CourierPaymentSnapshot> {
    const canonicalId = normalizeSteadfastPaymentId(paymentId);
    const requestId = steadfastPaymentRequestId(canonicalId);
    const response = await callJson(credentials, `/payments/${encodeURIComponent(requestId)}`, 'GET');
    const body = unwrapObject(response);
    if (!body) throw new CourierIntegrationError('steadfast', 'Steadfast returned an empty payment response.');
    const rowKeys = ['consignments', 'parcels', 'orders', 'data'];
    if (!hasRowsContainer(body, rowKeys)) {
      throw new CourierIntegrationError('steadfast', 'Steadfast payment detail did not include its associated order rows.');
    }
    const parcelRows = responseRows(body, rowKeys);
    const consignments: CourierPaymentConsignment[] = parcelRows.map((row) => {
      const consignmentId = asString(row.consignment_id) ?? asString(row.consignmentId);
      const invoice = asString(row.invoice);
      const trackingCode = asString(row.tracking_code) ?? asString(row.trackingCode);
      const reference = invoice ?? consignmentId ?? trackingCode ?? asString(row.reference) ?? '';
      const totalLot = asFiniteNumber(row.total_lot ?? row.totalLot);
      const exchange = typeof row.exchange === 'boolean' ? (row.exchange ? 'Yes' : 'No') : asString(row.exchange);
      return {
        consignmentId,
        reference,
        invoice,
        trackingCode,
        trackingLink: asString(row.tracking_link) ?? asString(row.tracking_url) ?? asString(row.trackingUrl),
        recipientName: asString(row.recipient_name) ?? asString(row.recipientName),
        recipientPhone: asString(row.recipient_phone) ?? asString(row.recipientPhone),
        recipientAddress: asString(row.recipient_address) ?? asString(row.recipientAddress),
        totalLot,
        codAmount: paymentMoney(row, ['cod_amount', 'codAmount']),
        exchange,
        status: asString(row.delivery_status) ?? asString(row.deliveryStatus) ?? asString(row.parcel_status) ?? asString(row.parcelStatus) ?? asString(row.status),
        note: asString(row.note) ?? asString(row.tracking_message) ?? asString(row.trackingMessage) ?? asString(row.message),
        createdAt: asString(row.created_at) ?? asString(row.createdAt),
        updatedAt: asString(row.updated_at) ?? asString(row.updatedAt),
        // Keep COD due distinct from collection; only explicit collection or received fields count here.
        collectedAmount: paymentMoney(row, [
          'collected_amount', 'collectedAmount', 'total_collected', 'totalCollected',
          'total_collection', 'totalCollection', 'collection_amount', 'collectionAmount',
          'amount_collected', 'amountCollected', 'received_amount', 'receivedAmount',
        ]),
        // Only an explicit row-level fee maps to this consignment; the batch
        // delivery charge is parsed separately and is never divided among rows.
        deliveryCharge: paymentMoney(row, ['delivery_charge', 'deliveryCharge', 'delivery_fee', 'deliveryFee']),
        codCharge: paymentMoney(row, ['cod_charge', 'codCharge', 'cod_fee', 'codFee']),
        otherCharge: paymentMoney(row, ['other_charge', 'otherCharge', 'additional_charge', 'additionalCharge']),
        returnCharge: paymentMoney(row, ['return_charge', 'returnCharge']),
        responsePayload: row,
      };
    });
    if (consignments.some((row) => !row.reference)) {
      throw new CourierIntegrationError('steadfast', 'Steadfast payment detail contains an order row without any usable reference.');
    }

    const resolvedPaymentId = steadfastPaymentId(body, canonicalId) ?? canonicalId;
    const totalReceived = paymentMoney(body, ['total_received', 'totalReceived', 'received_amount', 'receivedAmount', 'total', 'amount']);
    if (totalReceived === null) throw new CourierIntegrationError('steadfast', 'Steadfast payment detail did not include a documented total received.');
    return {
      paymentId: normalizeSteadfastPaymentId(resolvedPaymentId),
      status: steadfastPaymentStatus(body) ?? 'unknown',
      statusLabel: asString(body.status_label) ?? asString(body.statusLabel),
      method: asString(body.method) ?? asString(body.payment_method) ?? asString(body.paymentMethod),
      createdAt: asString(body.created_at) ?? asString(body.createdAt),
      readyAt: asString(body.ready_at) ?? asString(body.readyAt),
      paidAt: asString(body.paid_at) ?? asString(body.paidAt),
      amount: totalReceived,
      total: paymentMoney(body, ['total']),
      // Steadfast's `amount` is the collected total when `total` separately
      // reports the net payout; explicitly named collection fields take priority.
      totalCollected: paymentMoney(body, [
        'total_collected', 'totalCollected', 'total_collection', 'totalCollection',
        'total_amount', 'totalAmount', 'collected_amount', 'collectedAmount',
        'amount_collected', 'amountCollected', 'amount',
      ]),
      totalReceived,
      charges: paymentMoney(body, ['charges']),
      totalOrderCount: asFiniteNumber(body.total_order_count ?? body.totalOrderCount ?? body.total_orders ?? body.totalOrders ?? body.consignment_count ?? body.consignmentCount) ?? parcelRows.length,
      dueBills: asFiniteNumber(body.due_bill_count ?? body.dueBillCount ?? body.due_bills_count ?? body.dueBillsCount),
      paidBills: asFiniteNumber(body.paid_bill_count ?? body.paidBillCount ?? body.paid_bills_count ?? body.paidBillsCount),
      // Payment-level fee breakdowns are distinct from the aggregate `charges` value.
      deliveryCharge: paymentMoney(body, ['delivery_charge', 'deliveryCharge', 'delivery_fee', 'deliveryFee']),
      codCharge: paymentMoney(body, ['cod_charge', 'codCharge', 'cod_fee', 'codFee']),
      otherCharge: paymentMoney(body, ['other_charge', 'otherCharge', 'additional_charge', 'additionalCharge']),
      returnCharge: paymentMoney(body, ['return_charge', 'returnCharge']),
      consignments,
      responsePayload: response,
    };
  },

  async getBalance(credentials) {
    return callJson(credentials, '/get_balance', 'GET');
  },

  async getParcelStates(credentials) {
    return callJson(credentials, '/parcel_states', 'GET');
  },

  async getParcelsByState(credentials, state, options = {}) {
    const supported = new Set(['in_review', 'delivery_processing', 'cod_processing', 'return_requests']);
    if (!supported.has(state)) throw new CourierIntegrationError('steadfast', 'Choose a supported Steadfast parcel state.');
    return callJson(credentials, `/parcel_states/${encodeURIComponent(state)}`, 'GET', undefined, { query: normalizePageOptions(options) });
  },

  async getStats(credentials, query = {}) {
    return callJson(credentials, '/stats', 'GET', undefined, { query });
  },

  async createPickupRequest(credentials, request) {
    if (!request.address || !request.contactPhone || !request.addressId || !request.policeStationId) {
      throw new CourierIntegrationError('steadfast', 'Pickup requests need a saved address, police station, address text and contact number.');
    }
    if (request.address.length > 490 || request.note && request.note.length > 480 || request.contactPhone.length > 40) {
      throw new CourierIntegrationError('steadfast', 'Check pickup details: the address, note or contact number exceeds Steadfast limits.');
    }
    const payload: PickupRequest = {
      address_id: request.addressId,
      police_station_id: request.policeStationId,
      address: request.address,
      contact_number: request.contactPhone,
      ...(request.note ? { note: request.note } : {}),
      ...(request.estimatedQuantity !== undefined ? { estim_qty: request.estimatedQuantity } : {}),
    };
    return callJson(credentials, '/create_pickup_request', 'POST', payload);
  },

  async createReturnRequest(credentials, request) {
    if (!request.consignmentId && !request.invoice && !request.trackingCode) {
      throw new CourierIntegrationError('steadfast', 'Choose a consignment ID, invoice or tracking code for the return request.');
    }
    const payload: ReturnRequest = {
      ...(request.consignmentId ? { consignment_id: request.consignmentId } : {}),
      ...(request.invoice ? { invoice: request.invoice } : {}),
      ...(request.trackingCode ? { tracking_code: request.trackingCode } : {}),
      ...(request.reason ? { reason: request.reason } : {}),
    };
    return callJson(credentials, '/create_return_request', 'POST', payload);
  },

  async getReturnRequests(credentials, options = {}) {
    return callJson(credentials, '/get_return_requests', 'GET', undefined, { query: normalizePageOptions(options) });
  },

  async getReturnRequest(credentials, id) {
    return callJson(credentials, `/get_return_request/${encodeURIComponent(String(id))}`, 'GET');
  },

  async getPoliceStations(credentials, forceRefresh = false) {
    const key = baseUrl(credentials);
    const cached = policeStationCache.get(key);
    if (!forceRefresh && cached && cached.expiresAt > Date.now()) return cached.payload;
    const payload = await callJson(credentials, '/police_stations', 'GET');
    policeStationCache.set(key, { payload, expiresAt: Date.now() + POLICE_STATION_CACHE_MS });
    return payload;
  },

  async fraudCheck(credentials, phone) {
    if (!isValidPhone(phone)) throw new CourierIntegrationError('steadfast', 'Enter a valid Bangladeshi mobile number for the Steadfast fraud check.');
    const payload = await callJson(credentials, `/fraud_check/score/${encodeURIComponent(phone.trim())}`, 'GET');
    return parseFraudCheck(payload);
  },

  async statusByConsignmentId(credentials, id) {
    return callJson(credentials, `/status_by_cid/${encodeURIComponent(String(id))}`, 'GET');
  },

  async statusWithReturnByConsignmentId(credentials, id) {
    return callJson(credentials, `/status_with_return_status_by_cid/${encodeURIComponent(String(id))}`, 'GET');
  },

  async statusByInvoice(credentials, invoice) {
    return callJson(credentials, `/status_by_invoice/${encodeURIComponent(invoice)}`, 'GET');
  },

  async statusByTrackingCode(credentials, trackingCode) {
    return callJson(credentials, `/status_by_trackingcode/${encodeURIComponent(trackingCode)}`, 'GET');
  },

  async trackingsByInvoice(credentials, invoice) {
    return callJson(credentials, `/trackings_by_invoice/${encodeURIComponent(invoice)}`, 'GET');
  },
};

/** Preserve the complete Steadfast payment identifier, including prefixes and letters. */
export function normalizeSteadfastPaymentId(value: string): string {
  return value.trim();
}

/** Interpret the documented fraud response without turning null ratios into zero. */
export function parseFraudCheck(payload: unknown): CourierFraudCheck {
  const row = unwrapObject(asObject(payload)) ?? {};
  return {
    deliveryRatio: asFiniteNumber(row.delivery_ratio),
    cancellationRatio: asFiniteNumber(row.cancellation_ratio),
    volumeBand: asString(row.volume_band),
    volumeRange: asString(row.volume_range),
    deliveredCount: asFiniteNumber(row.delivered_count),
    cancelledCount: asFiniteNumber(row.cancelled_count),
    totalReports: asFiniteNumber(row.total_reports),
    fraudCategories: row.fraud_categories ?? null,
    // The merchant-specific service has scoring disabled. Never infer a score.
    score: null,
    level: null,
    reasons: [],
    scoringDisabled: true,
    doubtfulReports: asFiniteNumber(row.doubtful_reports),
    raw: payload,
  };
}
