# Ecommerce Platform Expansion

This document covers the expanded Ecommerce platform: the dedicated per-site
CMS dashboard, multi-store stock semantics, customer-facing order tracking,
reviews, wishlist, password reset, static pages, banners and store-scoped
payments. The API consumer reference lives in each site's dashboard
under **Integrations → API documentation**; this document covers the module's
internals and data model.

## Architecture (unchanged, extended)

The request path is and remains:

```
Browser → Storefront Next.js backend → BMS Ecommerce API (/api/ecommerce/v1) → BMS workflows → PostgreSQL
```

- The browser NEVER calls BMS directly and never sees a BMS credential. Each
  storefront's Next.js backend holds a per-site, scope-limited API key
  (`ec_live_…`) and calls the BMS API server-side.
- All storefront business rules (availability, ordering, payments, delivery)
  are resolved server-side in BMS. Strict zod schemas (`.strict()`) act as DTO
  allowlists; unknown fields are rejected.

## Consolidated site dashboard — `/ecommerce/site/[siteId]`

Site management used to exist twice: `/cms/[siteId]` (the CMS experience) and
`/ecommerce/[siteId]` (the "Classic admin"). They are now **one** dashboard,
built from the CMS experience, in its own Next.js route group **outside**
`(dashboard)` so it does not inherit the BMS `AppShell`, business navigation,
global store selector or cart drawer.

The site directory at `/ecommerce` stays in the normal BMS dashboard. Each row
has a **Manage site** link using `target="_blank" rel="noopener noreferrer"`,
and creating a site returns to the directory.

Fourteen dedicated pages, with closely related submodules as tabs:

| Page | Route | Contents |
| --- | --- | --- |
| Overview | `/ecommerce/site/[siteId]` | Status, setup checklist, site facts |
| General | `…/general` | Identity, storefront URL, order policy, pre-order message, Meta feed |
| Catalogue | `…/catalogue` | Product publication (`ALL_ACTIVE`/`SELECTED`) |
| Stores & inventory | `…/stores` | Order-creation store + associated stock stores |
| Delivery | `…/delivery` | Inherited **store** delivery config (read-only + link) |
| Payments | `…/payments` | Effective store-scoped payment config **and its source** + preserved legacy settings |
| Content | `…/content` | Tabs: **Pages**, **Banners** |
| SEO | `…/seo` | Site-wide SEO defaults |
| Reviews | `…/reviews` | Moderation queue (approve/reject/delete) |
| Customers | `…/customers` | Guest checkout, account policy, password-reset email status |
| Integrations | `…/integrations` | Tabs: **API credentials**, **API documentation** |
| ↳ API reference | `…/integrations/docs` | Consumer documentation for storefront developers |
| ↳ Managing the API | `…/integrations/manage` | Staff/administrator documentation |
| Tracking | `…/tracking` | Tabs: **Configuration**, **Event logs** |
| Analytics | `…/analytics` | Site-scoped order/payment/visitor reports |
| API Playground | `…/playground` | Site-bound API test console |

Permissions: reading requires `ecommerce.view`; mutations require
`ecommerce.manage` (keys: `ecommerce.keys.manage`, store payments:
`store.payments.manage`, playground: `ecommerce.playground`, tracking:
`ecommerce.tracking.view`, analytics: `ecommerce.analytics.view`). The layout
resolves and authorizes the site **on the server on every request**, and each
page resolves it again, so a `siteId` supplied by the browser is never treated
as proof of access. Every query and mutation is scoped by `siteId` inside its
where-clause, so a page/banner/review id from another site can never be read or
mutated through this site (IDOR protection; covered by
`tests/integration/ecommerce-product-reviews-sites.test.ts` and
`tests/integration/ecommerce-api-security.test.ts`).

The obsolete routes are **redirects only**: `/cms`, `/cms/[siteId]`,
`/cms/[siteId]/*`, `/cms/store-payments/[storeId]`, `/ecommerce/[siteId]` and
`/ecommerce/[siteId]/*` each redirect to the consolidated dashboard, which
re-checks access before rendering. There is no second editable implementation of
any setting, and no "Classic admin" entry.

### Store-owned settings are never duplicated

Delivery charges and payment configuration belong to the **order-creation
store**. The site dashboard shows them read-only with their effective source and
links to the store page that owns them (`/order/delivery_charge/[storeId]` and
`/ecommerce/site/store-payments/[storeId]`). The preserved legacy site-level
bKash settings are displayed only while they still apply, and are never a second
editable source of the same truth.

## Multi-store stock semantics

