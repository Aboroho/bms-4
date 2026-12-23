import { NextResponse } from 'next/server';
import {
  metaAppConfig,
  processMetaWebhookEvents,
  recordWebhookVerification,
  verifyWebhookSignature,
  verifyWebhookSubscription,
} from '@/features/communications/server';
import { normalizeMetaWebhookPayload } from '@/features/communications/domain/webhook-normalize';

/**
 * Shared Meta messaging webhook endpoint (Facebook Messenger + Instagram).
 *
 * GET answers Meta's verification handshake: the configured verify token is
 * compared timing-safely and the exact challenge is returned as plain text.
 * POST verifies the X-Hub-Signature-256 HMAC over the RAW request bytes with
 * the App Secret before anything is parsed, normalizes the platform payload
 * and persists messages directly. The handler returns promptly: 200 for
 * processed or safely ignored deliveries (including duplicates), 4xx for
 * unauthenticated ones, and 5xx ONLY when a transient database failure
 * prevents persistence so that Meta retries the delivery. Credentials are
 * never logged.
 */

export const dynamic = 'force-dynamic';

const MAX_WEBHOOK_BYTES = 1024 * 1024;

export async function GET(request: Request) {
  const url = new URL(request.url);
  const config = metaAppConfig();
  const outcome = verifyWebhookSubscription({
    mode: url.searchParams.get('hub.mode'),
    verifyToken: url.searchParams.get('hub.verify_token'),
    challenge: url.searchParams.get('hub.challenge'),
    configuredToken: config.webhookVerifyToken,
  });
  if (!outcome.ok) {
    // 403 for an invalid token, 503 when the deployment has no token configured:
    // Meta retries on 5xx, which is what an unconfigured deployment wants.
    const status = outcome.reason === 'NOT_CONFIGURED' ? 503 : 403;
    return new NextResponse('Forbidden', { status });
  }
  // Record the successful handshake so the settings page can show it honestly.
  try {
    await recordWebhookVerification();
  } catch {
    // Verification status bookkeeping must never fail the handshake itself.
  }
  return new NextResponse(outcome.challenge, { status: 200, headers: { 'content-type': 'text/plain' } });
}

export async function POST(request: Request) {
  const config = metaAppConfig();

  // Read the raw bytes FIRST — the signature covers exactly these bytes, and
  // the body is never re-serialized JSON before verification.
  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MAX_WEBHOOK_BYTES) {
    return NextResponse.json({ accepted: false, reason: 'PAYLOAD_TOO_LARGE' }, { status: 413 });
  }
  const rawBody = new Uint8Array(await request.arrayBuffer());
  if (rawBody.byteLength > MAX_WEBHOOK_BYTES) {
    return NextResponse.json({ accepted: false, reason: 'PAYLOAD_TOO_LARGE' }, { status: 413 });
  }

  const signature = verifyWebhookSignature({
    rawBody,
    signatureHeader: request.headers.get('x-hub-signature-256'),
    appSecret: config.appSecret,
  });
  if (!signature.ok) {
    const status = signature.reason === 'NOT_CONFIGURED' ? 503 : 401;
    return NextResponse.json({ accepted: false, reason: 'INVALID_SIGNATURE' }, { status });
  }

  let payload: unknown;
  try {
    payload = JSON.parse(new TextDecoder().decode(rawBody));
  } catch {
    // Authenticated but malformed: acknowledge so Meta does not retry forever.
    return NextResponse.json({ accepted: false, reason: 'MALFORMED_JSON' }, { status: 200 });
  }

  const normalized = normalizeMetaWebhookPayload(payload);
  try {
    const summary = await processMetaWebhookEvents(normalized.events, normalized.statusEvents);
    return NextResponse.json({ accepted: true, object: normalized.object, ...summary }, { status: 200 });
  } catch {
    // A transient database failure must return 5xx so Meta retries delivery.
    return NextResponse.json({ accepted: false, reason: 'PERSISTENCE_FAILED' }, { status: 500 });
  }
}
