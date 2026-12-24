# Ecommerce API — internal technical reference

**Audience:** developers maintaining the BMS Ecommerce API implementation.

This is *not* the API consumer reference and *not* the site-administrator guide. It documents how the API is actually built in this repository: the request lifecycle, where each concern lives, and what you have to touch to add or change an endpoint. Everything below describes the code as it exists at the current commit; file paths are real.

Related documents:

- `docs/ecommerce-api-reference.md` and the in-app **Integrations → API reference** page — consumer-facing documentation.
- The in-app **Integrations → Managing the Ecommerce API** page — staff/administrator documentation.
- `docs/ecommerce-architecture.md` — the wider Ecommerce module architecture.
- `docs/backend-architecture.md`, `docs/architecture/dependency-rules.md` — repository-wide layering rules.

---

## 1. Where the code lives

| Concern | Path |
| --- | --- |
| Route handler (Next.js catch-all) | `src/app/api/ecommerce/v1/[...path]/route.ts` |
| **Canonical route contract** | `src/features/ecommerce/domain/api-routes.ts` |
| OpenAPI document (generated from the contract) | `src/features/ecommerce/domain/openapi.ts` |
| Playground operation catalog (generated from the contract) | `src/features/ecommerce/domain/playground-catalog.ts` |
| Dispatcher, validation, response shaping | `src/lib/ecommerce/api.ts` |
| Zod request schemas | `src/features/ecommerce/schemas/ecommerce.schema.ts` |
| API-key / feed-token / tracking-key authentication | `src/features/ecommerce/infrastructure/credentials.ts` |
| Rate limiting | `src/features/ecommerce/infrastructure/rate-limit.ts` |
| Order, cart, review, wishlist, customer commands | `src/features/ecommerce/application/commands/*` |
| Public catalogue, content, delivery, tracking queries | `src/features/ecommerce/application/queries/*` |
| Order placement workflow | `src/features/ecommerce/application/workflows/place-order.ts` |
| bKash orchestration and callback verification | `src/features/ecommerce/application/payments.ts` |
| SSLCommerz orchestration, callback and IPN | `src/features/ecommerce/application/payments-sslcommerz.ts` |
| Store-scoped payment resolution | `src/features/ecommerce/application/store-payments.ts` |
| Outgoing order-status webhooks | `src/features/ecommerce/infrastructure/tracking.ts`, `webhook-security.ts` |
| Playground server proxy | `src/app/api/ecommerce/v1/admin/playground/route.ts` |
| Tracking retry cron | `src/app/api/ecommerce/v1/cron/tracking/route.ts` |
| Site dashboard routes | `src/app/(site)/ecommerce/[siteId]/**` |
| Site dashboard UI | `src/features/ecommerce/ui/**` |

---

## 2. The canonical route contract

`src/features/ecommerce/domain/api-routes.ts` is the **single source of truth** for the public API surface. `ECOMMERCE_API_OPERATIONS` declares every supported operation once, with:

- `method` + `path` + `match` (the concrete path segments the dispatcher resolves, including documented aliases such as `/config` for `/site`),
- `auth` — the security model (`apiKey`, `apiKeyCustomer`, `publicTracking`, `feedToken`, `provider`, `none`),
- `scopes` — the API-key scopes the dispatcher enforces,
- `siteResolution` — how the site is determined,
- `customerOwnsResource`, `stateChanging`, `idempotencyKey`, `rateLimit`, `originChecked`,
- `body` — the request fields, used to build **both** the OpenAPI request schema and the playground's editable template,
- `response` — description, example and success status,
- `errors` — the operation-specific error codes,
- `visibility` — `public`, `provider` or `internal`.

Three consumers derive from this one list, which is why they cannot drift apart:

1. `resolveEcommerceOperation(method, path)` — used by the dispatcher for routing and authentication selection.
2. `ECOMMERCE_OPENAPI` — the generated OpenAPI document (`domain/openapi.ts`).
3. `getEcommercePlaygroundRoutes()` — the playground catalog (`domain/playground-catalog.ts`).

**Never add a path directly to `openapi.ts` or hand-write a playground endpoint list.** Add the operation to `ECOMMERCE_API_OPERATIONS` and everything else follows.