- Exactly ONE order-creation store (`EcommerceSiteConfig.orderStoreId`);
  multiple associated stock stores (`EcommerceSiteStore`).
- Public availability = aggregated **Available** bucket across associated
  active stores only. Booked / Incoming Transit / Damaged are never counted or
  exposed, and no store-level breakdown is ever returned to customers.
- Orders are created in the order store through the existing `createOrder`
  workflow (channel WEBSITE):
  - **Case A** — order store has stock: normal workflow.
  - **Case B** — order store short, associated stores cover: line goes
    internally `ON_HOLD` and the EXISTING system label **Store transfer
    requested** is raised. Customers see “Order processing”. Stock moves only
    through the existing transfer workflow/ledger.
  - **Case C** — total insufficient: internal `PRE_ORDER`; customers see
    “Pre-order” plus the site's configured `preorderMessage`.
  - Mixed orders follow the existing whole-order line rule (spec 9.2 of the
    order domain): all initial lines share one status.
- The storefront API actor holds least-privilege order/stock permissions on
  the site's associated stores only, which is what lets the existing
  transfer-label logic see associated-store stock.
- Concurrency: the aggregate sufficiency check runs inside the order
  transaction with the associated stores' Available balance rows locked
  (`SELECT … FOR UPDATE`), so simultaneous checkouts serialize and cannot
  oversell when `allowLowStockOrders=false`.

## Customer-facing status mapping

`src/features/ecommerce/domain/policies/customer-status.ts` is the single
translation surface. Internal status → customer status:

| Internal | Customer | Label |
| --- | --- | --- |
| PENDING / ON_HOLD / MIXED / PD_PROCESSING / PX_PROCESSING | PROCESSING | Order processing |
| PRE_ORDER | PRE_ORDER | Pre-order |
| CONFIRMED | CONFIRMED | Confirmed |
| READY_TO_DISPATCH / PACKAGED | PREPARING_SHIPMENT | Preparing shipment |
| DISPATCHED / PARTIALLY_DELIVERED | SHIPPED | Shipped |
| DELIVERED | DELIVERED | Delivered |
| RETURN_PROCESSING / DAMAGED / LOST | RETURN_PROCESSING | Return processing |
| RETURNED | RETURNED | Returned |
| EXCHANGE_PROCESSING / PARTIALLY_EXCHANGED | EXCHANGE_PROCESSING | Exchange processing |
| EXCHANGED | EXCHANGED | Exchanged |
| CANCELLED | CANCELLED | Cancelled |

Store transfers (internal ON_HOLD + label) read as normal processing. Staff
notes, internal labels, inventory buckets, costs and financial figures never
appear in customer responses. Order tracking (`/orders/track`,
`/tracking/guest`, `/orders/:id/tracking`) returns mapped statuses for the
order AND every line item, product names/images/variants/quantities and a
deduplicated customer timeline. Guest tracking requires order code + exact
phone, answers the same 404 for wrong code or wrong phone, and is rate
limited.

## Reviews & ratings

`EcommerceProductReview` — site-scoped, rating 1–5, plain text (markup
stripped server-side), guest-friendly (display name, no account required).
`verifiedPurchase` is derived server-side from the account's DELIVERED order
lines. One review per account per product per site (DB unique). All reviews
land `PENDING`; only `APPROVED` reviews are public and counted in summaries
(`GET /catalog/products/{productId}/reviews`). Moderation UI
lives in the CMS. Rate limited (5/hour per identity).

## Wishlist

`EcommerceWishlist`/`EcommerceWishlistItem` — site-scoped. Guests receive an
opaque 256-bit token (`ec_wish_…`); only its SHA-256 hash is stored. The API
never accepts arbitrary customer ids — an account wishlist is always derived
from the authenticated customer session. Adds are idempotent (DB unique);
`POST /wishlist/merge` unions a guest wishlist into the account on login and
consumes the guest token.

## Password reset

- `POST /customers/password-reset/request` — always 202 with an identical
  body whether or not the email exists (anti-enumeration), rate limited
  (5 / 15 min per site+email).
- Tokens: 256-bit crypto-random, stored only as SHA-256 hashes, single use,
  30-minute expiry; requesting a new one invalidates older ones.
- `POST /customers/password-reset/confirm` — consumes the token atomically,
  re-hashes the password with the existing better-auth hasher, and deletes
  ALL of the account's sessions.
- Delivery via `src/lib/email`: `EMAIL_PROVIDER=console` (default — logs to
  the server log) or `smtp` with `SMTP_HOST/PORT/USER/PASS/SECURE` and
  `EMAIL_FROM`. Guest checkout never depends on email.

