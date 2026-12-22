import 'server-only';

import { createHash } from 'node:crypto';
import type { Prisma, WebhookAuthentication, WebhookRequestOutcome } from '@prisma/client';
import { prisma } from '@/lib/db';
import type { CourierWebhookChangeSummary } from './courier-webhook-result';
import { can } from '@/lib/auth/authorize';

/**
 * Persistence for courier webhook request attempts.
 *
 * A provider delivery is recorded here before anything about it is trusted, so
 * rejected attempts (bad signature, malformed JSON, unknown provider) survive
 * exactly like processed ones. One row per HTTP delivery; the logical provider
 * event lives in `CourierEvent` and is linked when one is identified.
 */

export const COURIER_WEBHOOK_ENDPOINT_PREFIX = '/api/courier/webhook';

/** Requests larger than this are refused before they are buffered. */
export const MAX_COURIER_WEBHOOK_BYTES = 256 * 1024;

export function courierWebhookEndpoint(provider: string): string {
  return `${COURIER_WEBHOOK_ENDPOINT_PREFIX}/${provider.trim().toLowerCase()}`;
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

/**
 * Headers worth keeping for an audit. This is an allowlist on purpose: dumping
 * every incoming header would store cookies, proxy chatter and provider
 * credentials we must never retain.
 */
const ALLOWED_HEADERS = [
  'content-type',
  'content-length',
  'user-agent',
  'accept',
  'idempotency-key',
  'x-signature',
  'x-demo-signature',
  'x-webhook-token',
] as const;

const HEADER_LIMITS: Record<string, number> = {
  'content-type': 150,
  'content-length': 20,
  'user-agent': 300,
  accept: 200,
  'idempotency-key': 200,
  'x-signature': 128,
  'x-demo-signature': 128,
  'x-webhook-token': 128,
};

function clamp(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

/**
 * Transport headers with credentials removed. The Authorization value is
 * reduced to a marker: only its presence and the adapter's verification result
 * are kept, never the bearer token itself.
 */
export function sanitizeCourierWebhookHeaders(headers: Headers): Prisma.InputJsonObject {
  const entries: Record<string, string> = {};
  for (const name of ALLOWED_HEADERS) {
    const value = headers.get(name);
    if (value === null) continue;
    entries[name] = clamp(value.trim(), HEADER_LIMITS[name] ?? 200);
  }
  const authorization = headers.get('authorization');
  if (authorization !== null) {
    const scheme = authorization.trim().split(/\s+/)[0]?.slice(0, 20) ?? '';
    entries.authorization = scheme ? `${scheme} [redacted]` : '[redacted]';
  }
  return entries as Prisma.InputJsonObject;
}

/** Whether the deployment says an upstream proxy overwrites client IP headers. */
export function courierWebhookTrustedProxy(): boolean {
  return process.env.COURIER_WEBHOOK_TRUST_PROXY?.trim().toLowerCase() === 'true';
}

const IP_PATTERN = /^[0-9a-fA-F.:]{3,45}$/;

/**
 * Remote address for the audit trail. Only read when the deployment declares a
 * trusted proxy; otherwise the header could be attacker-supplied and is ignored.
 */
export function courierWebhookRemoteIp(headers: Headers): string | null {
  if (!courierWebhookTrustedProxy()) return null;
  const forwarded = headers.get('x-forwarded-for')?.split(',')[0]?.trim()
    ?? headers.get('x-real-ip')?.trim()
    ?? null;
  return forwarded && forwarded.length <= 64 && IP_PATTERN.test(forwarded) ? forwarded : null;
}

const AUTHENTICATION_HEADERS = ['authorization', 'x-signature', 'x-demo-signature', 'x-webhook-token'] as const;

/** Which credential headers arrived, so a rejection can explain what was missing. */
export function courierWebhookCredentialPresence(headers: Headers): {
  authorizationProvided: boolean;
  signatureProvided: boolean;
} {
  return {
    authorizationProvided: Boolean(headers.get('authorization')?.trim()),
    signatureProvided: AUTHENTICATION_HEADERS
      .filter((name) => name !== 'authorization')
      .some((name) => Boolean(headers.get(name)?.trim())),
  };
}

export type CourierWebhookRequestContext = {
  provider: string;
  endpoint: string;
  /** `POST` for a provider delivery, `RETRY` for a staff replay of a stored event. */
  httpMethod: 'POST' | 'RETRY';
  headers: Headers;
  contentLength?: number | null;
  receivedAt?: Date;
};

export type NewCourierWebhookRequest = CourierWebhookRequestContext & {
  rawBody?: string | null;
  rawBodyHash?: string | null;
  bodyBytes?: number | null;
  bodyTruncated?: boolean;
  jsonParsed?: boolean;
  parseError?: string | null;
};

/** Stores the attempt as early as it is identifiable; completion follows. */
export async function createCourierWebhookRequest(input: NewCourierWebhookRequest): Promise<string> {
  const presence = courierWebhookCredentialPresence(input.headers);
  const row = await prisma.courierWebhookRequest.create({
    data: {
      provider: input.provider,
      endpoint: input.endpoint,
      httpMethod: input.httpMethod,
      contentType: input.headers.get('content-type')?.trim().slice(0, 150) ?? null,
      userAgent: input.headers.get('user-agent')?.trim().slice(0, 300) ?? null,
      idempotencyKey: input.headers.get('idempotency-key')?.trim().slice(0, 200) || null,
      remoteIp: courierWebhookRemoteIp(input.headers),
      contentLength: input.contentLength ?? null,
      headers: sanitizeCourierWebhookHeaders(input.headers),
      authorizationProvided: presence.authorizationProvided,
      signatureProvided: presence.signatureProvided,
      rawBody: input.rawBody ?? null,
      rawBodyHash: input.rawBodyHash ?? null,
      bodyTruncated: input.bodyTruncated ?? false,
      bodyBytes: input.bodyBytes ?? null,
      jsonParsed: input.jsonParsed ?? false,
      parseError: input.parseError ?? null,
      ...(input.receivedAt ? { receivedAt: input.receivedAt } : {}),
    },
    select: { id: true },
  });
  return row.id;
}

export type CourierWebhookRequestCompletion = {
  outcome: WebhookRequestOutcome;
  httpStatus: number;
  message?: string | null;
  errorCode?: string | null;
  authentication?: WebhookAuthentication;
  jsonParsed?: boolean;
  parseError?: string | null;
  providerEventId?: string | null;
  eventType?: string | null;
  consignmentId?: string | null;
  invoice?: string | null;
  courierEventId?: string | null;
  orderId?: string | null;
  changeSummary?: Prisma.InputJsonValue | null;
  processingStartedAt?: Date | null;
  processingFinishedAt?: Date | null;
  durationMs?: number | null;
};

function truncate(value: string | null | undefined, max: number): string | null {
  if (value === null || value === undefined) return null;
  return clamp(value, max);
}

/**
 * Finishes an attempt. Every nullable field is only written when the caller
 * knows its value, so an early rejection cannot clear facts recorded while the
 * request was created.
 */
export async function completeCourierWebhookRequest(
  id: string,
  completion: CourierWebhookRequestCompletion,
): Promise<void> {
  const data: Prisma.CourierWebhookRequestUncheckedUpdateInput = {
    outcome: completion.outcome,
    httpStatus: completion.httpStatus,
    message: truncate(completion.message, 500),
    errorCode: truncate(completion.errorCode, 60),
  };
  if (completion.authentication !== undefined) data.authentication = completion.authentication;
  if (completion.jsonParsed !== undefined) data.jsonParsed = completion.jsonParsed;
  if (completion.parseError !== undefined) data.parseError = truncate(completion.parseError, 500);
  if (completion.providerEventId !== undefined) data.providerEventId = truncate(completion.providerEventId, 120);
  if (completion.eventType !== undefined) data.eventType = truncate(completion.eventType, 60);
  if (completion.consignmentId !== undefined) data.consignmentId = truncate(completion.consignmentId, 80);
  if (completion.invoice !== undefined) data.invoice = truncate(completion.invoice, 80);
  if (completion.courierEventId !== undefined) data.courierEventId = completion.courierEventId;
  if (completion.orderId !== undefined) data.orderId = completion.orderId;
  if (completion.changeSummary !== undefined) data.changeSummary = completion.changeSummary ?? undefined;
  if (completion.processingStartedAt !== undefined) data.processingStartedAt = completion.processingStartedAt;
  if (completion.processingFinishedAt !== undefined) data.processingFinishedAt = completion.processingFinishedAt;
  if (completion.durationMs !== undefined) data.durationMs = completion.durationMs;
  await prisma.courierWebhookRequest.update({ where: { id }, data });
}

export type { CourierWebhookChangeSummary } from './courier-webhook-result';

/** JSON-safe copy of a change summary (Drops undefined values Prisma rejects). */
export function changeSummaryJson(
  summary: CourierWebhookChangeSummary | null | undefined,
): Prisma.InputJsonObject | null {
  if (!summary) return null;
  return JSON.parse(JSON.stringify(summary)) as Prisma.InputJsonObject;
}

export async function recordCourierWebhookRetryAttempt(input: {
  provider: string;
  authentication: WebhookAuthentication;
  courierEventId: string;
  receivedAt?: Date;
}): Promise<string> {
  return createCourierWebhookRequest({
    provider: input.provider,
    endpoint: courierWebhookEndpoint(input.provider),
    httpMethod: 'RETRY',
    headers: new Headers(),
    receivedAt: input.receivedAt,
  }).then(async (id) => {
    await completeCourierWebhookRequest(id, {
      outcome: 'PENDING',
      httpStatus: 0,
      authentication: input.authentication,
      courierEventId: input.courierEventId,
      message: 'Staff replayed this authenticated event from the settings screen.',
    });
    return id;
  });
}
