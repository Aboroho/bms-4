import 'server-only';

import { Readable } from 'node:stream';

import { NextResponse } from 'next/server';

import { extensionOf, mediaUrlForKey, mimeTypeForExtension, normalizeStorageKey } from '../domain/keys';
import { resolveAssetForKey } from './assets';
import { getMediaContext, type MediaContext } from './context';

export type ServeMode = 'canonical' | 'legacy';

const INLINE_MIME_PREFIXES = ['image/', 'video/', 'audio/'];
const INLINE_MIME_EXACT = new Set(['application/pdf']);

/** Parses a single-range Range header. Returns null for "serve everything". */
export function parseRangeHeader(header: string | null, totalSize: number): { start: number; end: number } | 'unsatisfiable' | null {
  if (!header) return null;
  const match = header.match(/^\s*bytes=(\d*)-(\d*)\s*$/);
  if (!match || totalSize <= 0) return 'unsatisfiable';
  const [, rawStart, rawEnd] = match;
  if (!rawStart && !rawEnd) return 'unsatisfiable';
  if (!rawStart) {
    const suffix = Number(rawEnd);
    if (!Number.isFinite(suffix) || suffix <= 0) return 'unsatisfiable';
    return { start: Math.max(0, totalSize - suffix), end: totalSize - 1 };
  }
  const start = Number(rawStart);
  const end = rawEnd ? Number(rawEnd) : totalSize - 1;
  if (!Number.isFinite(start) || start >= totalSize || end < start) return 'unsatisfiable';
  return { start, end: Math.min(end, totalSize - 1) };
}

/**
 * Streams one library object for a serving key. Used by both the canonical
 * `/media/[...path]` route and the legacy `/api/uploads/[...path]` shim so
 * old URLs keep working regardless of backend or renames (aliases).
 */
export async function serveMediaKey(
  request: Request,
  rawKey: string,
  mode: ServeMode,
  context?: MediaContext,
): Promise<Response> {
  const key = normalizeStorageKey(rawKey);
  if (!key) return new NextResponse('Not found', { status: 404 });
  const mediaContext = context ?? (await getMediaContext());
  const resolved = await resolveAssetForKey(key);
  if (!resolved) {
    // Pre-backfill legacy files (present in the volume before the library
    // catalogue existed) keep serving on LOCAL until the one-time register
    // action catalogues them. Unregistered objects are never guessed at on
    // S3 — run "Register existing files" after switching providers.
    if (mode === 'legacy' && mediaContext.provider.kind === 'LOCAL') {
      return serveUnregisteredLegacyFile(key, mediaContext);
    }
    return new NextResponse('Not found', { status: 404 });
  }
  const { asset, canonical } = resolved;

  if (!canonical && mode === 'canonical') {
    const target = mediaUrlForKey(asset.storageKey, mediaContext.urlConfig);
    return NextResponse.redirect(new URL(target, request.url), { status: 302 });
  }

  const etag = asset.checksum ? `"${asset.checksum}"` : null;
  if (etag && request.headers.get('if-none-match') === etag) {
    return new NextResponse(null, { status: 304, headers: { ETag: etag } });
  }

  const head = await mediaContext.provider.head(asset.storageKey);
  if (!head) return new NextResponse('Not found', { status: 404 });
  const total = head.sizeBytes;
  const range = parseRangeHeader(request.headers.get('range'), total);
  if (range === 'unsatisfiable') {
    return new NextResponse(null, { status: 416, headers: { 'Content-Range': `bytes */${total}` } });
  }

  let read;
  try {
    read = await mediaContext.provider.get(asset.storageKey, range ?? undefined);
  } catch {
    return new NextResponse('Not found', { status: 404 });
  }

  const mimeType = asset.mimeType || head.mimeType || 'application/octet-stream';
  const inline =
    INLINE_MIME_PREFIXES.some((prefix) => mimeType.startsWith(prefix)) || INLINE_MIME_EXACT.has(mimeType);
  const safeFilename = asset.filename.replace(/["\r\n]/g, '');
  const headers: Record<string, string> = {
    'Content-Type': mimeType,
    'Content-Length': String(read.sizeBytes),
    'Accept-Ranges': 'bytes',
    'Content-Disposition': inline
      ? `inline; filename="${safeFilename}"`
      : `attachment; filename="${safeFilename}"`,
    'Cache-Control': 'private, max-age=31536000, immutable',
    'X-Content-Type-Options': 'nosniff',
  };
  if (etag) headers.ETag = etag;
  // SVG can carry script when navigated to directly — sandbox it so it can
  // never execute in this origin's context. (In <img> tags it is inert.)
  if (mimeType === 'image/svg+xml') {
    headers['Content-Security-Policy'] = "sandbox; default-src 'none'; style-src 'unsafe-inline'";
  }
  if (range && read.start !== undefined && read.end !== undefined && read.totalSize !== undefined) {
    headers['Content-Range'] = `bytes ${read.start}-${read.end}/${read.totalSize}`;
  }
  const webStream = Readable.toWeb(read.body) as ReadableStream;
  return new NextResponse(webStream, { status: range ? 206 : 200, headers });
}

async function serveUnregisteredLegacyFile(key: string, context: MediaContext): Promise<Response> {
  const head = await context.provider.head(key).catch(() => null);
  if (!head) return new NextResponse('Not found', { status: 404 });
  const read = await context.provider.get(key).catch(() => null);
  if (!read) return new NextResponse('Not found', { status: 404 });
  return new NextResponse(Readable.toWeb(read.body) as ReadableStream, {
    status: 200,
    headers: {
      'Content-Type': mimeTypeForExtension(extensionOf(key)),
      'Content-Length': String(read.sizeBytes),
      'Cache-Control': 'private, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
