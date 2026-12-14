import 'server-only';

import { createHmac, timingSafeEqual } from 'node:crypto';
import type { CourierStatus } from '@prisma/client';
import { IntegrityError } from '@/lib/errors';
import { toCourierStatus } from '@/integrations/courier/status-map';

/**
 * Minimal Steadfast API client.
 *
 * Only the calls the application actually uses are implemented: create an
 * order, check a consignment's status, and cancel a consignment. The client is
 * transport-only — business rules live in the courier service.
 *
 * Auth: Steadfast uses two headers, `Api-Key` and `Secret-Key`. Credentials are
 * read from the database (CourierAccount), never from the frontend.
 */

export const STEADFAST_DEFAULT_BASE_URL = 'https://portal.packzy.com/api/v1';

export class SteadfastError extends Error {
  constructor(
    message: string,
    readonly status: number | null = null,
    readonly body: unknown = null,
    readonly retryable = false,
  ) {
    super(message);
    this.name = 'SteadfastError';
  }
}

export type SteadfastCredentials = { apiKey: string; secretKey: string; baseUrl?: string | null };

export type SteadfastCreateOrderInput = {
  invoice: string;
  recipient_name: string;
  recipient_phone: string;
  recipient_address: string;
  cod_amount: number;
  note?: string;
};

export type SteadfastCreateOrderResult = {
  consignmentId: string | null;
  trackingCode: string | null;
  status: string;
  raw: unknown;
};

export type SteadfastStatusResult = {
  status: string | null;
  deliveryStatus: string | null;
  trackingCode: string | null;
  raw: unknown;
};

const asObject = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

const asString = (value: unknown): string | null => {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
};

async function request(credentials: SteadfastCredentials, path: string, init: RequestInit = {}, timeoutMs = 20_000): Promise<unknown> {
  const base = (credentials.baseUrl || STEADFAST_DEFAULT_BASE_URL).replace(/\/$/, '');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${base}${path}`, {
      ...init,
      signal: controller.signal,
      headers: {
        'api-key': credentials.apiKey,
        'secret-key': credentials.secretKey,
        'content-type': 'application/json',
        accept: 'application/json',
        ...(init.headers ?? {}),
      },
      cache: 'no-store',
    });
    const text = await response.text();
    let parsed: unknown = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      /* keep raw text */
    }
    if (!response.ok) {
      const body = asObject(parsed);
      const message = asString(body?.message) ?? asString(body?.error) ?? `Steadfast returned HTTP ${response.status}.`;
      throw new SteadfastError(message, response.status, parsed, response.status >= 500 || response.status === 429);
    }
    return parsed;
  } catch (error) {
    if (error instanceof SteadfastError) throw error;
    if (error instanceof Error && error.name === 'AbortError') {
      throw new SteadfastError('The courier did not respond in time. Try again; if the booking succeeded the courier will not create a duplicate.', null, null, true);
    }
    throw new SteadfastError(error instanceof Error ? error.message : 'The courier request failed.', null, null, true);
  } finally {
    clearTimeout(timer);
  }
}

export async function createSteadfastOrder(
  credentials: SteadfastCredentials,
  input: SteadfastCreateOrderInput,
): Promise<SteadfastCreateOrderResult> {
  const payload = await request(credentials, '/create_order', {
    method: 'POST',
    body: JSON.stringify({
      invoice: input.invoice,
      recipient_name: input.recipient_name,
      recipient_phone: input.recipient_phone,
      recipient_address: input.recipient_address,
      cod_amount: input.cod_amount,
      note: input.note ?? '',
    }),
  });
  const body = asObject(payload);
  const consignment = asObject(body?.consignment);
  const consignmentId = asString(body?.consignment_id) ?? asString(consignment?.consignment_id);
  const trackingCode = asString(body?.tracking_code) ?? asString(consignment?.tracking_code);
  // `consignment.status` is the real consignment status ("in_review", ...).
  // The top-level `status` is Steadfast's HTTP-style result code (200), so it
  // is only used when the consignment object is absent and it is not numeric.
  const topLevelStatus = body?.status;
  const status =
    asString(consignment?.status) ??
    (typeof topLevelStatus === 'string' && !/^\d+$/.test(topLevelStatus) ? topLevelStatus : null) ??
    'BOOKED';
  if (!consignmentId && !trackingCode) {
    throw new SteadfastError(asString(body?.message) ?? 'The courier did not return a consignment id.', null, payload);
  }
  return { consignmentId, trackingCode, status, raw: payload };
}

export async function fetchSteadfastStatus(credentials: SteadfastCredentials, consignmentId: string): Promise<SteadfastStatusResult> {
  const payload = await request(credentials, `/status_by_cid/${encodeURIComponent(consignmentId)}`, { method: 'GET' });
  const body = asObject(payload);
  const delivery = asObject(body?.delivery_status);
  return {
    status: asString(body?.status) ?? asString(delivery?.status),
    deliveryStatus: asString(body?.delivery_status) ?? asString(delivery?.status) ?? asString(delivery?.name),
    trackingCode: asString(body?.tracking_code),
    raw: payload,
  };
}

export async function cancelSteadfastOrder(credentials: SteadfastCredentials, consignmentId: string): Promise<unknown> {
  return request(credentials, `/cancel_order/${encodeURIComponent(consignmentId)}`, { method: 'POST' });
}

/**
 * Maps a Steadfast status string onto the internal courier enum.
 *
 * The raw value is always stored alongside the normalized one; this function
 * only decides what the courier dimension shows. Approval-pending and
 * ambiguous values deliberately fall back to UNKNOWN so an unconfirmed courier
 * update is never shown as a completed outcome.
 */
export function normalizeSteadfastStatus(value: string | null | undefined): CourierStatus {
  return toCourierStatus(value);
}

/**
 * Verifies a webhook signature.
 *
 * Steadfast's webhook setup is configured in their dashboard; the shared token
 * is compared with a constant-time HMAC comparison. When no secret is configured
 * the webhook route rejects every call instead of accepting unauthenticated
 * events.
 */
export function verifyWebhookSignature(secret: string | null | undefined, payload: string, signature: string | null): boolean {
  if (!secret || !signature) return false;
  const normalizedSignature = signature.trim().replace(/^sha256=/, '');
  const expected = createHmac('sha256', secret).update(payload, 'utf8').digest('hex');
  const provided = Buffer.from(normalizedSignature, 'utf8');
  const comparison = Buffer.from(expected, 'utf8');
  if (provided.length !== comparison.length) return false;
  return timingSafeEqual(provided, comparison);
}

export class WebhookAuthError extends IntegrityError {
  constructor(message = 'The webhook signature is missing or invalid.') {
    super(message, { code: 'WEBHOOK_AUTH' });
  }
}
