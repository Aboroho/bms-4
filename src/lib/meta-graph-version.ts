/**
 * The single source of truth for the Meta Graph API version.
 *
 * Every Meta-facing integration in BMS (Messenger/Instagram/WhatsApp
 * messaging in the communications feature and the ecommerce Conversions API
 * delivery) MUST build Graph API URLs through `metaGraphApiVersion()` — never
 * a hardcoded `vXX.Y` literal. `META_GRAPH_API_VERSION` is the ONLY override;
 * the default below is the current supported version at the time of writing.
 *
 * Upgrade procedure: verify every endpoint in use supports the target version
 * in Meta's official changelog (developers.facebook.com/docs/graph-api/changelog),
 * set `META_GRAPH_API_VERSION`, run the full test suite, and watch delivery /
 * webhook health on the Meta settings page. Versions are removed on Meta's
 * schedule (e.g. v20.0 was removed in September 2026), so a stale pin silently
 * breaks delivery — which is why this constant must never be bypassed.
 */
export const DEFAULT_META_GRAPH_API_VERSION = 'v27.0';

export function metaGraphApiVersion(): string {
  const configured = process.env.META_GRAPH_API_VERSION?.trim();
  return configured && /^v\d+\.\d+$/.test(configured) ? configured : DEFAULT_META_GRAPH_API_VERSION;
}
