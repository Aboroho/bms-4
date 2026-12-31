/**
 * Pure media-library rules: storage-key normalization, filename/folder-name
 * sanitization, content sniffing and provider-independent URL generation.
 *
 * A storage key is the canonical, provider-independent identity of a file —
 * `products/shoes/product-001.webp`. Every public URL is derived from it by
 * {@link mediaUrlForKey} alone, so local and S3 deployments produce identical
 * URL structures and a provider switch never changes a link.
 */

export const DEFAULT_MEDIA_BASE_URL = '/media';
/** Legacy public prefix that existing database values still use. */
export const LEGACY_UPLOADS_PREFIX = '/api/uploads/';
/**
 * Storage prefix reserved for the private communications subsystem. It lives
 * under the same local root (UPLOAD_DIR) for historical reasons but is NOT
 * part of the public media library: never listed, registered or served
 * through media routes.
 */
export const PRIVATE_STORAGE_PREFIX = 'communications/';

const MAX_KEY_LENGTH = 1000;
const MAX_NAME_LENGTH = 200;

export type MediaUrlConfig = {
  /** Configured public base ('' = default). Absolute http(s) or path-only. */
  baseMediaUrl: string;
};

/** The effective public base prefix, without a trailing slash. */
export function effectiveMediaBase(config: MediaUrlConfig): string {
  const raw = config.baseMediaUrl.trim().replace(/\/+$/, '');
  if (!raw) return DEFAULT_MEDIA_BASE_URL;
  if (/^https?:\/\//i.test(raw)) {
    try {
      const url = new URL(raw);
      return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
    } catch {
      return DEFAULT_MEDIA_BASE_URL;
    }
  }
  if (!raw.startsWith('/')) return DEFAULT_MEDIA_BASE_URL;
  return raw;
}

/** Canonical public URL for a storage key (segments are URL-encoded). */
export function mediaUrlForKey(storageKey: string, config: MediaUrlConfig): string {
  const key = normalizeStorageKey(storageKey);
  const base = effectiveMediaBase(config).replace(/\/+$/, '');
  if (!key) return base;
  return `${base}/${key.split('/').map(encodeURIComponent).join('/')}`;
}

/**
 * Extracts the storage key from a stored media URL, or returns null when the
 * value is not a managed-library URL (external http(s) URLs, data URIs, …).
 * Handles the canonical base, the legacy `/api/uploads/` prefix and absolute
 * URLs on the configured base's origin.
 */
export function storageKeyFromUrl(url: string, config: MediaUrlConfig): string | null {
  const trimmed = url?.trim() ?? '';
  if (!trimmed) return null;
  const base = effectiveMediaBase(config);
  let pathPart: string | null = null;
  if (trimmed.startsWith(LEGACY_UPLOADS_PREFIX)) {
    pathPart = trimmed.slice(LEGACY_UPLOADS_PREFIX.length);
  } else if (trimmed === base || trimmed.startsWith(`${base}/`)) {
    pathPart = trimmed.slice(base.length + 1) || '';
  } else if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      if (trimmed.startsWith(`${parsed.origin}${base}/`)) {
        pathPart = parsed.pathname.slice(base.length + 1);
      }
    } catch {
      return null;
    }
  }
  if (pathPart === null) return null;
  let decoded = pathPart;
  try {
    decoded = pathPart.split('/').map((segment) => decodeURIComponent(segment)).join('/');
  } catch {
    return null;
  }
  const key = normalizeStorageKey(decoded);
  return key || null;
}

export function isManagedMediaUrl(url: string, config: MediaUrlConfig): boolean {
  return storageKeyFromUrl(url, config) !== null;
}

/**
 * Normalizes a candidate storage key: forward slashes only, no empty, `.` or
 * `..` segments, no backslashes or control characters. Returns '' for the
 * root and null for anything unsafe or over-long.
 */
export function normalizeStorageKey(raw: string): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.replace(/\\/g, '/').trim().replace(/^\/+/, '').replace(/\/+$/, '');
  if (!cleaned) return '';
  if (/[\u0000-\u001f\u007f]/.test(cleaned)) return null;
  const segments = cleaned.split('/').filter((segment) => segment.length > 0 && segment !== '.');
  if (segments.some((segment) => segment === '..')) return null;
  const joined = segments.join('/');
  if (joined.length > MAX_KEY_LENGTH) return null;
  return joined;
}

/** Splits a normalized key into its folder path and filename. */
export function splitStorageKey(key: string): { folderPath: string; filename: string } {
  const normalized = normalizeStorageKey(key) ?? '';
  const slash = normalized.lastIndexOf('/');
  if (slash === -1) return { folderPath: '', filename: normalized };
  return { folderPath: normalized.slice(0, slash), filename: normalized.slice(slash + 1) };
}

/** True when `key` is strictly inside folder `folderPath` (or below it). */
export function isKeyInsideFolder(key: string, folderPath: string): boolean {
  if (!folderPath) return key.length > 0;
  return key.startsWith(`${folderPath}/`);
}

