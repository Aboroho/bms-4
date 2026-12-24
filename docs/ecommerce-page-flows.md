# Ecommerce pages and user flows

## Dashboard routes

Ecommerce site management is **one** consolidated dashboard. The site directory
stays in the normal BMS dashboard; each site opens its own dashboard in a new tab.

| Route | Purpose | Main permission |
|---|---|---|
| `/ecommerce` | The site directory. Search, status-filter and paginate storefront sites, create them, and deactivate/reactivate with confirmation. Each row has a **Manage site** link (`target="_blank" rel="noopener noreferrer"`) that opens that site's dashboard in a new tab. Creating a site returns here, never to a second dashboard. | `ecommerce.view`; creation and status changes require `ecommerce.manage`. |
| `/ecommerce/site/[siteId]` | The site dashboard shell: site name, status, slug, storefront URL, site-specific navigation and a way back to the directory. Its own route group **outside** `(dashboard)`, so it does not inherit the BMS `AppShell`, business navigation, global store selector or cart drawer. The site is resolved and authorized on the server on every request. | `ecommerce.view`. |
| `/ecommerce/site/[siteId]` (Overview) | Status, setup checklist and site facts. | `ecommerce.view`. |
| `…/general` | Identity, storefront URL, checkout behaviour, pre-order message, Meta feed. | `ecommerce.manage` for edits. |
| `…/catalogue` | Which master products this site publishes (`ALL_ACTIVE` or `SELECTED`). Publication is site-specific; prices and stock stay with the business and its stores. | `ecommerce.manage` for edits. |
| `…/stores` | Associated stores and the order-creation store. Stock is never owned by the site. | `ecommerce.manage` for edits. |
| `…/delivery` | Read-only view of the **store-owned** delivery configuration this site inherits, with a link to edit it on the store. There is no editable site-level delivery configuration. | `ecommerce.view`; store charge details need `store.settings.view`. |
| `…/payments` | The effective, store-scoped payment configuration **and its source**, with a link to the store payment settings. The preserved legacy site-level bKash settings appear only while they still apply. | `ecommerce.view`; `store.payments.manage` to edit the store's settings. |
| `…/content` | Content, with tabs **Pages** and **Banners**. | `ecommerce.manage` for edits. |
| `…/seo` | Site-wide SEO defaults. | `ecommerce.manage` for edits. |
| `…/reviews` | Review moderation queue for this site. | `ecommerce.manage` to moderate. |
| `…/customers` | Guest checkout, customer-account policy and password-reset email status. | `ecommerce.view`. |
| `…/integrations` | Integrations, with tabs **API credentials** and **API documentation**. | `ecommerce.keys.manage` for credentials. |
| `…/integrations/docs` | **API User Documentation** — the consumer reference for external storefront developers. | `ecommerce.view`. |
| `…/integrations/manage` | **API Manager Documentation** — how BMS staff operate the API for this site. | `ecommerce.view`. |
| `…/tracking` | Tracking, with tabs **Configuration** and **Event logs**. | `ecommerce.tracking.view`; `ecommerce.manage` to change. |
| `…/analytics` | Site-scoped order, payment and visitor reports. | `ecommerce.analytics.view`. |
| `…/playground` | Site-bound API test console. Writes require explicit confirmation. | `ecommerce.playground`. |
| `/ecommerce/site/store-payments/[storeId]` | Store-owned payment settings, reached from a site's Payments page. The single editable implementation. | `store.payments.manage`. |
| `/ecommerce/attribution` | Correct eligible Ecommerce order-to-site attribution with a reason and audit record. | `ecommerce.attribution.correct` (admin-only). |
| `/ecommerce/docs` | The API consumer reference, reachable from the directory for convenience. Renders the same generated component as `…/integrations/docs`. | `ecommerce.view`. |
| `/order/delivery_charge` and `/order/delivery_charge/[storeId]` | Store-owned delivery charges: default rate, district groups, priority reordering and an effective-rate preview for every Bangladesh district. | `store.settings.view`. |

### Obsolete routes (redirect only)

These no longer render a dashboard; each redirects to its equivalent in the
consolidated site dashboard, which resolves and authorizes the site on the server
before rendering anything:

- `/cms`, `/cms/[siteId]` and every `/cms/[siteId]/*` page → `/ecommerce` and `/ecommerce/site/[siteId]/*`.
- `/cms/store-payments/[storeId]` → `/ecommerce/site/store-payments/[storeId]`.
- `/ecommerce/[siteId]` and every `/ecommerce/[siteId]/*` page → `/ecommerce/site/[siteId]/*`.

There is no "Classic admin" entry and no second site-management navigation.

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

The API playground builds its operation catalog from the single canonical route contract — the same source as the OpenAPI document and the dispatcher — so only supported operations are offered, each shown with its auth model and required scopes. The server-side proxy validates the operation, method, path parameters, declared query parameters, an allowlisted header set, and the request body against the operation's declared schema; it never accepts an upstream URL. It accepts query parameters only when declared by the operation, supports site/feed/customer/public-tracking credentials in masked fields, shows safe response headers, and generates cURL templates with credentials and sensitive body/query fields replaced by placeholders. It redacts secrets from response JSON and deletes temporary test credentials after each request. Temporary credentials can create marked test COD orders but are rejected for bKash checkout/status and for real provider event delivery. bKash checkout requires a pasted live site API key and an explicit confirmation because it makes a real provider request in the site's configured sandbox/production environment. The provider callback is a state-changing GET and requires explicit UI and server-side proxy confirmation; callback signature/state values are omitted from generated cURL templates.