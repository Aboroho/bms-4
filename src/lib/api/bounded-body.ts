/**
 * Bounded streaming read of a request body.
 *
 * `Content-Length` is only an early rejection hint — it may be absent
 * (chunked transfer) or false. The limit is therefore enforced while
 * streaming: the reader is cancelled as soon as the observed byte count
 * exceeds `limit`, so an oversized payload is never buffered whole in memory.
 * The exact raw bytes (up to the limit) are returned for signature checks.
 */
export type BoundedBodyRead =
  | { ok: true; body: Uint8Array }
  | { ok: false; reason: 'too-large' | 'aborted'; bytes: number | null };

export async function readBoundedBody(request: Request, limit: number): Promise<BoundedBodyRead> {
  const declaredRaw = Number(request.headers.get('content-length'));
  const declared = Number.isFinite(declaredRaw) && declaredRaw >= 0 ? declaredRaw : null;
  if (declared !== null && declared > limit) {
    return { ok: false, reason: 'too-large', bytes: declared };
  }
  if (!request.body) {
    return { ok: true, body: new Uint8Array(0) };
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > limit) {
        await reader.cancel().catch(() => undefined);
        return { ok: false, reason: 'too-large', bytes: Math.max(length, declared ?? 0) };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, reason: 'aborted', bytes: declared };
  }
  const body = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, body };
}
