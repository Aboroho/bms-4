# Ecommerce site data model

The authoritative model is `prisma/schema.prisma`. Ecommerce extends the existing BMS order, customer, product and inventory models rather than copying them into a storefront-specific ledger.

## Relationship overview

```text
EcommerceSite
  ├─ EcommerceSiteConfig            storefront, catalogue and order-store policy
  ├─ EcommerceSiteStore             active store associations
  ├─ EcommerceSiteProduct           optional per-site product publication overrides
  ├─ EcommerceApiCredential         hashed live/test site credentials
  ├─ EcommerceCustomerAccount       site-specific association to a BMS customer
  │    └─ EcommerceCustomerSession  hashed login session tokens
  ├─ EcommerceOrder                 site attribution for a BMS Order
  │    └─ EcommercePayment          one bKash attempt per site/order
  ├─ EcommercePaymentConfig         encrypted bKash credentials and cached token state
  ├─ EcommerceTrackingConfig        provider pixel IDs, encrypted secrets and event policy
  ├─ EcommerceAnalyticsConfig       hashed publishable browser tracking key
  └─ EcommerceVisitorSession        hashed visitor/session identifiers and coarse times

EcommerceBkashTokenBudget is shared by (application-key hash, environment), not by site.
```

## Site and catalogue policy

- `EcommerceSite` is the tenant root and stores its slug, public storefront base URL and active status.
- `EcommerceSiteConfig` holds the configured order-creation store, BDT currency, low-stock and COD/guest-checkout switches, catalogue mode, Meta feed settings and optional tracking-webhook settings. It carries **no** delivery settings: delivery charges belong to the order store (see below). Provider secrets are excluded from public responses.
- `EcommerceSiteStore` associates active BMS stores with a site. `orderStoreId` must refer to an associated active store. The order API never accepts a caller-selected store.
- `EcommerceSiteProduct` supports `ALL_ACTIVE` or explicit `SELECTED` publication. Site product overrides do not replace BMS product or stock-item records.

## Store-owned delivery configuration

```text
Store
  ├─ defaultDeliveryCharge                 fallback rate for every unassigned district
  └─ StoreDeliveryChargeGroup              one named group: name, priority (unique per store), deliveryCharge
       └─ StoreDeliveryChargeDistrict      one row per district: district + districtKey (unique per store)
```

- A storefront inherits the rates of its `EcommerceSiteConfig.orderStoreId` store; it has no rate settings of its own and the API never lets a request name a store.
- Districts are stored relationally with a normalised `districtKey`, so a district belongs to exactly one group per store and a group's priority is unique per store. Both are database unique indexes.
- `Order.deliveryCharge` stays a historical snapshot: changing a store's rules never rewrites an existing order.
- The free-shipping threshold and the site-level shipping JSON no longer exist; the migration preserved their values in `ActivityLog` only.

## API identities and checkout records

- `EcommerceApiCredential` is site-bound. The presented secret is not stored as plaintext; `secretHash` is used for authentication and `keyPrefix` supports identification. `isTest`, scopes, expiry, revocation and last-use fields are server-side metadata.
- `EcommerceIdempotencyRecord` is keyed by `[siteId, key]`; request hashes prevent replaying a key with a different order payload.
- `EcommerceOrder` links a BMS `Order` to one site and optionally to a site customer account. Its `paymentMethod` defaults to `COD`; `paymentStatus` defaults to `UNPAID`. `isTest` keeps temporary playground orders out of operational analytics. The unique `[orderId, siteId]` key supports the payment composite foreign key.
- `EcommercePayment` stores one bKash attempt per `[siteId, orderId]`, its expected BDT amount, provider identifiers, status, expiry, and verification timestamps. The composite FK `[orderId, siteId]` prevents attaching a payment to another site's order.
  - `callbackStateHash` and `statusTokenHash` store hashes of random capabilities, not their plaintext values.
  - `callbackSignatureHash` stores a hash of the signature returned by bKash payment creation for callback comparison.
  - `redirectUrlEncrypted` stores the provider redirect encrypted at rest.
  - `returnOrigin` and `returnPath` pin the storefront return target captured at checkout so later site configuration changes cannot change callback routing.
- `EcommercePaymentConfig` is one row per site. It holds encrypted application key/secret/username/password, encrypted access/refresh tokens, expiry timestamps and a short token-refresh lease. Plaintext provider credentials are never returned by admin reads.
- `EcommerceBkashTokenBudget` uses primary key `[applicationKeyHash, environment]`; it records the fixed hourly window and call count. It contains no raw application key and is deliberately not site-scoped.

## Tracking and analytics records

- `EcommerceTrackingConfig` contains Meta, Google and TikTok settings, encrypted server delivery credentials, toggles, mapping and version. Public config reads return only enabled flags, public pixel/measurement IDs and event toggles.
- `EcommerceAnalyticsConfig` stores only the unique SHA-256 hash of a publishable browser tracking key. Rotating the key replaces the hash and immediately invalidates the previous token.
- `EcommerceVisitorSession` stores a site ID, SHA-256 hashes of random visitor/session IDs, first/last-seen timestamps and an expiry. It does not store the IP address, full URL or user agent.
- Existing `EcommerceTrackingEvent` and `EcommerceTrackingLog` rows support deduplicated platform events and webhook delivery retries. Provider credentials are not copied into the event payload.

## Status and index notes

`EcommercePaymentStatus` includes `UNPAID`, `INITIATING`, `PENDING`, `VERIFYING`, `PAID`, `FAILED`, `CANCELLED`, `EXPIRED` and `REVIEW`. The operational flow uses `INITIATING`, `PENDING`, `PAID`, failure/cancel states and `REVIEW`; do not treat a browser callback alone as proof of settlement. Site/status/expiry indexes support admin reporting and reconciliation, while unique hashes/IDs prevent capability and provider-ID reuse.

## Migration caveat

The single baseline migration (`20261001000000_first_production_baseline`) includes the payment enums, order payment columns/indexes, payment tables, analytics config and visitor sessions. It provisions new, empty databases; schema changes after first production are appended as forward-only migrations (see [data-preserving upgrades](operations/data-preserving-upgrades.md)).