### `visibility`

- `public` — documented in the consumer reference and selectable in the playground.
- `provider` — implemented and documented, but driven by a payment gateway. Shown in the reference and the playground with a confirmation warning; a storefront never calls it.
- `internal` — implemented but deliberately outside the public contract. Excluded from the OpenAPI `paths`, from the playground and from the consumer reference.

---

## 3. Request lifecycle

```
HTTP request
  └─ src/app/api/ecommerce/v1/[...path]/route.ts
       withApiCors(...)  → OPTIONS preflight handled in the same file
       └─ handleEcommerceApiRequest(request, pathSegments)   src/lib/ecommerce/api.ts
            1. resolveEcommerceOperation(method, segments)   ← contract-first routing
                 no match → 404 NOT_FOUND, no handler runs
            2. switch (operation.auth)                      ← authentication selection
                 'none'          → serve the OpenAPI document
                 'provider'      → payment callback handler (state + provider verification)
                 'feedToken'     → authenticateEcommerceFeedRequest
                 'publicTracking'→ browser key if the header is present, else API key
                 default         → authenticateEcommerceRequest
            3. dispatch(context, request, path, operation)
                 a. enforce every scope in operation.scopes
                 b. hand-written path matching → Zod parse → application command/query
                 c. apiSuccess(...) / apiEtagSuccess(...)
            4. domainErrorResponse(error)                   ← single error serializer
```

Steps 1 and 2 are the security-critical part. Routing is contract-first: if an operation is not declared in `ECOMMERCE_API_OPERATIONS`, it cannot be reached at all, whatever the handler body contains. That is what keeps a removed endpoint removed — `GET /reviews/eligibility/{productId}` and `POST /catalog/ratings` are not declared, so they answer 404 before any handler is considered.

### `OPTIONS` preflight

`route.ts` derives the allowed methods from the first path segment. It is deliberately permissive (`GET, POST` for unknown sections) and is not an authorization control — authorization happens in the dispatcher.

---

## 4. Authentication and authorization pipeline

`EcommerceApiContext` (`infrastructure/credentials.ts`) is the request-scoped identity:

```ts
{ siteId, isTest, scopes: Set<'read'|'write'|'customer'>, site: { …configuration, stores[] } }
```

Three authenticators produce it:

| Function | Credential | Site resolved from |
| --- | --- | --- |
| `authenticateEcommerceRequest` | `Bearer ec_live_…` / `ec_test_…` | `EcommerceApiCredential.secretHash` lookup |
| `authenticateEcommerceFeedRequest` | `?token=ec_feed_…` or `X-Ecommerce-Feed-Token` | `EcommerceSiteConfig.feedTokenHash` lookup |
| `authenticateEcommercePublicTrackingRequest` | `X-Ecommerce-Public-Tracking-Key: ec_track_…` | `EcommerceAnalyticsConfig.publicTokenHash` lookup |

All three require `site.isActive`, and the API-key path additionally rejects revoked and expired credentials. Secrets are only ever compared as SHA-256 hashes (`sha256()` from `@/lib/hash`); API keys are never stored in plaintext.

`requireEcommerceScope(context, scope)` throws `403 FORBIDDEN` naming the missing scope. It is called in two places:

- once per scope at the top of `dispatch`, from the operation's declared `scopes` — so a handler cannot forget a scope check and two similar endpoints cannot diverge;
- inside handlers where the requirement depends on the request, for example `requireCustomer(context)` when an optional `X-Ecommerce-Customer-Token` header is present.

### Customer sessions

`getEcommerceCustomerIdentity(context, request, required)` in `application/commands/customer-auth.ts`:

- reads `X-Ecommerce-Customer-Token`, requires length 20–200;
- looks the session up **scoped to `context.siteId`**, with `revokedAt: null`, `expiresAt > now`, `account.isActive`;
- returns `{ sessionId, accountId, siteId, customerId, name, email, phone, altPhone }`.

Every customer-owned query then filters on `ecommerceOrder: { siteId: context.siteId, customerAccountId: identity.accountId }` or the equivalent, so a caller-supplied id can never widen access. Sessions last 30 days (`CUSTOMER_SESSION_DAYS`), are stored as SHA-256 hashes, and are revoked on logout, on password change (all others) and on password reset (all).

