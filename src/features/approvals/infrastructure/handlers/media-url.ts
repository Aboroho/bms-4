import type { SessionUser } from '@/lib/auth/session';
import { ValidationError } from '@/lib/errors';
import {
  effectiveMediaBase,
  importAssetFromUrl,
  normalizeStorageKey,
  storageKeyFromUrl,
  toAssetDto,
  type MediaContext,
} from '@/features/media/server';

import type { ImportedAssetRecord } from '../../domain/handler';

/**
 * Media URL classification for approval proposals.
 *
 * A proposed image URL is exactly one of:
 * - `internal` — a BMS media-library URL: a root-relative path under the
 *   configured media base path (or the legacy `/api/uploads/` prefix), or an
 *   absolute URL whose NORMALIZED ORIGIN equals the configured media base
 *   origin and whose path sits under the configured base path. Origins are
 *   compared as parsed origins (scheme + host + effective port), never as
 *   string prefixes — `https://media.example.com.attacker.example/…` is a
 *   different origin and therefore EXTERNAL, as is the same host on a
 *   different port or a sibling path like `/assets-evil/…`.
 * - `external` — any other well-formed http(s) URL. These are never applied
 *   directly: execution imports them through the media library's SSRF-safe
 *   importer (DNS/private-IP/redirect/size/signature checks intact).
 * - `invalid` — protocol-relative URLs, non-http(s) schemes (data:, blob:,
 *   javascript:, ftp:…), embedded credentials, malformed URLs, backslash or
 *   whitespace tricks, and root-relative paths that do not point into the
 *   media library. Arbitrary relative paths are never treated as library
 *   assets.
 */

export type MediaUrlClassification =
  | { kind: 'internal'; storageKey: string }
  | { kind: 'external' }
  | { kind: 'invalid'; reason: string };

function parseAbsoluteBase(mediaBaseUrl: string): { origin: string; path: string } | null {
  const base = effectiveMediaBase({ baseMediaUrl: mediaBaseUrl });
  if (!/^https?:\/\//i.test(base)) return null;
  try {
    const url = new URL(base);
    return { origin: url.origin, path: url.pathname.replace(/\/+$/, '') };
  } catch {
    return null;
  }
}

export function classifyProductMediaUrl(url: string, mediaBaseUrl: string): MediaUrlClassification {
  const trimmed = url?.trim() ?? '';
  if (!trimmed) return { kind: 'invalid', reason: 'Image URL is empty.' };
  if (trimmed.startsWith('//')) {
    return {
      kind: 'invalid',
      reason: 'Protocol-relative image URLs are not allowed; use an absolute http(s) URL or a media-library path.',
    };
  }
  if (/[\s\\]/.test(trimmed)) {
    return { kind: 'invalid', reason: 'Image URL is malformed (whitespace or backslash).' };
  }

  if (trimmed.startsWith('/')) {
    const storageKey = storageKeyFromUrl(trimmed, { baseMediaUrl: mediaBaseUrl });
    if (storageKey) return { kind: 'internal', storageKey };
    // Absolute configured base: a root-relative path under the base's PATH
    // is still a library path (same path-boundary rule).
    const absoluteBase = parseAbsoluteBase(mediaBaseUrl);
    if (absoluteBase?.path && (trimmed === absoluteBase.path || trimmed.startsWith(`${absoluteBase.path}/`))) {
      const key = normalizeStorageKey(trimmed.slice(absoluteBase.path.length + 1));
      if (key) return { kind: 'internal', storageKey: key };
    }
    return {
      kind: 'invalid',
      reason: 'Root-relative image paths must point into the BMS media library (the configured media base path or the legacy uploads prefix).',
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { kind: 'invalid', reason: `Image URL is not a valid media path or URL: ${trimmed.slice(0, 120)}` };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { kind: 'invalid', reason: `Image URL must use http(s) or a media-library path: ${trimmed.slice(0, 120)}` };
  }
  if (parsed.username || parsed.password) {
    return { kind: 'invalid', reason: 'Image URLs with embedded credentials are not allowed.' };
  }

  const base = parseAbsoluteBase(mediaBaseUrl);
  if (base && parsed.origin === base.origin) {
    const underBasePath =
      base.path === '' || parsed.pathname === base.path || parsed.pathname.startsWith(`${base.path}/`);
    if (underBasePath) {
      const storageKey = storageKeyFromUrl(trimmed, { baseMediaUrl: mediaBaseUrl });
      if (storageKey) return { kind: 'internal', storageKey };
      return { kind: 'invalid', reason: 'Image URL path is not a valid media-library path.' };
    }
  }
  return { kind: 'external' };
}

/** Throw a ValidationError when the classifier rejects the URL. */
export function assertSafeMediaRef(url: string, mediaBaseUrl: string): void {
  const classification = classifyProductMediaUrl(url, mediaBaseUrl);
  if (classification.kind === 'invalid') {
    throw new ValidationError(classification.reason);
  }
}

/**
 * Execution-time resolution of one proposed image URL:
 * - internal library URLs pass through unchanged;
 * - external URLs are imported through the existing SSRF-safe pipeline.
 *
 * Idempotency across crashed attempts: imports completed by earlier
 * attempts are recorded on the approval item (`persistedImports`, written
 * by the apply flow via `recordImportedAsset` immediately after each
 * import, fenced by the execution attempt token). A retry reuses the
 * recorded library URL instead of importing a duplicate asset.
 */
export async function resolveMediaImageForExecution(args: {
  actor: SessionUser;
  context: MediaContext;
  url: string;
  filename?: string;
  importedInAttempt: Map<string, string>;
  persistedImports?: Record<string, ImportedAssetRecord>;
  recordImportedAsset?: (sourceUrl: string, asset: ImportedAssetRecord) => Promise<void>;
}): Promise<string> {
  const classification = classifyProductMediaUrl(args.url, args.context.baseUrl);
  if (classification.kind === 'invalid') {
    throw new ValidationError(classification.reason);
  }
  if (classification.kind === 'internal') return args.url;

  const persisted = args.persistedImports?.[args.url];
  if (persisted) {
    args.importedInAttempt.set(args.url, persisted.url);
    return persisted.url;
  }
  const cached = args.importedInAttempt.get(args.url);
  if (cached) return cached;

  const asset = await importAssetFromUrl(args.actor, args.context, {
    url: args.url,
    folderId: null,
    ...(args.filename ? { filename: args.filename } : {}),
  });
  const dto = toAssetDto(asset, 0, args.context);
  args.importedInAttempt.set(args.url, dto.url);
  await args.recordImportedAsset?.(args.url, { assetId: asset.id, url: dto.url });
  return dto.url;
}
