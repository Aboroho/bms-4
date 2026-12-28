import { NextResponse } from 'next/server';
import {
  metaAppConfig,
  processMetaWebhookEvents,
  recordWebhookDelivery,
  recordWebhookVerification,
  verifyWebhookSignature,
  verifyWebhookSubscription,
  webhookAccountMatch,
  type WebhookDeliveryDiagnostics,
} from '@/features/communications/server';
import { normalizeMetaWebhookPayload } from '@/features/communications/domain/webhook-normalize';
import { readBoundedBody } from '@/lib/api/bounded-body';

/**
 * Shared Meta messaging webhook endpoint (Facebook Messenger, Instagram and
 * WhatsApp Cloud API).
 *
 * GET answers Meta's verification handshake: the configured verify token is
 * compared timing-safely and the exact challenge is returned as plain text.
 * That handshake proves only that Meta can reach and verify this callback —
 * it is NOT evidence that POST deliveries arrive; the settings page tracks
 * the two separately (see recordWebhookVerification vs the per-POST
 * diagnostics recorded here).
 *
 * POST verifies the X-Hub-Signature-256 HMAC over the RAW request bytes with
 * the App Secret before anything is parsed, normalizes the platform payload
 * and persists messages directly. The handler returns promptly: 200 for
 * processed or safely ignored deliveries (including duplicates), 4xx for
 * unauthenticated ones, and 5xx ONLY when a transient database failure
 * prevents persistence so that Meta retries the delivery. Credentials,
 * secrets and message contents are never logged; only secret-free outcome
 * diagnostics are recorded.
 */

export const dynamic = 'force-dynamic';

const MAX_WEBHOOK_BYTES = 1024 * 1024;

/**
 * Records secret-free POST diagnostics for the settings page and emits one
 * structured log line. Bookkeeping must never change the webhook response:
 * failures here are swallowed (persistence failures themselves are already
 * surfaced by the 500 path below). Payload bodies, tokens and secrets are
 * never included — counts, object type and booleans only.
 */
async function recordDiagnostics(diagnostics: WebhookDeliveryDiagnostics): Promise<void> {
  const logLine = JSON.stringify({ event: 'meta-webhook-delivery', ...diagnostics });
  if (!diagnostics.signatureValid || diagnostics.persistence === 'failed') {
    console.warn(logLine);
  } else {
    console.info(logLine);
  }
  try {
    await recordWebhookDelivery(diagnostics);
  } catch {
    // Diagnostics bookkeeping only — never fail the delivery over it.
  }
}

function baseDiagnostics(partial: Partial<WebhookDeliveryDiagnostics>): WebhookDeliveryDiagnostics {
  return {
    at: new Date().toISOString(),
    object: null,
    stage: 'processing',
    signatureValid: true,
    phoneNumberMatched: null,
    incoming: 0,
    statuses: 0,
    ignored: 0,
    stored: 0,
    duplicates: 0,
    unknownAccounts: 0,
    statusUpdates: 0,
    persistence: 'not-attempted',
    error: null,
    ...partial,
  };
}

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
  // the body is never re-serialized JSON before verification. The size limit
  // is enforced WHILE streaming (`readBoundedBody` cancels the reader past
  // the cap): `Content-Length` alone is only an early hint, and a chunked
  // oversized body must never be buffered whole in memory.
  const read = await readBoundedBody(request, MAX_WEBHOOK_BYTES);
  if (!read.ok) {
    if (read.reason === 'too-large') {
      return NextResponse.json({ accepted: false, reason: 'PAYLOAD_TOO_LARGE' }, { status: 413 });
    }
    // The sender went away mid-body; 5xx preserves Meta's retry semantics.
    return NextResponse.json({ accepted: false, reason: 'BODY_READ_FAILED' }, { status: 500 });
  }
  const rawBody = read.body;

  const signature = verifyWebhookSignature({
    rawBody,
    signatureHeader: request.headers.get('x-hub-signature-256'),
    appSecret: config.appSecret,
  });
  if (!signature.ok) {
    // Repeated signature failures here almost always mean META_APP_SECRET on
    // this deployment differs from the secret of the app that owns the
    // webhook callback in the Meta dashboard — the settings page surfaces
    // this record so admins can see it without server-log access.
    await recordDiagnostics(
      baseDiagnostics({
        stage: 'signature',
        signatureValid: false,
        error: signature.reason === 'NOT_CONFIGURED' ? 'META_APP_SECRET is not configured on this deployment.' : 'X-Hub-Signature-256 did not verify against META_APP_SECRET.',
      }),
    );
    const status = signature.reason === 'NOT_CONFIGURED' ? 503 : 401;
    return NextResponse.json({ accepted: false, reason: 'INVALID_SIGNATURE' }, { status });
  }

  let payload: unknown;
  try {
    payload = JSON.parse(new TextDecoder().decode(rawBody));
  } catch {
    await recordDiagnostics(baseDiagnostics({ stage: 'parse', error: 'Authenticated body was not valid JSON.' }));
    // Authenticated but malformed: acknowledge so Meta does not retry forever.
    return NextResponse.json({ accepted: false, reason: 'MALFORMED_JSON' }, { status: 200 });
  }

  const normalized = normalizeMetaWebhookPayload(payload);
  // Account resolution diagnostic (WhatsApp: does metadata.phone_number_id
  // match a connected number?). Best-effort: if this lookup itself fails,
  // processing below will surface the real persistence failure.
  let phoneNumberMatched: boolean | null = null;
  try {
    phoneNumberMatched = await webhookAccountMatch(normalized.events, normalized.statusEvents);
  } catch {
    phoneNumberMatched = null;
  }
  try {
    const summary = await processMetaWebhookEvents(normalized.events, normalized.statusEvents);
    await recordDiagnostics(
      baseDiagnostics({
        object: normalized.object || null,
        stage: 'processing',
        signatureValid: true,
        phoneNumberMatched,
        incoming: normalized.events.length,
        statuses: normalized.statusEvents.length,
        ignored: normalized.ignored,
        stored: summary.stored,
        duplicates: summary.duplicates,
        unknownAccounts: summary.unknownAccounts,
        statusUpdates: summary.statusUpdates,
        persistence: 'ok',
      }),
    );
    return NextResponse.json({ accepted: true, object: normalized.object, ...summary }, { status: 200 });
  } catch (error) {
    await recordDiagnostics(
      baseDiagnostics({
        object: normalized.object || null,
        stage: 'processing',
        signatureValid: true,
        phoneNumberMatched,
        incoming: normalized.events.length,
        statuses: normalized.statusEvents.length,
        ignored: normalized.ignored,
        persistence: 'failed',
        error: (error instanceof Error ? error.message : 'Persistence failed').slice(0, 300),
      }),
    );
    // A transient database failure must return 5xx so Meta retries delivery.
    return NextResponse.json({ accepted: false, reason: 'PERSISTENCE_FAILED' }, { status: 500 });
  }
}