**Rule: never accept a customer id, order id, store id or site id from the request as proof of anything.** Resolve it from `context.siteId` and `identity.accountId`.

### Carts and wishlists

Guest resources are owned by an opaque 256-bit bearer token whose SHA-256 hash alone is stored (`EcommerceCart.tokenHash`, `EcommerceWishlist.guestTokenHash`). `getOwnedEcommerceCart` requires the cart id, the site id, the token hash and an unexpired cart to match, and additionally requires the owning customer's session when the cart is bound to an account.

---

## 5. Site resolution and isolation

There is **no** code path that reads `siteId` from a request. `context.siteId` always comes from the credential.

- `requireSiteConfig(context)` (`application/queries/public-catalogue.ts`) throws a `ValidationError` when the site has no configuration, so a half-configured site fails loudly rather than leaking another site's data.
- Catalogue publication is per site: `EcommerceSiteProduct(siteId, productId).isPublished` gates every product read, cart line, wishlist add and review.
- Inventory is aggregated across the site's active associated stores (`inventoryStores(context)`); store identities and per-store balances are never serialised.
- Orders are created in `connectedOrderStore(context)` — `EcommerceSiteConfig.orderStoreId` — never in a caller-supplied store.

Cross-site leakage is covered by tests in `tests/integration/ecommerce-api-security.test.ts` and `tests/integration/ecommerce-product-reviews-sites.test.ts`.

---

## 6. Database access and transaction boundaries

- `prisma` from `@/lib/db`; `withTransaction` from `@/lib/db-utils` for multi-write invariants.
- **External HTTP never happens inside a transaction.** Payment provider calls are made outside, and the outcome is recorded afterwards in its own transaction.
- Order placement runs in one transaction (`place-order.ts`), including a `SELECT … FOR UPDATE` on the associated stores' `AVAILABLE` balance rows so two concurrent checkouts serialize instead of both passing the sufficiency check.
- Idempotency records are created inside the same transaction as the order and updated with the resulting `orderId`; the unique `(siteId, key)` constraint is the concurrency guard, and `isUniqueConstraintError` is handled by re-reading the existing record.

---

## 7. Cart and order creation flow

`application/workflows/place-order.ts`, `placeEcommerceOrder(context, input, idempotencyKey, customer, options)`:

1. Reject `BKASH`/`SSLCOMMERZ` unless the caller opted in via `options` (the dedicated gateway endpoints do), and reject online payment entirely when `context.isTest`.
2. Normalize the district (`canonicalDistrict`), compute `requestDigest({order, customerAccountId})` and build the site-scoped idempotency key.
3. Inside `withTransaction`: look up the existing idempotency record → replay on matching hash, `ConflictError` on mismatch; otherwise resolve config, re-check `isCodEnabledForSite`, re-check guest checkout, resolve the order store, lock and re-check aggregated availability, price the lines with the existing `priceOrder` from `@/features/orders/shared`, resolve the coupon, recalculate delivery from `storeDeliveryQuoteForSite`, and call the **existing** `createOrder` from `@/features/orders/server` with an `EcommerceOrderCreateContext` (`siteId`, `customerAccountId`, `requestHash`, `externalOrderId`, `isTest`, `paymentMethod`, `paymentStatus`).
4. After the transaction, enqueue the server-side Purchase event (best effort, skipped for test credentials and when `deferPurchaseTracking` is set).

Ecommerce deliberately reuses the existing order service: it does not implement a second order lifecycle, stock ledger or status machine. `scripts/check-ecommerce-policy-unchanged.mjs` pins the order/pricing/inventory policy files to reviewed hashes — do not touch them from Ecommerce work.

---

## 8. Payment initiation and callback verification

### bKash (`application/payments.ts`)

