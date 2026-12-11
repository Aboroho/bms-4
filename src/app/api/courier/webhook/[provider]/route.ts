import { NextResponse } from 'next/server';
import { processCourierWebhook } from '@/features/courier/service';

const MAX_WEBHOOK_BYTES = 256 * 1024;

async function readLimitedBody(request: Request): Promise<string | null> {
  const declaredLength = Number(request.headers.get('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_WEBHOOK_BYTES) return null;
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > MAX_WEBHOOK_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const joined = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    joined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(joined);
}

/** Public webhook receiver. Authentication signs the exact raw body. */
export async function POST(request: Request, context: { params: Promise<{ provider: string }> }) {
  const { provider } = await context.params;
  const rawBody = await readLimitedBody(request);
  if (rawBody === null) return NextResponse.json({ accepted: false, reason: 'Webhook body exceeds the 256 KB limit.' }, { status: 413 });

  let payload: unknown;
  try {
    payload = rawBody ? JSON.parse(rawBody) : null;
  } catch {
    return NextResponse.json({ accepted: false, reason: 'Body is not valid JSON.' }, { status: 400 });
  }

  try {
    const result = await processCourierWebhook({ provider, rawBody, headers: request.headers, payload });
    return NextResponse.json(
      { accepted: result.accepted, duplicate: result.duplicate, reason: result.reason },
      { status: result.statusCode },
    );
  } catch {
    // Internal processing errors must be retried by Steadfast. Do not echo raw
    // exception text or webhook payloads into an unauthenticated response.
    return NextResponse.json({ accepted: false, reason: 'Webhook processing failed. The event can be retried.' }, { status: 500 });
  }
}
