import 'server-only';

import { credentialEncryptionReady } from './credential-store';
import { metaGraphApiVersion } from '@/lib/meta-graph-version';

/**
 * Meta application configuration and webhook endpoint view.
 *
 * One centrally owned Meta Developer App is shared by all stores. Its
 * credentials come exclusively from environment variables — the App Secret and
 * access tokens never reach the browser. The callback URL shown on the
 * settings page is built from the deployment's configured canonical public
 * base URL (never the incoming Host header), exactly like the courier webhook
 * endpoint view.
 */

export const META_WEBHOOK_PATH = '/api/webhooks/meta/messaging';

export type MetaAppConfig = {
  appId: string | null;
  appSecret: string | null;
  webhookVerifyToken: string | null;
  oauthRedirectUri: string | null;
  /** Graph API version, centralized so it can be upgraded in one place. */
  graphApiVersion: string;
  /** Environment variables that are missing, for clear settings warnings. */
  missing: string[];
  /** True when every variable needed for OAuth + webhooks is configured. */
  configured: boolean;
  /**
   * Whether access tokens can be safely encrypted/decrypted on this
   * deployment (shared COURIER_CREDENTIALS_ENCRYPTION_KEY valid). OAuth and
   * WhatsApp connection must refuse to start when this is false — a token
   * that cannot be stored must never look "connected".
   */
  encryptionReady: boolean;
};

/**
 * The Graph API version lives in `@/lib/meta-graph-version` — the single
 * source of truth shared with the ecommerce Conversions API delivery — and is
 * re-exported here for existing communications callers. Never hardcode a
 * `vXX.Y` literal anywhere; use `metaGraphApiVersion()`.
 */
export { DEFAULT_META_GRAPH_API_VERSION, metaGraphApiVersion } from '@/lib/meta-graph-version';

export function metaAppConfig(): MetaAppConfig {
  const appId = process.env.META_APP_ID?.trim() || null;
  const appSecret = process.env.META_APP_SECRET?.trim() || null;
  const webhookVerifyToken = process.env.META_WEBHOOK_VERIFY_TOKEN?.trim() || null;
  const oauthRedirectUri = process.env.META_OAUTH_REDIRECT_URI?.trim() || null;
  const encryptionReady = credentialEncryptionReady();
  const missing: string[] = [];
  if (!appId) missing.push('META_APP_ID');
  if (!appSecret) missing.push('META_APP_SECRET');
  if (!webhookVerifyToken) missing.push('META_WEBHOOK_VERIFY_TOKEN');
  if (!encryptionReady) missing.push('COURIER_CREDENTIALS_ENCRYPTION_KEY');
  return {
    appId,
    appSecret,
    webhookVerifyToken,
    oauthRedirectUri,
    graphApiVersion: metaGraphApiVersion(),
    missing,
    configured: missing.length === 0,
    encryptionReady,
  };
}

export type MetaWebhookEndpointView = {
  /** Canonical public base URL without a trailing slash, when configured. */
  baseUrl: string | null;
  source: 'PUBLIC_BASE_URL' | 'BETTER_AUTH_URL' | null;
  /** The absolute callback URL when a base URL is configured. */
  callbackUrl: string | null;
  /** The path portion alone, always available. */
  path: string;
  warnings: string[];
};

function readBaseUrl(): { baseUrl: string | null; source: MetaWebhookEndpointView['source']; invalid: string | null } {
  const candidates: Array<{ value: string | undefined; source: NonNullable<MetaWebhookEndpointView['source']> }> = [
    { value: process.env.PUBLIC_BASE_URL, source: 'PUBLIC_BASE_URL' },
    { value: process.env.BETTER_AUTH_URL, source: 'BETTER_AUTH_URL' },
  ];
  for (const candidate of candidates) {
    const raw = candidate.value?.trim();
    if (!raw) continue;
    try {
      const url = new URL(raw);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        return { baseUrl: null, source: null, invalid: `${candidate.source} is not an http(s) URL.` };
      }
      return { baseUrl: `${url.origin}${url.pathname.replace(/\/+$/, '')}`, source: candidate.source, invalid: null };
    } catch {
      return { baseUrl: null, source: null, invalid: `${candidate.source} is not a valid URL.` };
    }
  }
  return { baseUrl: null, source: null, invalid: null };
}

function isLocalHost(hostname: string): boolean {
  return (
    hostname === 'localhost' ||
    hostname === '::1' ||
    hostname === '0.0.0.0' ||
    /^127\./.test(hostname) ||
    /^10\./.test(hostname) ||
    /^192\.168\./.test(hostname) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(hostname)
  );
}

/** The callback URL Meta should call, with honest warnings when it cannot work. */
export function metaWebhookEndpointView(): MetaWebhookEndpointView {
  const { baseUrl, source, invalid } = readBaseUrl();
  const warnings: string[] = [];
  if (invalid) warnings.push(invalid);
  if (!baseUrl) {
    warnings.push(
      'No public base URL is configured, so the webhook callback address cannot be shown. Set PUBLIC_BASE_URL (for example https://admin.example.com) and restart the app.',
    );
  } else {
    const url = new URL(baseUrl);
    if (isLocalHost(url.hostname)) {
      warnings.push(
        `The configured public base URL (${baseUrl}) points at a local or private address. Meta cannot deliver webhooks to it; set PUBLIC_BASE_URL to the public HTTPS address of this deployment.`,
      );
    } else if (url.protocol !== 'https:') {
      warnings.push('The configured public base URL is not HTTPS. Meta only delivers webhooks to HTTPS endpoints.');
    }
  }
  return {
    baseUrl,
    source,
    callbackUrl: baseUrl ? `${baseUrl}${META_WEBHOOK_PATH}` : null,
    path: META_WEBHOOK_PATH,
    warnings,
  };
}

/**
 * The OAuth redirect URI: explicit META_OAUTH_REDIRECT_URI when configured,
 * otherwise derived from the canonical public base URL. Null when neither is
 * available — the settings page then explains what to configure.
 */
export function metaOAuthRedirectUri(): string | null {
  const config = metaAppConfig();
  if (config.oauthRedirectUri) return config.oauthRedirectUri;
  const { baseUrl } = readBaseUrl();
  return baseUrl ? `${baseUrl}/api/meta/oauth/callback` : null;
}
