import { NextResponse } from 'next/server';
import { processCourierWebhook } from '@/features/courier/courier-service';
import { getProvider } from '@/integrations/courier';
import { getCourierAccount } from '@/features/courier/courier-service';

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
    /*
     * The signature is verified by the provider adapter against the *raw* body,
     * before any processing. A bad signature is stored as a rejected event and
     * answered with 401 so the courier knows not to retry it forever.
     *
     * Nothing here can change an order's status: the webhook only writes courier
     * state, which is a separate dimension (policy §13).
     */
    const account = await getCourierAccount();
    const resolved = getProvider(provider);
    const signatureValid = resolved.verifyWebhook({
      headers: request.headers,
      rawBody,
      credentials: {
        apiKey: account?.apiKey ?? null,
        secretKey: account?.secretKey ?? null,
        baseUrl: account?.baseUrl ?? null,
        webhookSecret: account?.webhookSecret ?? null,
      },
    });
    const result = await processCourierWebhook(provider, payload, { signatureValid, rawBody });
    return NextResponse.json(
      { accepted: result.processed, reason: result.reason },
      { status: signatureValid ? 200 : 401 },
    );
  } catch {
    // Internal processing errors must be retried by Steadfast. Do not echo raw
    // exception text or webhook payloads into an unauthenticated response.
    return NextResponse.json({ accepted: false, reason: 'Webhook processing failed. The event can be retried.' }, { status: 500 });
  }
}