## Static pages & banners

`EcommercePage` (unique slug per site, draft/published, SEO fields) — content
HTML is sanitized server-side on write (scripts, iframes, event handlers and
`javascript:`/`data:` URLs removed; links restricted to http(s)/relative with
`rel="noopener noreferrer"`). Public API returns published pages only.
`EcommerceBanner` — desktop + optional mobile image (uploaded through the
existing `/api/uploads` storage, `ecommerce.manage` permitted), alt text,
CTA text/URL validated (http(s) or site-relative; credential-bearing and
protocol-relative URLs rejected), placement, ordering, active flag and an
optional schedule window. Public API returns only active in-window banners.

## Store-scoped payments (COD / bKash / SSLCommerz)

The STORE owns `StorePaymentConfig` (one per store): COD toggle, bKash
credentials (app key/secret/username/password) and SSLCommerz credentials
(store id/password), all AES-256-GCM encrypted with
`ECOMMERCE_CREDENTIALS_ENCRYPTION_KEY`, plus a shared SANDBOX/PRODUCTION
environment. A site checks out with the payment config of its
**order-creation store**, resolved server-side
(`resolveEffectivePaymentConfig`); the CMS always displays the source store.

Preservation: sites that configured bKash at site level before store scoping
existed keep working unchanged — when the order store has no saved
`StorePaymentConfig`, the legacy site-level configuration
(`EcommercePaymentConfig`) is the documented fallback and the CMS shows
“Legacy site-level configuration (preserved fallback)”. Saving a store config
makes the store authoritative; legacy data is never deleted. SSLCommerz has no
site-level configuration by design (no duplicate site-level gateway config).

Flow guarantees (both gateways):

- Initiation is server-side (`POST /payments/bkash`,
  `POST /payments/sslcommerz`) with `Idempotency-Key`; the order is created
  through the normal order workflow first.
- Settlement only from provider-verified responses: bKash execute/query with
  matching payment id/invoice/BDT amount; SSLCommerz **validation API** result
  matching val_id ↔ tran_id ↔ amount ↔ currency. Browser redirect parameters
  are NEVER accepted as proof.
- Replay/duplicate safety: one `EcommercePayment` per order (unique),
  callback state + status tokens stored only as hashes, settlement inside a
  transaction, collections deduplicated by sourceKey — accounting flows
  through the existing `recordEcommerceOnlinePayment` path (no parallel
  ledger; SSLCommerz collections use payment method OTHER with provider
  metadata).
- Unverifiable completions land in `REVIEW`, never `PAID`.

Sandbox credentials: bKash tokenized-checkout sandbox
(`tokenized.sandbox.bka.sh` — app key/secret/username/password from the bKash
developer portal) and SSLCommerz sandbox (`sandbox.sslcommerz.com` — any
sandbox store id/password from the SSLCommerz developer panel). Save them in
CMS → store payments with Environment = Sandbox; the “Verify/Check
credentials” buttons perform non-charging probes.

## Rate limiting

`EcommerceRateLimitCounter` — DB-backed fixed-window counters (no Redis):
login 10/5min, register 10/h, password reset 5/15min, reset confirm 10/15min,
review submit 5/h, wishlist writes 60/5min, checkout 20/5min, guest tracking
30/5min — all keyed per site + hashed subject. The limiter fails open on
storage errors so it can never take checkout down.

## Environment variables

| Variable | Purpose |
| --- | --- |
| `ECOMMERCE_CREDENTIALS_ENCRYPTION_KEY` | **Required.** 32 bytes (hex/base64) — AES-256-GCM for every stored gateway/webhook/tracking secret. Losing it makes stored secrets unreadable. |
| `EMAIL_PROVIDER` | `console` (default) or `smtp`. |
| `EMAIL_FROM`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_SECURE` | SMTP delivery for password-reset emails. |

## Known limitations

- No live provider certification: bKash and SSLCommerz integrations are
  implemented against their documented sandbox/production APIs and are fully
  exercised in tests with stubbed transports, but were not certified against
  real merchant accounts in this environment.
- SMTP client is a minimal dependency-free implementation (AUTH LOGIN /
  implicit TLS). Providers requiring OAuth2 (e.g. Gmail API) need the
  provider abstraction in `src/lib/email` extended.
- Review abuse prevention is per-account dedupe + rate limiting + manual
  moderation; there is no automated profanity/spam scoring.
- The CMS reuses the existing `ecommerce.*` permission model; there is no
  per-site user assignment (any user with `ecommerce.view` sees every site),
  matching the existing admin surfaces.
