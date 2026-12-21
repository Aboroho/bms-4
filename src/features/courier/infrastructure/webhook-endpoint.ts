import 'server-only';

import { COURIER_WEBHOOK_ENDPOINT_PREFIX } from '@/features/courier/application/workflows/courier-webhook-requests';

/**
 * The URL a provider should call.
 *
 * It is built from the deployment's configured canonical public base URL —
 * never from the incoming `Host` header and never from a hardcoded domain —
 * because a webhook URL shown on a settings page must match the address the
 * provider is registered against. When nothing is configured the UI says so
 * instead of inventing an address.
 */

export type CourierWebhookEndpointView = {
  /** Canonical public base URL without a trailing slash, when configured. */
  baseUrl: string | null;
  /** Which configuration supplied the base URL. */
  source: 'PUBLIC_BASE_URL' | 'BETTER_AUTH_URL' | null;
  /** Full endpoint pattern relative to the base URL, e.g. /api/courier/webhook/steadfast. */
  pathFor: Record<string, string>;
  warnings: string[];
};

function readBaseUrl(): { baseUrl: string | null; source: CourierWebhookEndpointView['source']; invalid: string | null } {
  const candidates: Array<{ value: string | undefined; source: NonNullable<CourierWebhookEndpointView['source']> }> = [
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
      return {
        baseUrl: `${url.origin}${url.pathname.replace(/\/+$/, '')}`,
        source: candidate.source,
        invalid: null,
      };
    } catch {
      return { baseUrl: null, source: null, invalid: `${candidate.source} is not a valid URL.` };
    }
  }
  return { baseUrl: null, source: null, invalid: null };
}

function isLocalHost(hostname: string): boolean {
  return hostname === 'localhost'
    || hostname === '::1'
    || hostname === '0.0.0.0'
    || /^127\./.test(hostname)
    || /^10\./.test(hostname)
    || /^192\.168\./.test(hostname)
    || /^172\.(1[6-9]|2\d|3[01])\./.test(hostname);
}

export function courierWebhookEndpointView(providers: string[]): CourierWebhookEndpointView {
  const { baseUrl, source, invalid } = readBaseUrl();
  const warnings: string[] = [];
  if (invalid) warnings.push(invalid);
  if (!baseUrl) {
    warnings.push('No public base URL is configured, so the provider webhook address cannot be shown. Set PUBLIC_BASE_URL (for example https://admin.example.com) and restart the app.');
  } else {
    const url = new URL(baseUrl);
    if (isLocalHost(url.hostname)) {
      warnings.push(`The configured public base URL (${baseUrl}) points at a local or private address. A courier on the internet cannot reach it; set PUBLIC_BASE_URL to the public address of this deployment.`);
    }
    if (url.protocol !== 'https:' && process.env.NODE_ENV === 'production') {
      warnings.push('The configured public base URL is not HTTPS. Courier providers will not deliver signed webhooks over plain HTTP in production.');
    }
  }
  return {
    baseUrl,
    source,
    pathFor: Object.fromEntries(providers.map((provider) => [
      provider,
      `${COURIER_WEBHOOK_ENDPOINT_PREFIX}/${provider}`,
    ])),
    warnings,
  };
}