/** True when `candidate` equals `folder` or sits inside it (move guard). */
export function isSameOrInsideFolder(candidatePath: string, folderPath: string): boolean {
  return candidatePath === folderPath || candidatePath.startsWith(`${folderPath}/`);
}

/**
 * Sanitizes a user-supplied filename for storage: strips any directory
 * components, keeps a safe character set, preserves the (single) extension
 * and caps the length. Returns null when nothing usable remains. Double
 * extensions like `shell.php.jpg` collapse to the final extension only.
 */
export function sanitizeFilename(raw: string): string | null {
  if (typeof raw !== 'string') return null;
  const base = raw.replace(/\\/g, '/').split('/').pop() ?? '';
  const cleaned = base
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\w.\-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/^\.+/, '');
  if (!cleaned || cleaned.startsWith('.')) return null;
  const dot = cleaned.lastIndexOf('.');
  if (dot <= 0 || dot === cleaned.length - 1) {
    // No usable extension — keep the name only if it has a stem.
    const stem = cleaned.replace(/\.+$/g, '').slice(0, MAX_NAME_LENGTH);
    return stem || null;
  }
  const stem = cleaned.slice(0, dot).replace(/\.+$/g, '').replace(/-+$/g, '');
  const ext = cleaned.slice(dot + 1).toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!stem) return null;
  const cappedStem = stem.slice(0, Math.max(1, MAX_NAME_LENGTH - ext.length - 1));
  return ext ? `${cappedStem}.${ext}` : cappedStem;
}

/** Sanitizes a folder name (no extension semantics, no separators). */
export function sanitizeFolderName(raw: string): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw
    .trim()
    .replace(/[\\/]+/g, '-')
    .replace(/[^\w.\-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^\.+/, '')
    .replace(/\.+$/g, '')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_NAME_LENGTH);
  if (!cleaned || cleaned === '.' || cleaned === '..') return null;
  return cleaned;
}

/** Extension (lowercase, no dot) of a filename or key, '' when none. */
export function extensionOf(filename: string): string {
  const dot = filename.lastIndexOf('.');
  if (dot <= 0 || dot === filename.length - 1) return '';
  return filename.slice(dot + 1).toLowerCase().replace(/[^a-z0-9]/g, '');
}

/**
 * Picks the next free filename in a folder: `name.ext`, then `name-2.ext`,
 * `name-3.ext`, … against the set of names already taken there.
 */
