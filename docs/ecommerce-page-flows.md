# Ecommerce pages and user flows

## Dashboard routes

All routes live under the authenticated BMS dashboard:

| Route | Purpose | Main permission |
|---|---|---|
| `/ecommerce` | Search, status-filter and paginate storefront sites; create, deactivate/reactivate with confirmation, and link to API docs / attribution tools. Deactivation is reversible and preserves site history. | `ecommerce.view`; site creation/status changes require `ecommerce.manage`. |
| `/ecommerce/[siteId]` | Site overview, status and quick links. | `ecommerce.view`. |
| `/ecommerce/[siteId]/config` | Public URL, order-store, catalogue/site, feed and webhook configuration. | `ecommerce.manage` for edits. |
| `/ecommerce/[siteId]/payments` | COD and bKash settings, encrypted credential entry, credential test. | `ecommerce.manage`. |
| `/ecommerce/[siteId]/stores` and `/catalog` | Associate stores/order store and publish products. | `ecommerce.manage`. |
| `/ecommerce/[siteId]/keys` | Issue/revoke site API credentials and view non-secret metadata. | Key-management permission; live issuance is admin-gated. |
| `/ecommerce/[siteId]/playground` | Site-bound API test console. Writes require explicit confirmation; blank-key COD writes use temporary test credentials. | `ecommerce.playground`. |
| `/ecommerce/[siteId]/tracking` | Provider settings, mapping preview/test, public browser-key rotation and outbox review. | `ecommerce.tracking.view`; changes/rotation require `ecommerce.manage`. |
| `/ecommerce/[siteId]/analytics` | Site-scoped order/payment/visitor reports. | `ecommerce.analytics.view`. |
| `/ecommerce/attribution` | Correct eligible Ecommerce order-to-site attribution with a reason and audit record. | `ecommerce.attribution.correct` (admin-only). |
| `/ecommerce/docs` | API reference rendered from OpenAPI. | `ecommerce.view`. |
| `/order/delivery_charge` and `/order/delivery_charge/[storeId]` (formerly `/settings/delivery`, now redirecting) | Store-owned delivery charges: default rate, district groups, priority reordering and an effective-rate preview for every Bangladesh district. | `store.settings.view`. |

The Store Manager seed includes `ecommerce.analytics.view`; attribution correction and API playground remain admin-only.

## Site launch flow

1. Create a site and set its HTTPS public storefront URL.
2. Associate active BMS stores, choose one active associated order store, and publish products via `ALL_ACTIVE` or selected overrides.
3. Configure the order store's delivery charges at `/order/delivery_charge/[storeId]` (default charge plus priority-ordered district groups) and set the site's COD/guest-checkout policy. The storefront inherits those rates; there is no per-site delivery configuration.
4. Issue a scoped site API key for the storefront integration. Keep live keys in the storefront server environment, not browser JavaScript.
5. If using bKash, configure sandbox credentials first, enable only after all four credentials are present, and validate credentials with the non-charging token test. The test consumes the shared token-call budget.
6. Configure server-side tracking providers as needed. Rotate/copy the publishable browser tracking key once, and wire it only into the consent-aware storefront client.
7. Confirm CORS origins, the public storefront URL, monitoring and cron configuration before production rollout.

## Storefront checkout flow

- The browser reads `/site` or `/config`, catalogue, aggregate inventory and shipping quotes with a site API credential.
- COD uses `POST /checkout` or `/orders` with an idempotency key. The server re-prices, checks inventory/coupon/delivery and creates a Website order through BMS.
- bKash uses `POST /payments/bkash` with a **live** site API key even when the provider is in sandbox. The API validates a same-origin HTTPS return URL, creates a pending order/payment, and returns a provider redirect plus a one-time payment status capability. The browser redirects to bKash.
- The bKash callback returns to the API, which validates state/signature and executes or queries the provider. The customer is redirected to the stored return path with payment ID/status; the storefront can poll `/payments/bkash/status` with the payment capability. Only server-verified provider completion updates BMS collection and order payment status.

## Tracking and analytics flow

The storefront obtains public tracking configuration using its site API key. It should call `initialize(true)` only after its consent UI grants tracking. Consent denial disables vendor consent/cookies and prevents beacons. Browser events use the publishable key; purchase events are generated server-side after COD order creation or verified bKash settlement. Heartbeats refresh a five-minute live session. The analytics page excludes test orders.

## Attribution correction flow

An authorized administrator selects an Ecommerce order, a target site and a reason. The service runs conflict and eligibility checks transactionally: an order with a payment attempt or tracking event/log cannot be moved; customer-linked orders require the same canonical BMS customer to already have a target-site account association; target external-reference or idempotency collisions are rejected. A successful correction moves only the Ecommerce site/customer association and related idempotency ownership, then records before/after activity. It does not rewrite the BMS order's stock movements.

## Playground safety

The API playground builds its operation catalog from OpenAPI paths/methods, groups and searches by tag, and validates the proxy route against that same contract. It accepts query parameters only when declared by the operation, supports site/feed/customer/public-tracking credentials in masked fields, shows safe response headers, and generates cURL templates with credentials and sensitive body/query fields replaced by placeholders. It redacts secrets from response JSON and deletes temporary test credentials after each request. Temporary credentials can create marked test COD orders but are rejected for bKash checkout/status and for real provider event delivery. bKash checkout requires a pasted live site API key and an explicit confirmation because it makes a real provider request in the site's configured sandbox/production environment. The provider callback is a state-changing GET and requires explicit UI and server-side proxy confirmation; callback signature/state values are omitted from generated cURL templates.