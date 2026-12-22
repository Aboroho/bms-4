import 'server-only';

import { createHash } from 'node:crypto';
import {
  MAX_COURIER_WEBHOOK_BYTES,
  changeSummaryJson,
  completeCourierWebhookRequest,
  courierWebhookEndpoint,
  createCourierWebhookRequest,
} from './courier-webhook-requests';
import { processCourierWebhook } from './courier-webhooks';
import { can } from '@/lib/auth/authorize';

/**
 * HTTP reception for courier webhooks.
 *
 * The attempt is recorded before the body is trusted, so an oversized,
 * malformed, unauthenticated or unsupported request leaves the same durable
 * audit trail as a processed one. Raw bytes are hashed as received and never
 * rebuilt from the parsed JSON.
 */

export type CourierWebhookHttpResponse = {
  statusCode: number;
  body: { accepted: boolean; duplicate: boolean; reason: string | null };
};

type BodyRead =
  | { ok: true; rawBody: string; bytes: number; sha256: string }
  /** `bytes` is the declared length, or the amount observed before the cap. */
  | { ok: false; bytes: number | null };

function declaredLength(headers: Headers): number | null {
  const value = Number(headers.get('content-length'));
  return Number.isFinite(value) && value >= 0 ? value : null;
}

async function readCourierWebhookBody(request: Request, limit = MAX_COURIER_WEBHOOK_BYTES): Promise<BodyRead> {
  const declared = declaredLength(request.headers);
  if (declared !== null && declared > limit) return { ok: false, bytes: declared };
  if (!request.body) return { ok: true, rawBody: '', bytes: 0, sha256: createHash('sha256').digest('hex') };
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > limit) {
      await reader.cancel();
      // The body is discarded, but the attempt still records how much arrived.
      return { ok: false, bytes: Math.max(length, declared ?? 0) };
    }
    chunks.push(value);
  }
  const joined = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    joined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return {
    ok: true,
    rawBody: new TextDecoder().decode(joined),
    bytes: length,
    sha256: createHash('sha256').update(joined).digest('hex'),
  };
}

export async function receiveCourierWebhookRequest(
  request: Request,
  providerParam: string,
): Promise<CourierWebhookHttpResponse> {
  const provider = providerParam.trim().toLowerCase() || 'unknown';
  const endpoint = courierWebhookEndpoint(provider);
  const context = {
    provider,
    endpoint,
    httpMethod: 'POST' as const,
    headers: request.headers,
    contentLength: declaredLength(request.headers),
  };
  const read = await readCourierWebhookBody(request);
  if (!read.ok) {
    const attemptId = await createCourierWebhookRequest({
      ...context,
      rawBody: null,
      rawBodyHash: null,
      bodyBytes: read.bytes,
      bodyTruncated: true,
    });
    const reason = `Webhook body exceeds the ${Math.round(MAX_COURIER_WEBHOOK_BYTES / 1024)} KB limit.`;
    await completeCourierWebhookRequest(attemptId, {
      outcome: 'REJECTED',
      httpStatus: 413,
      message: reason,
      errorCode: 'BODY_TOO_LARGE',
    });
    return { statusCode: 413, body: { accepted: false, duplicate: false, reason } };
  }

  const attemptId = await createCourierWebhookRequest({
    ...context,
    rawBody: read.rawBody,
    rawBodyHash: read.sha256,
    bodyBytes: read.bytes,
  });

  let payload: unknown;
  try {
    payload = read.rawBody ? JSON.parse(read.rawBody) : null;
  } catch (error) {
    const reason = 'Body is not valid JSON.';
    await completeCourierWebhookRequest(attemptId, {
      outcome: 'REJECTED',
      httpStatus: 400,
      message: reason,
      errorCode: 'INVALID_JSON',
      jsonParsed: false,
      parseError: error instanceof Error ? error.message.slice(0, 400) : 'The body could not be parsed as JSON.',
    });
    return { statusCode: 400, body: { accepted: false, duplicate: false, reason } };
  }

  const startedAt = new Date();
  try {
    const result = await processCourierWebhook({
      provider,
      rawBody: read.rawBody,
      headers: request.headers,
      payload,
    });
    const finishedAt = new Date();
    await completeCourierWebhookRequest(attemptId, {
      outcome: result.outcome,
      httpStatus: result.statusCode,
      message: result.reason,
      errorCode: result.errorCode,
      authentication: result.authentication,
      jsonParsed: true,
      providerEventId: result.event?.providerEventId ?? null,
      eventType: result.event?.eventType ?? null,
      consignmentId: result.event?.consignmentId ?? null,
      invoice: result.event?.invoice ?? null,
      courierEventId: result.eventId,
      orderId: result.orderId,
      changeSummary: changeSummaryJson(result.changes),
      processingStartedAt: startedAt,
      processingFinishedAt: finishedAt,
      durationMs: finishedAt.getTime() - startedAt.getTime(),
    });
    return {
      statusCode: result.statusCode,
      body: { accepted: result.accepted, duplicate: result.duplicate, reason: result.reason },
    };
  } catch {
    /*
     * Internal processing errors must be retried by the provider, so the
     * response is a 5xx. The exception text never reaches the caller and the
     * attempt row keeps the failure for staff.
     */
    const finishedAt = new Date();
    await completeCourierWebhookRequest(attemptId, {
      outcome: 'FAILED',
      httpStatus: 500,
      message: 'Webhook processing failed. The event can be retried.',
      errorCode: 'PROCESSING_FAILED',
      authentication: 'VERIFIED',
      jsonParsed: true,
      processingStartedAt: startedAt,
      processingFinishedAt: finishedAt,
      durationMs: finishedAt.getTime() - startedAt.getTime(),
    }).catch(() => undefined);
    return {
      statusCode: 500,
      body: { accepted: false, duplicate: false, reason: 'Webhook processing failed. The event can be retried.' },
    };
  }
}