export function nextFreeFilename(filename: string, taken: ReadonlySet<string>): string {
  if (!taken.has(filename.toLowerCase())) return filename;
  const ext = extensionOf(filename);
  const stem = ext ? filename.slice(0, filename.length - ext.length - 1) : filename;
  for (let n = 2; n < 10000; n += 1) {
    const candidate = ext ? `${stem}-${n}.${ext}` : `${stem}-${n}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  return `${stem}-${Date.now()}.${ext}`;
}

// ---------------------------------------------------------------------------
// Content sniffing — never trust the browser-supplied MIME type. Magic bytes
// decide what a file really is; the declared type must agree with the sniff
// for formats we can identify.

export type SniffedType = { mimeType: string; extension: string } | null;

function hex(bytes: Uint8Array, start: number, length: number): string {
  return Array.from(bytes.subarray(start, start + length))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function sniffContentType(head: Uint8Array): SniffedType {
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) {
    return { mimeType: 'image/jpeg', extension: 'jpg' };
  }
  if (hex(head, 0, 4) === '89504e47') return { mimeType: 'image/png', extension: 'png' };
  const gif = hex(head, 0, 6);
  if (gif === '474946383761' || gif === '474946383961') return { mimeType: 'image/gif', extension: 'gif' };
  if (hex(head, 0, 4) === '52494646' && hex(head, 8, 4) === '57454250') {
    return { mimeType: 'image/webp', extension: 'webp' };
  }
  if (hex(head, 4, 4) === '66747970') {
    // ISO-BMFF container: AVIF brands vs MP4 brands.
    const brand = Buffer.from(head.subarray(8, 12)).toString('ascii');
    if (brand.startsWith('avif') || brand.startsWith('avis') || brand === 'mif1' || brand === 'msf1') {
      return { mimeType: 'image/avif', extension: 'avif' };
    }
    return { mimeType: 'video/mp4', extension: 'mp4' };
  }
  if (Buffer.from(head.subarray(0, 4)).toString('ascii') === '%PDF') {
    return { mimeType: 'application/pdf', extension: 'pdf' };
  }
  if (hex(head, 0, 2) === '504b' && hex(head, 2, 2) === '0304') {
    // ZIP container — OOXML office formats (docx/xlsx/pptx). The caller
    // accepts only the extensions the settings allow for this family.
    return { mimeType: 'application/zip', extension: 'zip' };
  }
  if (hex(head, 0, 4) === '1a45dfa3') return { mimeType: 'video/webm', extension: 'webm' };
  if (hex(head, 0, 3) === '494433' || hex(head, 0, 2) === 'fffb' || hex(head, 0, 2) === 'fff3' || hex(head, 0, 2) === 'fff2') {
    return { mimeType: 'audio/mpeg', extension: 'mp3' };
  }
  if (Buffer.from(head.subarray(0, 4)).toString('ascii') === 'RIFF' && hex(head, 8, 4) === '57415645') {
    return { mimeType: 'audio/wav', extension: 'wav' };
  }
  if (hex(head, 0, 4) === '4f676753') {
    // Ogg container: audio (vorbis/opus) or video (theora). Default audio.
    return { mimeType: 'audio/ogg', extension: 'ogg' };
  }
  if (hex(head, 0, 4) === 'd0cf11e0') {
    // Legacy OLE office formats (doc/xls/ppt).
    return { mimeType: 'application/msword', extension: 'doc' };
  }
  return null;
}

/** Extensions whose content is plain text and may be sniffed by inspection. */
const TEXT_EXTENSIONS = new Set(['txt', 'md', 'csv', 'svg']);

/**
 * Looks-text-like check used for txt/md/csv/svg/svg uploads: no NUL bytes in
 * the head and valid UTF-8 (replacement-free for the sampled prefix).
 */
export function looksLikeText(head: Uint8Array): boolean {
  if (head.includes(0)) return false;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(head);
    return true;
  } catch {
    return false;
  }
}

export function isTextExtension(extension: string): boolean {
  return TEXT_EXTENSIONS.has(extension.toLowerCase());
}

/** OOXML/zip office extensions share the zip signature. */
export const ZIP_OFFICE_EXTENSIONS: Record<string, string> = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  // The OOXML presentation MIME — not the spreadsheet one this mapping
  // historically carried, which made valid PPTX files fail validation.
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

/** Generic ZIP archives (distinct from the ZIP-based OOXML office files). */
export const ZIP_ARCHIVE_MIME = 'application/zip';
export const ZIP_ARCHIVE_EXTENSION = 'zip';

/** Legacy OLE office extensions and their canonical MIME types. */
export const OLE_OFFICE_MIME: Record<string, string> = {
  doc: 'application/msword',
  xls: 'application/vnd.ms-excel',
  ppt: 'application/vnd.ms-powerpoint',
};

/** MIME type served for a stored extension when we have no better answer. */
export function mimeTypeForExtension(extension: string): string {
  const ext = extension.toLowerCase();
  const table: Record<string, string> = {
    jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp',
    gif: 'image/gif', avif: 'image/avif', svg: 'image/svg+xml',
    pdf: 'application/pdf', txt: 'text/plain; charset=utf-8', md: 'text/markdown; charset=utf-8',
    csv: 'text/csv; charset=utf-8', mp4: 'video/mp4', webm: 'video/webm',
    mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', ogv: 'video/ogg',
    doc: 'application/msword', docx: ZIP_OFFICE_EXTENSIONS.docx,
    xls: 'application/vnd.ms-excel', xlsx: ZIP_OFFICE_EXTENSIONS.xlsx,
    ppt: 'application/vnd.ms-powerpoint', pptx: ZIP_OFFICE_EXTENSIONS.pptx,
  };
  return table[ext] ?? 'application/octet-stream';
}

/** MIME type without parameters (`text/plain; charset=utf-8` → `text/plain`). */
export function baseMimeType(mimeType: string): string {
  return mimeType.split(';')[0]?.trim().toLowerCase() ?? '';
}

export type RenameResolution =
  | { ok: true; filename: string }
  | { ok: false; reason: 'invalid' | 'type-change' };

/**
 * Resolves a user-supplied rename for an existing asset. Rules (server
 * authoritative — the UI pre-fills the extension but never decides):
 *
 * - Names with path separators, control characters or a leading dot are
 *   rejected outright (never silently rewritten into a different name).
 * - When the requested name has no extension, the asset's existing
 *   extension is appended, so renaming `photo.jpg` to `holiday` yields
 *   `holiday.jpg` instead of an extensionless — and therefore invalid —
 *   file.
 * - A different extension is allowed only when it maps to the same MIME
 *   type as the asset (`.jpg` ↔ `.jpeg`); anything that would change the
 *   file's type (`.png` → `.jpg`, `.docx` → `.xlsx`) is rejected.
 */
export function resolveRenameFilename(input: {
  requested: string;
  currentExtension: string;
  currentMimeType: string;
}): RenameResolution {
  const raw = input.requested;
  if (typeof raw !== 'string') return { ok: false, reason: 'invalid' };
  if (/[\u0000-\u001f\u007f]/.test(raw) || raw.includes('/') || raw.includes('\\')) {
    return { ok: false, reason: 'invalid' };
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith('.') || trimmed === '..') return { ok: false, reason: 'invalid' };
  const sanitized = sanitizeFilename(trimmed);
  if (!sanitized) return { ok: false, reason: 'invalid' };
  const ext = extensionOf(sanitized);
  const currentExt = input.currentExtension.toLowerCase();
  if (!ext) {
    return { ok: true, filename: currentExt ? `${sanitized}.${currentExt}` : sanitized };
  }
  if (ext === currentExt) return { ok: true, filename: sanitized };
  if (baseMimeType(mimeTypeForExtension(ext)) === baseMimeType(input.currentMimeType)) {
    return { ok: true, filename: sanitized };
  }
  return { ok: false, reason: 'type-change' };
}
