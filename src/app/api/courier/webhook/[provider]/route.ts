import { NextResponse } from 'next/server';
import { processCourierWebhook } from '@/features/courier/service';

/**
 * Courier webhook endpoint: /api/courier/webhook/<provider>
 *
 * No session is involved — the courier authenticates itself per provider (HMAC
 * body signature for the demo, shared secret header for Steadfast). Processing is
 * idempotent, so a courier retrying a delivery is safe. A 200 with `accepted:false`
 * tells the courier the event was authenticated but had nothing to apply; a 401 is
 * reserved for a bad signature.
 */
export async function POST(request: Request, context: { params: Promise<{ provider: string }> }) {
  const { provider } = await context.params;
  const rawBody = await request.text();
  let payload: unknown = null;
  try {
    payload = rawBody ? JSON.parse(rawBody) : null;
  } catch {
    return NextResponse.json({ accepted: false, reason: 'Body is not valid JSON.' }, { status: 400 });
  }

  try {
    const result = await processCourierWebhook({ provider, rawBody, headers: request.headers, payload });
    return NextResponse.json(result, { status: result.accepted ? 200 : 401 });
  } catch (error) {
    return NextResponse.json(
      { accepted: false, reason: error instanceof Error ? error.message : 'Webhook processing failed.' },
      { status: 400 },
    );
  }
}