- `startEcommerceBkashCheckout`: refuses test credentials, validates `returnUrl` against `expectedStorefrontOrigin(context)` (must be HTTPS and exactly the configured origin), requires the effective config to have bKash enabled, places the order with `allowPendingBkash: true, deferPurchaseTracking: true`, creates an `EcommercePayment` in `INITIATING` with `callbackStateHash` and `statusTokenHash` (both SHA-256 of fresh 32-byte random values) and a 15-minute TTL, calls the provider **outside** any transaction, and only then moves the row to `PENDING` with `providerPaymentId` and `callbackSignatureHash`. Any unverifiable provider response moves the payment to `REVIEW` rather than trusting it.
- `completeEcommerceBkashCallback(request)`: unauthenticated by design, but guarded by (a) the state parameter matched against `callbackStateHash` and the provider payment id matched against the stored `providerPaymentId`, (b) `constantTimeHashMatch(callbackSignatureHash, signature)`, and (c) executing/querying the payment **with bKash**. `saveVerifiedPayment` re-checks `responseMatchesPayment` (payment id, invoice number, amount, currency, intent) inside the settlement transaction and is replay-safe (`status === 'PAID'` returns early).
- `getEcommerceBkashPaymentStatus` requires the one-time `paymentToken` matched against `statusTokenHash` **and** the payment's `siteId`.

### SSLCommerz (`application/payments-sslcommerz.ts`)

Same shape, with `tran_id` as the stored invoice and `validateSslcommerzPayment` as the only accepted proof. `handleSslcommerzNotification` serves both the browser redirect and the server-to-server IPN. A redirect with no `val_id` can only mark `CANCELLED`/`FAILED` for a status the provider reported and never settles a payment.

`resolveEffectivePaymentConfig` (`store-payments.ts`) is the single place that decides which payment methods exist: the **store's** `StorePaymentConfig` wins; a legacy `EcommercePaymentConfig` is preserved as `SITE_FALLBACK` for bKash only; SSLCommerz is store-scoped only. This is why the Payments page always shows an effective source.

**Never settle a payment from browser-supplied parameters.** Every settlement path must re-verify with the provider and match the stored invoice, amount and currency.

---

## 9. Webhooks and outbound tracking

`infrastructure/tracking.ts` implements a transactional outbox: `enqueueEcommerceTrackingEvent(tx, orderId, eventType)` writes an `EcommerceTrackingLog` inside the caller's transaction, and `processEcommerceTrackingRetries` drains it from the cron endpoint using an atomic compare-and-set lease (`claimRetryCandidate`), bounded at 8 attempts with exponential-ish backoff.

`infrastructure/webhook-security.ts` is the SSRF guard: `assertHttpsPublicWebhookUrl` rejects non-HTTPS, credentials in the URL, non-443 ports, reserved hostnames and non-public IP literals; `resolveSafeEcommerceWebhookTarget` re-checks DNS at delivery time; `postEcommerceWebhook` pins the socket lookup to the already-validated address so DNS rebinding cannot redirect the request.

The cron route (`src/app/api/ecommerce/v1/cron/tracking/route.ts`) requires `Authorization: Bearer $ECOMMERCE_CRON_SECRET` with a constant-time comparison and a minimum 32-byte secret.

There are **no inbound storefront webhooks**. Payment providers call BMS directly.

---

## 10. Idempotency and concurrency

- `EcommerceIdempotencyRecord` has a unique `(siteId, key)` and stores `requestHash`. Replay returns the original order; a different hash is a 409.
- Cart, wishlist-add and review-submission writes are naturally idempotent (deleteMany, unique constraints caught with `isUniqueConstraintError`).
- Payment settlement is guarded by `status === 'PAID'` early returns inside the settlement transaction.
- Rate limiting is a fixed-window counter in `EcommerceRateLimitCounter` with a unique `(key, windowStart)`; it fails **open** on storage errors so a limiter outage cannot take checkout down, and logs no request contents.

---

## 11. Error handling and response serialization

`src/lib/api/http.ts`:

- `apiSuccess(data, status)` → `{ ok: true, data }`.
- `apiFailure(code, message, status, extras)` → `{ ok: false, error: { code, message, fieldErrors?, details? } }`.
- `ApiRequestError(status, code, message, fieldErrors?)` is the API-facing error thrown by handlers and authenticators.
- `statusForApiCode(code)` maps existing `DomainError` codes to HTTP statuses.

