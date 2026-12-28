import { describe, expect, it, vi } from 'vitest';

import { readBoundedBody } from '@/lib/api/bounded-body';

/**
 * The webhook body-size limit must be enforced WHILE streaming: an oversized
 * chunked body (no Content-Length) or one that lies about its length is
 * terminated at the cap, never buffered whole. Exact raw bytes up to the
 * limit survive untouched for signature verification.
 */

function streamRequest(chunks: Uint8Array[], headers: Record<string, string> = {}): Request {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
  return new Request('http://localhost/webhook', { method: 'POST', body: stream, headers, ...({ duplex: 'half' } as Record<string, unknown>) } as RequestInit);
}

describe('readBoundedBody', () => {
  it('returns small bodies byte-for-byte', async () => {
    const payload = new TextEncoder().encode('{"hello":"world"}');
    const read = await readBoundedBody(streamRequest([payload], { 'content-length': String(payload.length) }), 1024);
    expect(read.ok).toBe(true);
    if (read.ok) expect(Buffer.from(read.body).equals(Buffer.from(payload))).toBe(true);
  });

  it('rejects an honestly-declared oversized body from Content-Length alone', async () => {
    const read = await readBoundedBody(streamRequest([new Uint8Array(4)], { 'content-length': '999999' }), 1024);
    expect(read).toMatchObject({ ok: false, reason: 'too-large', bytes: 999999 });
  });

  it('terminates a chunked oversized body (no Content-Length) at the cap while streaming', async () => {
    const cancel = vi.fn();
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        // Endless producer: only the reader-side cap can stop this.
        controller.enqueue(new Uint8Array(256));
      },
      cancel() {
        cancel();
      },
    });
    const request = new Request('http://localhost/webhook', { method: 'POST', body: stream, ...({ duplex: 'half' } as Record<string, unknown>) } as RequestInit);
    expect(request.headers.get('content-length')).toBeNull();
    const read = await readBoundedBody(request, 1024);
    expect(read.ok).toBe(false);
    if (!read.ok) {
      expect(read.reason).toBe('too-large');
      expect(read.bytes).toBeGreaterThan(1024);
    }
    expect(cancel).toHaveBeenCalled();
  });

  it('does not trust a lying small Content-Length', async () => {
    const chunks = [new Uint8Array(600), new Uint8Array(600), new Uint8Array(600)];
    const read = await readBoundedBody(streamRequest(chunks, { 'content-length': '10' }), 1024);
    expect(read).toMatchObject({ ok: false, reason: 'too-large' });
  });

  it('accepts a body exactly at the limit and rejects one byte over', async () => {
    const atLimit = await readBoundedBody(streamRequest([new Uint8Array(100)]), 100);
    expect(atLimit.ok).toBe(true);
    const overLimit = await readBoundedBody(streamRequest([new Uint8Array(101)]), 100);
    expect(overLimit).toMatchObject({ ok: false, reason: 'too-large' });
  });

  it('handles an empty body', async () => {
    const read = await readBoundedBody(streamRequest([]), 1024);
    expect(read.ok).toBe(true);
    if (read.ok) expect(read.body.byteLength).toBe(0);
  });
});
