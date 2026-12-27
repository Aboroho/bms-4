# Ecommerce tracking and analytics system

The implementation separates three concerns: server-side provider configuration/events, consent-gated browser pixels, and a privacy-minimized live-session counter.

## Provider configuration and event delivery

`EcommerceTrackingConfig` holds enabled flags, public Meta pixel/Google measurement/TikTok pixel IDs, encrypted server credentials, event toggles and field mappings. Admin reads mask identifiers and report whether secrets are configured; provider secrets are never returned. Mapping validation restricts source fields/transforms and locks required provider fields.

Server-side order events are queued in `EcommerceTrackingEvent` with site/platform/event ID deduplication, then delivered by the tracking retry worker. BMS-created COD orders can enqueue Purchase events after successful order creation. A bKash Purchase is queued only after the provider payment has passed server-side verification and BMS settlement. Delivery webhooks use the existing `EcommerceTrackingLog` outbox. Provider errors are sanitized for admin-facing logs and retries are cron-triggered or manually queued by authorized admins.

**Provider contract shapes (do not regress):**

- **Meta Conversions API** — event-level fields are only `event_name`, `event_time`, `event_id`, `action_source`, `event_source_url`, `user_data` and `custom_data`. Commerce fields (`value`, `currency`, `content_ids`, `contents`, `search_string`, `content_name`, …) are always nested in `custom_data`; identifiers live in `user_data` (email/phone SHA-256 normalized by the builder; `client_ip_address`/`client_user_agent` raw, only when derived from ingest headers). Purchase `content_ids` are the order's product/SKU ids (never item objects); value is a JSON number; currency defaults to BDT. User mappings fill gaps only — they can never overwrite the mandatory provider fields, and legacy flat mappings stored before this contract are normalized automatically (`value` → `custom_data.value`, etc.). The Graph version comes from the shared `metaGraphApiVersion()` (`src/lib/meta-graph-version.ts`), and the access token is sent as a Bearer header.
- **TikTok Events API 2.0** — body `{event_source: 'web', event_source_id: <pixel>, data: [event], test_event_code?}`; per-event `user` (email/phone hashed, ip/user_agent raw), `page`, and `properties` (value/currency/contents with `content_id`).
- **Google Measurement Protocol** — `{client_id, timestamp_micros, events: [{name, params}]}` with GA4 parameter names.
- **Delivery is judged on the response body**, not the HTTP status alone: a Meta Graph `error` object (code/message/fbtrace_id preserved), Meta `events_received: 0`, or a TikTok body `code !== 0` all count as rejection and retry; transport failures stay distinguishable (no HTTP status). Test sends use each provider's test mechanism (`test_event_code` for Meta/TikTok, `debug_mode` + `debug_test_code` for Google).
- **Purchase identity is stable**: server Purchase events carry a deterministic event ID derived from the order (`purchase_<sha256(orderId)>` prefix) so browser/server duplicates and retries deduplicate at the provider.

## Browser client and consent

`src/features/ecommerce/ui/tracking-client.ts` exposes `createEcommerceTrackingClient` with:

- `initialize(consentGranted)` — vendor scripts are initialized only after consent. Denial revokes Meta consent, sends Google analytics/ads consent as denied, and disables TikTok cookies. Provider initialization is deduplicated by ID.
- `track(event)` — accepts browser events other than Purchase, respects the site's event toggles and the current consent flag, loads Meta/Google/TikTok pixels only when enabled, and sends a matching event to the server with a shared event ID for deduplication.
- `heartbeat()` and `startHeartbeat()` — sends a heartbeat only when consent is granted. The default heartbeat cadence is 90 seconds while visible.

The client posts to relative paths under the configured HTTPS Ecommerce API base using `X-Ecommerce-Public-Tracking-Key`, `credentials: omit` and `cache: no-store`. Do not embed provider access tokens or site API secrets in browser code.

The event catalogue includes PageView, ViewContent, Search, AddToCart, RemoveFromCart, ViewCart, InitiateCheckout, AddPaymentInfo, AddShippingInfo, Login, Lead and CompleteRegistration in the browser; Purchase is server-only. Google event names map to GA4-style names (`ViewContent` → `view_item`, `RemoveFromCart` → `remove_from_cart`, `ViewCart` → `view_cart`, `AddShippingInfo` → `add_shipping_info`, `Login` → `login`). The server handles provider-specific event payloads and keeps the browser payload deliberately limited.

## Public tracking key and request controls

An admin with `ecommerce.manage` can issue/rotate a publishable `ec_track_…` key. Only its SHA-256 hash is stored; plaintext is displayed once. Rotating replaces the prior key. The key authenticates only heartbeat and browser event routes, not ordinary Ecommerce API calls.

For public browser requests, the API requires the configured storefront `Origin`. CORS must also permit that origin via `API_CORS_ORIGINS`. The server:

- rejects `Purchase` and any customer/order object from browser events;
- requires a page URL, when supplied, to use the configured storefront origin and HTTPS;
- requires supplied referrers to be HTTPS;
- strips URL query strings and fragments from explicit page/referrer fields in both the browser client and server payload. `search_string` (trimmed, length-capped) is kept so Search events can populate `custom_data.search_string`; browser events may also carry `content_ids`/`content_name`/`content_type` for product/cart/checkout events — never order or customer identifiers;
- derives the client IP and user agent **from the request headers at ingest** (`x-forwarded-for` first hop / `x-real-ip`, `user-agent`) and overwrites any body-supplied values on the public path; they are forwarded raw (never hashed, never fabricated) as Meta `user_data.client_ip_address`/`client_user_agent` and TikTok `user.ip`/`user.user_agent`;
- accepts batches of at most 100 events.

This origin check supplements but does not replace the publishable key: browser keys are visible to storefront visitors and must not be treated as provider secrets. Third-party browser SDKs may still inspect the current document location; do not put personal or secret values in storefront URL paths or query strings.

## Privacy-minimized live visitor sessions

The client generates random visitor and session IDs in `sessionStorage`; it rotates the session after 30 minutes of inactivity. The server hashes both identifiers before persistence in `EcommerceVisitorSession`, sets a five-minute expiry, and refreshes expiry on each heartbeat. The analytics page reports live sessions from unexpired rows and sessions first seen today. IP address, full URL and user-agent are not stored in this model. The tracking cron deletes expired sessions in bounded batches.

## Admin and code locations

- `/ecommerce/site/[siteId]/tracking` configures provider toggles/mappings, rotates the public key and reviews delivery events.
- `/ecommerce/site/[siteId]/analytics` shows site-scoped non-test order/payment totals, top products and visitor session counts.
- `/api/ecommerce/v1/cron/tracking` requires `ECOMMERCE_CRON_SECRET` (minimum 32 bytes), processes bounded retry queues sequentially, and prunes expired sessions.

Consent transitions, browser vendor runtime behavior, and real provider delivery still require browser/provider integration testing; current unit coverage does not constitute a consent-management certification.