`domainErrorResponse` in `src/lib/ecommerce/api.ts` is the single serializer. It maps `ApiRequestError`, `DomainError`, `ZodError` (to `422 VALIDATION` with `fieldErrors`), unique-constraint errors (to `409 CONFLICT`) and everything else to a generic `500 INTERNAL`. Unexpected errors are logged with **only the error's `name`** — never the message, stack or provider payload, because those can contain credentials or personal data.

`apiEtagSuccess` adds `ETag` + `cache-control: private, no-cache, must-revalidate` + `vary: Authorization` and answers `304` on a matching `If-None-Match`. It is deliberately **not** used for free-text product search (`q`), because a shopper may type personal data into the query.

---

## 12. Origin validation and CORS

- `assertEcommerceStorefrontOrigin(request, context)` (`application/queries/analytics.ts`) requires an `Origin` header exactly equal to the origin of `site.publicBaseUrl`. Used by the heartbeat and by tracking events when the browser key is in play.
- `sanitizePublicTrackingEvent` additionally rejects `Purchase` events and any `customer`/`order` payload sent with the browser key, forces `page_url` onto the configured storefront origin, drops query strings and fragments, and drops `search_string`.
- `withApiCors` / `apiCorsPreflight` (`src/lib/api/cors.ts`) handle CORS for the storefront.

---

## 13. Playground proxy and test-credential lifecycle

`src/app/api/ecommerce/v1/admin/playground/route.ts`:

1. `requireApiUser(request)` + `requireApiPermission(user, 'ecommerce.playground')`.
2. Validate the body with a strict Zod schema.
3. `validApiPath(method, path)` — the path must not start with `/`, must not contain `..`, `\` or `#`, must resolve against `getEcommercePlaygroundRoutes()` (i.e. against the canonical contract), and every query parameter must be one the operation declares. Secret-looking query keys are rejected except `signature` on the bKash callback.
4. `GET`/`DELETE` may not carry a body; any non-GET (and anything marked `requiresConfirmation`) needs `confirmedWrite: true`.
5. If no API key was pasted, `createShortLivedPlaygroundCredential(user, siteId)` mints an `ec_test_…` key with `scopes: ['read','write','customer']`, `isTest: true` and a 5-minute expiry.
6. The upstream `Request` is built **server-side** — the browser never supplies a URL — with an allowlisted extra-header set (`If-Match`, `If-None-Match`, `Accept-Language`, `X-Requested-With`) and credential headers set from dedicated fields.
7. `handleEcommerceApiRequest(upstream, segments)` is called directly in-process.
8. The response body is passed through `sanitize()`, which redacts token/secret/password/authorization/api-key-shaped keys. A `customerToken` from a login/register response is returned to the page separately so the console can hold it in memory.
9. `finally` → `deleteShortLivedPlaygroundCredential(...)`, which is scoped to `{ id, siteId, isTest: true, createdById: user.id }`. Cleanup therefore runs on every exit path and can only ever delete the caller's own temporary credential.

**There is no sandbox database.** A test credential is a short-lived, limited key against the same live data; `isTest` orders are flagged but created in the real order store under the real reservation policy. The UI must say so — see `MANAGER_DOCS.playground.whatItIsNot`.

---

## 14. Adding a new endpoint

1. **Declare it** in `ECOMMERCE_API_OPERATIONS` (`domain/api-routes.ts`): method, path, `match.segments`, group, summary, description, `auth`, `siteResolution`, `scopes`, `customerOwnsResource`, `stateChanging`, `visibility`, `body` fields, `query`, `response` example and `errors`. Add `idempotencyKey`, `rateLimit`, `originChecked`, `requiresConfirmation` or `unavailableWithTestCredential` as applicable.
2. **Add the request schema** in `schemas/ecommerce.schema.ts` and re-export it from the `shared` barrel.
3. **Implement the handler** in the correct application module and export it from the `server` barrel.
4. **Wire it in the dispatcher** (`src/lib/ecommerce/api.ts`): add the path branch inside `dispatch`. Scope enforcement and authentication already happen from the declaration — do not duplicate them, but keep any request-dependent check (for example an optional customer token).
5. **Add the section to the OPTIONS preflight** in `[...path]/route.ts` if it introduces a new first path segment.
6. **Add tests** — see §16.
7. The OpenAPI document, the consumer reference and the playground all update automatically from step 1. If the endpoint must *not* be public, set `visibility: 'internal'`.

