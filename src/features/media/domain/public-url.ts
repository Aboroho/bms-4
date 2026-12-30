/**
 * Public media URL configuration (`MEDIA_PUBLIC_BASE_URL`).
 *
 * Two distinct responsibilities live in separate settings:
 * - the database-stored `media.baseMediaUrl` generates the INTERNAL,
 *   authenticated media URLs used by the Media Manager and BMS surfaces;
 * - `MEDIA_PUBLIC_BASE_URL` (env-only) identifies the dedicated anonymous
 *   public media domain and generates stable public image URLs of the form
 *   `<base>/<assetId>`.
 *
 * An empty/unset value disables the whole feature: no anonymous serving and
 * no public URL generation — and it NEVER falls back to the BMS domain,
 * because a public URL must never point at an authenticated origin.
 */

const MAX_CONFIG_LENGTH = 300;

export type MediaPublicUrlConfig = {
  /** Normalized absolute https URL prefix without a trailing slash. */
  baseUrl: string;
  /** Lowercase hostname (no port), used to gate the public route. */
  hostname: string;
  /** Lowercase host with port when the configuration carries an explicit one. */
  hostWithPort: string;
};

export type MediaPublicUrlResolution =
  | { enabled: false }
  | { enabled: true; config: MediaPublicUrlConfig };

/**
 * True when `host` (from the trusted request host) matches the configured
 * public host. Whole-string comparison only — never a wildcard or suffix
 * match. A port on the request host is tolerated only when it is the
 * scheme's default (443/80); any other port must match the configured one
 * exactly, so `127.0.0.1:3100` never serves for `127.0.0.1` or vice versa.
 */
export function isPublicMediaHost(host: string | null | undefined, config: MediaPublicUrlConfig): boolean {
  const normalized = normalizeRequestHost(host);
  if (!normalized) return false;
  if (normalized === config.hostWithPort) return true;
  // A request-host port is tolerated only when it is a scheme-default port
  // (443/80); any other port must match the configured one exactly, so
  // `127.0.0.1:3100` never serves for `127.0.0.1` or vice versa.
  const withoutDefaultPort = normalized.replace(/:(443|80)$/, '');
  return withoutDefaultPort !== normalized && withoutDefaultPort === config.hostWithPort;
}

/**
 * Normalizes a request host (`Host` header or derived from the request URL):
 * lowercase, optional port preserved for exact comparison, brackets stripped
 * for IPv6. Never a wildcard match — the whole string must equal.
 */
export function normalizeRequestHost(host: string | null | undefined): string | null {
  if (!host) return null;
  const trimmed = host.trim().toLowerCase();
  if (!trimmed || trimmed.length > 253 + 6) return null;
  return trimmed.startsWith('[') ? trimmed.replace(/^\[/, '').replace(/\](?=:|$)/, '') : trimmed;
}

/**
 * Validates and normalizes `MEDIA_PUBLIC_BASE_URL`.
 *
 * Rules:
 * - empty/whitespace → the feature is disabled (`{ enabled: false }`);
 * - must be an absolute http(s) URL; production requires https;
 * - credentials (user:pass@), query strings and fragments are rejected;
 * - trailing slashes are normalized away;
 * - the hostname must be a real hostname (not a wildcard, not empty).
 *
 * Invalid configured values never silently disable or silently fall back:
 * they throw, so a deployment notices the misconfiguration immediately.
 */
export function resolveMediaPublicBaseUrl(
  raw: string | null | undefined,
  options: { production?: boolean } = {},
): MediaPublicUrlResolution {
  const value = (raw ?? '').trim();
  if (!value) return { enabled: false };
  if (value.length > MAX_CONFIG_LENGTH) {
    throw new Error('MEDIA_PUBLIC_BASE_URL is too long (maximum 300 characters).');
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`MEDIA_PUBLIC_BASE_URL is not a valid absolute URL: "${value.slice(0, 100)}".`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('MEDIA_PUBLIC_BASE_URL must use http:// or https://.');
  }
  if (options.production && url.protocol !== 'https:') {
    throw new Error('MEDIA_PUBLIC_BASE_URL must use https:// in production.');
  }
  if (url.username || url.password) {
    throw new Error('MEDIA_PUBLIC_BASE_URL must not contain credentials.');
  }
  if (url.search) {
    throw new Error('MEDIA_PUBLIC_BASE_URL must not contain a query string.');
  }
  if (url.hash) {
    throw new Error('MEDIA_PUBLIC_BASE_URL must not contain a fragment.');
  }
  if (!url.hostname || url.hostname.includes('*') || /[\s,]/.test(url.hostname)) {
    throw new Error('MEDIA_PUBLIC_BASE_URL must point at a single real hostname (no wildcards).');
  }
  const basePath = url.pathname.replace(/\/+$/, '');
  const baseUrl = `${url.origin}${basePath}`;
  return {
    enabled: true,
    config: {
      baseUrl,
      hostname: url.hostname.toLowerCase(),
      hostWithPort: url.host.toLowerCase(),
    },
  };
}

/**
 * Stable anonymous URL for one public asset:
 * `https://images.example.com/media/public/<assetId>`. Identity is the
 * MediaAsset ID — renames, folder moves and provider migrations never
 * change it (the route resolves the asset's CURRENT storage key).
 */
export function publicMediaUrlForAsset(assetId: string, config: MediaPublicUrlConfig): string {
  return `${config.baseUrl}/${encodeURIComponent(assetId)}`;
}
