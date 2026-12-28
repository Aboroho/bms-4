import { createHmac } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { POST } from '@/app/api/webhooks/meta/messaging/route';

/**
 * Meta webhook body-size enforcement (first-production audit §4.2):
 * the 1 MiB cap applies WHILE STREAMING — a chunked oversized body, or one
 * whose Content-Length lies, is terminated at the cap instead of being
 * buffered whole. The exact raw bytes must survive for signature checks:
 * a correctly signed malformed body is acknowledged (200 MALFORMED_JSON),
 * and an unsigned one is rejected (401) before any parsing.
 */

const APP_SECRET = 'test-app-secret-for-body-limit';
const LIMIT = 1024 * 1024;

const previousSecret = process.env.META_APP_SECRET;

beforeAll(() => {
  process.env.META_APP_SECRET = APP_SECRET;
});

afterAll(() => {
  if (previousSecret === undefined) delete process.env.META_APP_SECRET;
  else process.env.META_APP_SECRET = previousSecret;
});

function sign(body: Uint8Array): string {
  return `sha256=${createHmac('sha256', APP_SECRET).update(body).digest('hex')}`;
}

function streamRequest(chunks: Uint8Array[], headers: Record<string, string>): Request {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
  return new Request('http://localhost/api/webhooks/meta/messaging', {
    method: 'POST',
    body: stream,
    headers,
    ...({ duplex: 'half' } as Record<string, unknown>),
  } as RequestInit);
}

function bigChunks(totalBytes: number): Uint8Array[] {
  const chunks: Uint8Array[] = [];
  let sent = 0;
  while (sent < totalBytes) {
    const size = Math.min(64 * 1024, totalBytes - sent);
    chunks.push(new Uint8Array(size).fill(120));
    sent += size;
  }
  return chunks;
}

describe('Meta webhook streaming body limit', () => {
  it('rejects a chunked oversized body with no Content-Length (413, before buffering)', async () => {
    const response = await POST(streamRequest(bigChunks(LIMIT + 4096), {}));
    expect(response.status).toBe(413);
    await expect(response.json()).resolves.toMatchObject({ accepted: false, reason: 'PAYLOAD_TOO_LARGE' });
  });

  it('rejects an oversized body whose Content-Length lies small', async () => {
    const response = await POST(streamRequest(bigChunks(LIMIT + 4096), { 'content-length': '64' }));
    expect(response.status).toBe(413);
    await expect(response.json()).resolves.toMatchObject({ accepted: false, reason: 'PAYLOAD_TOO_LARGE' });
  });

  it('rejects an honestly-declared oversized body', async () => {
    const response = await POST(streamRequest([new Uint8Array(16)], { 'content-length': String(LIMIT + 1) }));
    expect(response.status).toBe(413);
  });

  it('rejects an unsigned small body (401) — signature is checked on the raw bytes', async () => {
    const body = new TextEncoder().encode('{"object":"whatsapp_business_account","entry":[]}');
    const response = await POST(streamRequest([body], {
      'content-length': String(body.length),
      'x-hub-signature-256': 'sha256=deadbeef',
    }));
    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toMatchObject({ accepted: false, reason: 'INVALID_SIGNATURE' });
  });

  it('acknowledges a correctly signed but malformed body (exact bytes preserved through streaming)', async () => {
    const body = new TextEncoder().encode('this is not json');
    const response = await POST(streamRequest([body], {
      'content-length': String(body.length),
      'x-hub-signature-256': sign(body),
    }));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ accepted: false, reason: 'MALFORMED_JSON' });
  });

  it('accepts a correctly signed valid payload', async () => {
    const body = new TextEncoder().encode('{"object":"whatsapp_business_account","entry":[]}');
    const response = await POST(streamRequest([body], {
      'content-length': String(body.length),
      'x-hub-signature-256': sign(body),
    }));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ accepted: true });
  });
});
