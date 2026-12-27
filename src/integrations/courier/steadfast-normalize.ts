import { createHash, timingSafeEqual } from 'node:crypto';

import type { SteadfastBody } from './steadfast-transport';
import type {
  CourierCredentials,
  CourierFraudCategory,
  CourierFraudCheck,
  CourierProviderStatus,
  CourierTrackingEvent,
} from '@/integrations/courier/types';

/** Steadfast's versioned API root. Deployments may override this per account or by env. */
export const asObject = (value: unknown): SteadfastBody | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as SteadfastBody) : null;

export const asString = (value: unknown): string | null => {
  if (typeof value === 'string' && value.trim().length > 0) return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
};

export const asFiniteNumber = (value: unknown): number | null => {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  if (typeof value === 'string' && !value.trim()) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};

export const moneyString = (value: unknown): string | null => {
  const number = asFiniteNumber(value);
  return number === null ? null : number.toFixed(2);
};

export function paymentMoney(row: SteadfastBody, keys: string[]): string | null {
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

export const asRows = (value: unknown): SteadfastBody[] => (Array.isArray(value) ? value.map(asObject).filter((row): row is SteadfastBody => row !== null) : []);

export function steadfastPaymentId(row: SteadfastBody, fallback?: string): string | null {
  const candidates = [asString(row.payment_id), asString(row.paymentId), asString(row.id)].filter((value): value is string => Boolean(value));
  const displayId = candidates.find((value) => /^SFC[-_ ]?[A-Za-z0-9][A-Za-z0-9._/-]*$/i.test(value));
  return displayId ? normalizeSteadfastPaymentId(displayId) : candidates[0] ?? fallback ?? null;
}

/** Steadfast payout routes accept the numeric part of display IDs such as SFC-88213. */
export function steadfastPaymentRequestId(value: string): string {
  const canonical = normalizeSteadfastPaymentId(value);
  const match = /^(?:SFC[-_ ]?)?(\d+)$/i.exec(canonical);
  return match?.[1] ?? canonical;
}

export function steadfastPaymentStatus(row: SteadfastBody): string | null {
  return asString(row.payment_status) ?? asString(row.paymentStatus) ?? asString(row.status_label) ?? asString(row.statusLabel)
    ?? (typeof row.status === 'string' ? asString(row.status) : null);
}

export function responseRows(body: SteadfastBody | null, keys: string[] = ['data', 'payments']): SteadfastBody[] {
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

export function hasRowsContainer(body: SteadfastBody | null, keys: string[]): boolean {
  if (!body) return false;
  return keys.some((key) => {
    if (Array.isArray(body[key])) return true;
    const nested = asObject(body[key]);
    return Boolean(nested && ['data', 'items', 'results'].some((nestedKey) => Array.isArray(nested[nestedKey])));
  });
}

export function paymentListRows(body: SteadfastBody | null, depth = 0): unknown[] | null {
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

export function unwrapObject(body: SteadfastBody | null): SteadfastBody | null {
  if (!body) return null;
  const nested = asObject(body.data) ?? asObject(body.payment) ?? asObject(body.consignment);
  return nested ? unwrapObject(nested) : body;
}

export function safeJson(text: string): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return { raw: text.slice(0, 1000) };
  }
}

export function redact(value: unknown, secrets: Array<string | null | undefined>): unknown {
  /*
   * Only plausible credential values literal-redact: a 1-character "secret"
   * (e.g. a non-secret settings field like delivery type "1" riding along in
   * the fields map) would otherwise corrupt every payload containing that
   * character. Secret-shaped keys are still redacted by name below.
   */
  const safeSecrets = secrets.filter((secret): secret is string => typeof secret === 'string' && secret.length >= 4);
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

export function messageFrom(body: SteadfastBody | null): string | null {
  return asString(body?.message) ?? asString(body?.error_description) ?? asString(body?.error);
}

export function apiCodeFrom(body: SteadfastBody | null): string | null {
  return asString(body?.error_code) ?? asString(body?.code) ?? asString(body?.error);
}

export function fieldErrorsFrom(value: unknown): Record<string, string[]> | undefined {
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

export function statusMessage(status: number | null, code: string | null, fallback: string): { message: string; retryable: boolean } {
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

/** Steadfast raw status strings are translated here, never in application services. */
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

export function normalizeSteadfastStatus(raw: string | null | undefined): CourierProviderStatus {
  if (!raw) return 'unknown';
  const key = raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
  return STEADFAST_STATUS_ALIASES[key] ?? 'unknown';
}

export function extractStatus(row: SteadfastBody | null): string | null {
  return asString(row?.delivery_status) ?? asString(row?.parcel_status) ?? asString(row?.status);
}

export function extractReturnStatus(row: SteadfastBody | null): string | null {
  return asString(row?.return_status) ?? asString(row?.returnStatus);
}

export function eventFromTrackingRow(row: SteadfastBody): CourierTrackingEvent {
  const rawStatus = asString(row.delivery_status) ?? asString(row.status) ?? 'unknown';
  return {
    at: asString(row.updated_at) ?? asString(row.created_at) ?? asString(row.event_time) ?? '',
    status: normalizeSteadfastStatus(rawStatus),
    rawStatus,
    note: asString(row.tracking_message) ?? asString(row.message) ?? asString(row.note),
    payload: row,
  };
}

export function timestampMillis(value: string): number {
  const parsed = Date.parse(value.replace(' ', 'T'));
  return Number.isFinite(parsed) ? parsed : 0;
}

export function safeWebhookKey(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function compareText(provided: string, expected: string): boolean {
  const left = Buffer.from(provided);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}

export const policeStationCache = new Map<string, { expiresAt: number; payload: unknown }>();

/** Preserve the complete Steadfast payment identifier, including prefixes and letters. */
export function normalizeSteadfastPaymentId(value: string): string {
  return value.trim();
}

/** `doubtful_reports` is a boolean flag. `false` is a real answer — never coerce it to null or 0. */
export function asBooleanFlag(value: unknown): boolean | null {
  if (typeof value === 'boolean') return value;
  if (value === 'true') return true;
  if (value === 'false') return false;
  return null;
}

/**
 * Validate `fraud_categories` into `{ code, count }` rows, worst-first
 * (descending count; ties keep provider order). The category sum need not
 * equal `total_reports` — older reports may carry no category — so nothing
 * is reconciled or dropped to force a match.
 */
export function parseFraudCategories(value: unknown): CourierFraudCategory[] | null {
  if (!Array.isArray(value)) return null;
  const categories: CourierFraudCategory[] = [];
  for (const entry of value) {
    const row = asObject(entry);
    if (!row) continue;
    const code = asString(row.code) ?? asString(row.category) ?? asString(row.name);
    if (!code) continue;
    categories.push({ code, count: asFiniteNumber(row.count) ?? 0 });
  }
  return categories
    .map((category, index) => ({ category, index }))
    .sort((a, b) => b.category.count - a.category.count || a.index - b.index)
    .map(({ category }) => category);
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
    fraudCategories: parseFraudCategories(row.fraud_categories),
    // The merchant-specific service has scoring disabled. Never infer a score.
    score: null,
    level: null,
    reasons: [],
    scoringDisabled: true,
    doubtfulReports: asBooleanFlag(row.doubtful_reports),
    raw: payload,
  };
}