import { CourierIntegrationError } from '@/integrations/courier/types';
import { asObject, asString, redact, safeJson, apiCodeFrom, statusMessage, fieldErrorsFrom } from './steadfast-normalize';
import type {
  CourierCredentials,
  CourierPaymentListOptions,
  CourierPaymentSnapshot,
  CourierFraudCheck,
  CourierPageOptions,
  CourierPaymentSummary,
  CourierPickupRequest,
  CourierProvider,
  CourierReturnRequest,
} from '@/integrations/courier/types';

/** Steadfast's versioned API root. Deployments may override this per account or by env. */
export const STEADFAST_DEFAULT_BASE_URL = 'https://portal.packzy.com/api/v1';
export const MAX_BULK_ORDERS = 500;
export const MAX_STEADFAST_PAYMENT_PAGES = 100;
export const POLICE_STATION_CACHE_MS = 6 * 60 * 60 * 1000;

export type SteadfastBody = Record<string, unknown>;
export type PageOptions = CourierPageOptions;
export type PickupRequest = {
  address_id: string | number;
  police_station_id: string | number;
  address: string;
  contact_number: string;
  note?: string;
  estim_qty?: number;
};
export type ReturnRequest = {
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

export function baseUrl(credentials: CourierCredentials): string {
  const configured = credentials.baseUrl?.trim() || process.env.STEADFAST_API_BASE_URL?.trim() || STEADFAST_DEFAULT_BASE_URL;
  return configured.replace(/\/+$/, '');
}

export function assertBaseUrl(credentials: CourierCredentials): void {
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

export async function callJson(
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
    const secrets: Array<string | null | undefined> = [credentials.apiKey, credentials.secretKey, credentials.baseUrl, credentials.webhookSecret, credentials.paymentApiPath, ...Object.values(credentials.fields ?? {})];
    const providerCode = apiCodeFrom(parsed)?.trim().toUpperCase() ?? null;
    const knownCodes = new Set(['THIS_INVOICE_ALREADY_EXISTS', 'SERVICE_TEMPORARILY_SUSPENDED', 'SERVICE_AVAILABILITY_UNAVAILABLE']);
    const code = providerCode && knownCodes.has(providerCode) ? providerCode : null;
    const generic = `Steadfast returned HTTP ${response.status}.`;
    const failure = statusMessage(response.status, code, generic);
    const sanitizedErrors = redact(parsed?.errors ?? parsed?.validation_errors, secrets);
    const errors = fieldErrorsFrom(sanitizedErrors);
    /*
     * For the two SERVICE_* outcomes Steadfast's own public message is the
     * authoritative staff-facing explanation (e.g. which destination is
     * suspended), so preserve it — redacted — instead of replacing it with
     * generic copy. Other failures keep the curated status messages.
     */
    const providerMessage = code === 'SERVICE_TEMPORARILY_SUSPENDED' || code === 'SERVICE_AVAILABILITY_UNAVAILABLE'
      ? (redact(asString(parsed?.message), secrets) as string | null)
      : null;
    throw new CourierIntegrationError(
      'steadfast',
      providerMessage?.trim() ? providerMessage : failure.message,
      response.status,
      redact(parsed, secrets),
      { code, retryable: failure.retryable, fieldErrors: errors },
    );
  }
  return parsed ? (redact(parsed, [credentials.apiKey, credentials.secretKey, credentials.baseUrl, credentials.webhookSecret, credentials.paymentApiPath, ...Object.values(credentials.fields ?? {})]) as SteadfastBody) : null;
}

export function normalizePageOptions(options: PageOptions = {}): Record<string, string> {
  const page = Number.isInteger(options.page) && (options.page ?? 0) > 0 ? options.page! : 1;
  const requested = Number.isInteger(options.perPage) ? options.perPage! : 20;
  const perPage = Math.min(Math.max(requested, 1), 100);
  return { page: String(page), per_page: String(perPage), sort: options.sort === 'asc' ? 'asc' : 'desc' };
}