---

## 15. Updating the OpenAPI contract

You normally do not edit `domain/openapi.ts` at all — it is generated. To change what it says, change the declaration in `api-routes.ts`:

- description → `operation.description`
- scopes → `operation.scopes` (rendered into `x-required-scopes` and the description)
- request schema → `operation.body.fields` (this is the only place request field shapes are defined)
- response schema → `operation.response.example` and `operation.response.description`
- errors → `operation.errors` (merged over `ECOMMERCE_COMMON_ERRORS`)
- auth metadata → `operation.auth` (drives `security`, `x-auth-kind` and the description)

Shared response shapes live in `components.schemas` in `openapi.ts` (`SuccessEnvelope`, `ErrorEnvelope`, `Pagination`, `Money`, `CartItem`, `Address`, `Customer`, `CatalogueProduct`, `PaymentCallbackResult`). Add a schema there when several operations return the same structure, and reference it from an operation's response content if you specialize a path.

Bump `ECOMMERCE_OPENAPI_VERSION` in `api-routes.ts` when the contract changes in a way consumers should notice.

`tests/unit/ecommerce-openapi-contract.test.ts` asserts that every declared operation appears in the document, that every operation carries a security model and declared scopes, and that removed operations are absent.

---

## 16. Adding integration and security tests

| Suite | What it covers |
| --- | --- |
| `tests/unit/ecommerce-openapi-contract.test.ts` | Contract ↔ OpenAPI ↔ playground parity in both directions; removed operations absent; every operation has auth + scope metadata. |
| `tests/unit/ecommerce-playground-catalog.test.ts` | Playground catalog derives from the contract; templates parse; path matching. |
| `tests/unit/ecommerce-api-security.test.ts` | Dispatcher behaviour without a database: unknown/removed routes, missing credentials, wrong credential shapes. |
| `tests/integration/ecommerce-api-security.test.ts` | Real routes against PostgreSQL: unauthorized access, missing scopes, wrong-site credentials, customer ownership, invalid provider callbacks, idempotency. |
| `tests/integration/ecommerce-product-reviews-sites.test.ts` | Site isolation for catalogue, reviews and wishlists. |
| `tests/integration/ecommerce-delivery.test.ts` | Store-owned delivery resolution. |
| `tests/integration/ecommerce-platform-expansion.test.ts` | Reviews, wishlist, password reset, pages, banners. |

Integration tests run only through the guarded command:

```bash
npm run test:integration
# or a single file:
ALLOW_DEV_DB_TESTS=1 DATABASE_URL='postgresql://…/bms_integration_test?schema=public' \
  npx vitest run --config vitest.integration.config.ts tests/integration/ecommerce-api-security.test.ts
```

When adding a security test, follow the existing helper style in `tests/helpers/factories.ts`: create two sites, a credential for each, a customer per site, then assert the negative case (wrong site, wrong customer, missing scope, forged callback) rather than only the happy path.

---

## 17. Invariants you must not break

1. `context.siteId` comes from the credential. Never read a site id from a request.
2. A customer-owned query filters on `identity.accountId`, never on a supplied id.
3. Payment settlement always re-verifies with the provider against the stored invoice, amount and currency.
4. `available` is the sum of the `AVAILABLE` bucket across associated active stores; never expose per-store balances, booked stock, costs or suppliers.
5. Delivery charges and payment configuration belong to the order-creation store. Do not add a duplicate site-level setting.
6. Ecommerce reuses the existing order, customer, inventory and activity services. Do not fork them, and do not touch the files pinned by `scripts/check-ecommerce-policy-unchanged.mjs`.
7. Secrets are hashed or encrypted at rest, shown once, and never logged. `domainErrorResponse` must not log exception messages or stacks.
8. Public tracking keys stay restricted to non-Purchase browser events on the configured origin.
9. Removed operations stay removed: do not re-add an undocumented endpoint as a "replacement".
