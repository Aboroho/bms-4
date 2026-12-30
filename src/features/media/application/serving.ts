import 'server-only';

import { Readable } from 'node:stream';

import { NextResponse } from 'next/server';
import type { MediaAsset } from '@prisma/client';

import { prisma } from '@/lib/db';
import { extensionOf, mediaUrlForKey, mimeTypeForExtension, normalizeStorageKey } from '../domain/keys';
import {
  isPublicMediaHost,
  resolveMediaPublicBaseUrl,
  type MediaPublicUrlResolution,
} from '../domain/public-url';
import { resolveAssetForKey } from './assets';
import { getMediaContext, type MediaContext } from './context';

export type ServeMode = 'canonical' | 'legacy';

const INLINE_MIME_PREFIXES = ['image/', 'video/', 'audio/'];
const INLINE_MIME_EXACT = new Set(['application/pdf']);

const DEFAULT_ASSET_CACHE_CONTROL = 'private, max-age=31536000, immutable';

/**
 * Resolves the public media URL configuration from the environment.
 * Invalid values throw — a deployment must notice, never silently lose the
 * feature or silently fall back to the BMS domain.
 */
export function getMediaPublicUrlResolution(
  env: Record<string, string | undefined> = process.env,
): MediaPublicUrlResolution {
  return resolveMediaPublicBaseUrl(env.MEDIA_PUBLIC_BASE_URL, {
    production: env.NODE_ENV === 'production',
  });
}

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

  return serveResolvedMediaAsset(request, asset, mediaContext);
}

export type AssetServingOptions = {
  /**
   * Cache policy for the response. The authenticated routes use the default
   * (`private, max-age=31536000, immutable`) — safe because every request
   * passes authentication first. Callers serving to ANONYMOUS clients must
   * pass a short, revalidating public policy instead: revocable URLs must
   * never be cached immutably by shared caches.
   */
  cacheControl?: string;
};

/**
 * Streams an already-resolved asset through the storage provider: checksum
 * ETag + conditional 304, byte ranges, safe content disposition, nosniff,
 * and the SVG sandbox. Shared by the authenticated serving routes and the
 * anonymous public media route (which passes its own cache policy).
 */
export async function serveResolvedMediaAsset(
  request: Request,
  asset: MediaAsset,
  mediaContext: MediaContext,
  options: AssetServingOptions = {},
): Promise<Response> {
  const etag = asset.checksum ? `"${asset.checksum}"` : null;
  if (etag && request.headers.get('if-none-match') === etag) {
    return new NextResponse(null, {
      status: 304,
      headers: {
        ETag: etag,
        'Cache-Control': options.cacheControl ?? DEFAULT_ASSET_CACHE_CONTROL,
      },
    });
  }

  const head = await mediaContext.provider.head(asset.storageKey);
  if (!head) return new NextResponse('Not found', { status: 404 });
  const total = head.sizeBytes;
  const range = request.method === 'HEAD' ? null : parseRangeHeader(request.headers.get('range'), total);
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
    'Cache-Control': options.cacheControl ?? DEFAULT_ASSET_CACHE_CONTROL,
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
  if (request.method === 'HEAD') {
    return new NextResponse(null, { status: 200, headers });
  }
  const webStream = Readable.toWeb(read.body) as ReadableStream;
  return new NextResponse(webStream, { status: range ? 206 : 200, headers });
}

const PUBLIC_MEDIA_CACHE_CONTROL = 'public, max-age=300, stale-while-revalidate=86400';

const ASSET_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export type PublicMediaServingDeps = {
  /** Injected test doubles; production resolves from settings/env. */
  context?: MediaContext;
  config?: MediaPublicUrlResolution;
  env?: Record<string, string | undefined>;
  prismaClient?: Pick<typeof prisma, 'mediaAsset'>;
};

/**
 * Anonymous public media serving for ONE image asset, addressed by its
 * stable MediaAsset ID (`/media/public/<assetId>`).
 *
 * Enforcement order (uniform 404 for every failure — never reveals whether
 * a private or deleted asset ID exists):
 * 1. the feature must be configured (`MEDIA_PUBLIC_BASE_URL`);
 * 2. the request host must EQUAL the configured public media host (no
 *    wildcard matching, port-aware, never a client-supplied forwarded
 *    header — the route passes the trusted request host);
 * 3. the asset must exist, not be deleted, be explicitly PUBLIC, and its
 *    MIME type must be `image/*` — documents, PDFs, audio and video can
 *    never be published through this endpoint.
 *
 * The response uses a PUBLIC cache policy with a short fresh lifetime (no
 * `immutable`): unpublishing or deleting a public image stops anonymous
 * access at the origin immediately and propagates through CDN caches within
 * the documented freshness window (max-age=300; stale-while-revalidate lets
 * caches revalidate instead of serving stale copies indefinitely).
 */
export async function servePublicMediaAsset(
  request: Request,
  assetId: string,
  deps: PublicMediaServingDeps = {},
): Promise<Response> {
  const notFound = (): Response => new NextResponse('Not found', { status: 404 });
  let resolution: MediaPublicUrlResolution;
  try {
    resolution = deps.config ?? getMediaPublicUrlResolution(deps.env);
  } catch {
    // An invalid configuration fails closed: serving is disabled rather
    // than ever guessing a host or falling back to the BMS domain.
    return notFound();
  }
  if (!resolution.enabled) return notFound();
  if (!isPublicMediaHost(new URL(request.url).host, resolution.config)) return notFound();
  if (!ASSET_ID_PATTERN.test(assetId ?? '')) return notFound();

  const mediaContext = deps.context ?? (await getMediaContext());
  const db = deps.prismaClient ?? prisma;
  const asset = await db.mediaAsset.findUnique({ where: { id: assetId } });
  if (
    !asset ||
    asset.deletedAt ||
    asset.visibility !== 'PUBLIC' ||
    !asset.mimeType.toLowerCase().startsWith('image/')
  ) {
    return notFound();
  }
  return serveResolvedMediaAsset(request, asset, mediaContext, { cacheControl: PUBLIC_MEDIA_CACHE_CONTROL });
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
