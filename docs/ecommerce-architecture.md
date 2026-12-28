# Ecommerce architecture

**Scope:** the Ecommerce site-scoped storefront, operations dashboard, payment, delivery, and tracking extensions in this repository. This describes the checked-out implementation, not a guarantee that every external integration has been deployed or verified.

## System shape

```text
Storefront browser / integration
  └─ HTTPS /api/ecommerce/v1/*
       ├─ credential binding (site API key, customer/cart capability, feed key,
       │  or the publishable tracking key on its limited routes)
       ├─ API schemas, scope checks, origin checks and response shaping
       └─ Ecommerce services
            ├─ existing BMS order, customer, inventory, courier and activity services
            ├─ Prisma / PostgreSQL: site metadata, idempotency, payment, tracking
            └─ provider-specific integration modules (bKash payment adapter; Meta, Google and TikTok tracking delivery)

BMS admin dashboard
  └─ server actions → permission checks → Ecommerce services → audit activity

Scheduled tracking endpoint
  └─ bounded webhook/event retry batches + expired visitor-session pruning
```

The implementation is a modular monolith. It does not create a second stock ledger or independent order lifecycle: storefront orders use the existing BMS order creation and inventory reservation path, and verified online payment is recorded against the existing order.

## Main boundaries

- **Tenant boundary:** normal API credentials identify a site from the stored credential, never from a caller-supplied `siteId`. Site bindings control catalogue publication, active stores, order-store selection, customers, orders and analytics. Delivery charges are **not** a site setting: they belong to the order store, and the storefront only inherits them.
- **Inventory boundary:** the storefront receives aggregate `AVAILABLE` stock for associated active stores. It does not receive store-by-store quantities or choose an order-creation store. Order placement revalidates and uses the configured site order store through BMS order services.
- **Credential boundary:** API keys, feed tokens, customer/cart tokens, callback state and status capabilities are distinct. Secret API credentials are hashed; bKash and tracking provider credentials use the Ecommerce AES-256-GCM encryption helper. Public pixel IDs and the publishable tracking key are not provider secrets.
- **Transaction boundary:** database writes that change order, payment settlement, configuration, attribution or audited state use Prisma transactions where appropriate. External HTTP calls occur outside database transactions. bKash initialization is recorded before the provider request and moves to a reviewable state if the response cannot be safely reconciled.
- **Browser boundary:** browser tracking is consent-gated and uses a site-bound publishable key. Public event validation rejects Purchase claims and customer/order identifiers. Provider secret credentials remain server-side.

## Runtime modules

- `src/lib/ecommerce/api.ts` — API authentication selection, route dispatch, validation and public response/error handling.
- `src/features/ecommerce/service.ts` — site, catalogue, cart, checkout, customer and attribution operations.
- `src/features/ecommerce/payments.ts`, `payment-provider.ts` and `bkash.ts` — payment orchestration, online-provider adapter registry (currently bKash only), token lease and shared authorization-call budget.
- `src/features/ecommerce/analytics.ts`, `event-tracking.ts` and `tracking-client.ts` — privacy-minimized sessions, provider event queues, browser consent and pixels.
- `src/features/ecommerce/actions.ts` and `components/admin.tsx` — dashboard server actions and admin UI.
- `src/features/orders/service.ts` — existing BMS order/payment accounting path reused by Ecommerce.
- `src/features/ecommerce/openapi.ts` and `playground-catalog.ts` — OpenAPI 3.1 contract and a method/path/example catalog derived from its operations; the dashboard reference and playground selector consume this contract.

## External calls and retries

bKash Tokenized Checkout uses fixed sandbox or production hosts selected by a server-side enum. Both token and payment requests reject HTTP redirects, have bounded timeouts, and disable caching. Authorization calls reserve a database-backed hourly budget keyed by an application-key hash and environment; multiple site configurations using one merchant application share that budget.

Meta, Google and TikTok event delivery uses the existing Ecommerce tracking configuration and event outbox. Provider deliveries are retried by the authenticated tracking cron. Public visitor-session pruning is also run there in a bounded batch.

## Configuration and operating notes

- `ECOMMERCE_CREDENTIALS_ENCRYPTION_KEY` must encode exactly 32 bytes (64 hex characters or base64). Rotation requires a deliberate decrypt/re-encrypt plan for existing secrets.
- `API_CORS_ORIGINS` is an explicit comma-separated HTTP(S) origin allowlist. CORS is not authentication; site origin checks and credentials still apply.
- `ECOMMERCE_CRON_SECRET` must be at least 32 bytes for the tracking retry/pruning endpoint.
- Payment and visitor-session tables are part of the single baseline migration (`prisma/migrations/20261001000000_first_production_baseline/migration.sql`), which provisions new databases. Databases created after first production evolve by appending forward-only migrations instead (see [data-preserving upgrades](operations/data-preserving-upgrades.md)).

## Known scope limits

Only COD and bKash are operational payment methods. Store delivery rules calculate a fee; they do not themselves book a courier. The storefront's rates follow its order store, and no request can select a store or submit a charge. Provider interactions are covered by unit and integration tests with test doubles; no live/sandbox payment run has been recorded.