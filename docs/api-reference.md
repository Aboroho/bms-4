# API reference

## Overview

The complete route and payload tables are maintained in the root [`API.md`](../API.md). This page is a compact orientation to the APIs wired in this repository; use the root document and feature Zod schemas as the operation-level contract.

| Surface | Prefix | Authentication |
|---|---|---|
| Better Auth | `/api/auth/*` | Login/session handlers; sign-in uses email/password and returns a bearer-capable session token. |
| Internal BMS API | `/api/v1/queries/*`, `/api/v1/actions/*` | Better Auth cookie session or `Authorization: Bearer <session token>`, plus existing user permissions/store scope. |
| Ecommerce storefront API | `/api/ecommerce/v1/*` | Site-bound Bearer API key; site is derived from the verified credential, not request body. |
| Courier callbacks/status | `/api/courier/webhook/{provider}`, `/api/courier/status` | Webhook verifies provider signature on raw body; public status returns limited tracking fields. |
| Reports/uploads | `/api/reports/*`, `/api/uploads*` | User session and route/action permission; uploads/downloads use route-specific checks. |

## Internal v1 transport

- Queries: `GET /api/v1/queries/{operation}?…`
- Actions: `POST /api/v1/actions/{action}` with `Content-Type: application/json`.
- Success: `{ "ok": true, "data": ... }`; errors: `{ "ok": false, "error": { "code", "message", "fieldErrors?", "details?" } }`.
- Query/action responses are no-store. Action bodies are capped at 2 MiB. Empty action bodies become `{}`; wrong content type is `415`; malformed JSON is `400`.
- IDs are opaque strings; decimals are serialized as strings; datetimes are ISO-8601. Do not use floating point for money.
- Typical HTTP mapping: `401` unauthenticated; `403` permission/store scope; `404` unknown operation/resource; `409` state/version/stock/history conflict; `422` validation/business-rule failure; `502/503` upstream provider issue; `500` unexpected internal error.
- The complete error mapping is in `src/lib/api/http.ts`; code `HAS_INVENTORY_HISTORY` maps to `409`.

## Representative query catalogue

All internal queries are under `GET /api/v1/queries/` and normally require the listed permission (administrators bypass). Store selection is restricted to allowed active stores; where not explicitly noted, the current store context is used.

| Operation | Permission | Use |
|---|---|---|
| `me`, `stores` | Authenticated | Current user/role/grants and accessible store context. |
| `overview` | `orders.view` | Dashboard counts, recent orders, and operational warnings. |
| `activity` | `activity.view` | Paginated audit/activity log; sensitive cost fields are redacted as needed. |
| `products`, `catalogue/options` | `products.view` or documented “any of” option grants | Catalogue list/detail, variants, stock summaries, and picker vocabulary. Costs require `costs.view`. |
| `inventory`, `inventory/adjustments`, `inventory/movements` | `inventory.view` | Store balances, adjustment docs, and movement history. Inventory movement report also has movement-specific access requirements. |
| `transfers`, `transfers/options`, `transfers/availability` | `transfers.view` / `transfers.create` | Transfer list/detail and stock picker. Detail requires access to a transfer endpoint store. |
| `purchases`, `purchases/options` | `purchases.view` / `purchases.create` | Purchase list/detail, store/supplier/product choices. Cost fields require `costs.view`. |
| `customers`, `suppliers` | `customers.view`, `suppliers.view` | Business-wide directories; customer order history additionally checks `orders.view` and store scope. |
| `orders`, `orders/returns-context`, `orders/exchange-draft` | `orders.view`; the exchange draft additionally needs `exchanges.view` + `exchanges.create` | Order list/detail, return/refund/exchange context, validated replacement draft. Exchange history is stripped from the context without `exchanges.view`. Costs require financial permission. |
| `returns` | `returns.manage` | Business-wide return worklist. |
| `payments`, `payments/summary`, `payments/providers` | `payments.view` | Courier payment reconciliation (dashboard route `/courier-payment`), unmatched references, provider list and settlement summary. Per-consignment figures come only from that provider payment's own collection and charge records: collected = the consignment's `cod_amount`, plus the delivery charge, the derived COD charge and net received. Missing values stay missing; no matched-order projection or association balance is substituted. |
| `reports/catalogue`, `reports/run` | `reports.view`; `reports.profit` for P&L | Run the catalogue report engine with date/store/feature filters. Specific reports require cost/movement access. |

## Representative action catalogue

Actions listed here are under `POST /api/v1/actions/`; requests reuse the application schemas and service rules. Ready Parcel is currently a guarded dashboard Server Action workflow, not a separate v1 API action; its permissions and store scope remain service-enforced.

| Operation family | Representative action | Gate |
|---|---|---|
| Catalogue | product create/update/archive/cost; category/brand/attribute maintenance | `products.*`; cost-specific access/override; `catalog_settings.manage` |
| Inventory | adjustment create/post/reverse; rack-in/out/transfer; Ready Parcel batch start/update/reset/confirm/discard (dashboard actions) | `inventory.adjust`, approve/reverse/rack grants, and `inventory.ready_parcel.*`; confirmation also needs `inventory.racks.out`; workflow-bucket override is administrator-only |
| Transfers | create/reverse | `transfers.create` / `transfers.reverse` + both store scopes |
| Purchasing | create/edit/receive/extra-receive/complete/cancel | Corresponding `purchases.*` grant + purchase store |
| Orders | create/update/change status/cancel/delete/dispatched/collection | `orders.create/edit/confirm/hold/cancel/delete/mark_dispatched` as target/action requires; `PACKAGED` is set only by Ready Parcel confirmation, and dispatch from it posts no duplicate movement; edit-after-dispatch and stock override are administrator-only |
| Courier | book/cancel/sync/bulk book | `orders.courier` and provider capability/config; booking status stays separate from physical dispatch |
| Returns/exchanges | start return, receive/disposition, create/cancel exchange, receive exchange goods | One granular permission per operation, enforced in the store that owns the record: `returns.lines.*`, `orders.lines.mark_delivered`, `exchanges.create`, `exchanges.cancel`, `exchanges.receive`, plus `orders.create` / `orders.cancel` where the workflow creates or cancels an order. |
| Refund/payment | record/edit refund; import/sync/verify payment; automatic consignment-ID matching; add a provisional delivery charge; remove a match | `refunds.*`, `payments.create/sync/match`; over-collection override administrator-only |
| Payment batches | list/create/re-sync/rename/remove order/delete | `payments.batches.view` / `.create` / `.manage`; store scope and eligibility enforced server-side; closed accounting batches lock mutations |
| Expenses | list/create/edit/delete | `expenses.*`; store scope; accounted expenses are immutable |
| Accounting batches | create/finalize/reopen/delete | `accounting_batches.create/finalize/revert/delete`; `confirmed: true` plus a reason for reopen; only open batches can be deleted |
| Reports | queue/process export | `reports.export` plus `reports.view` and report-specific profit/cost grants at execution/download |
| Admin/settings | user/role/employee, settings, suppliers, notifications | `users.manage`, `roles.manage`, `employees.manage`, `settings.manage`, `suppliers.manage`; notifications are visibility-scoped |

## Ecommerce surface

Ecommerce is a separate site API; root [`API.md`](../API.md) is the authoritative detailed internal API guide, while the dashboard serves OpenAPI 3.1 at `/api/ecommerce/v1/openapi.json`.

Typical route families include:

- `GET /api/ecommerce/v1/health`, `/site`, `/config`, `/catalog/*`, `/inventory/*`, `/shipping/*`, `/locations/*` — public/site-key-authenticated read operations depending on route.
- Cart operations under `/carts/*` and `/cart`; checkout under `/checkout`; customer account/profile/order routes under `/customers/*`.
- Tracking event submission and cron delivery under `/tracking/*` and `/cron/tracking` (cron protected by `ECOMMERCE_CRON_SECRET`).
- Meta feed under `/feeds/*` using a dedicated hashed feed token.

Prices, shipping and coupons are recalculated server-side. Site availability aggregates only `AVAILABLE` across the configured site stores; order creation uses only the configured order store. Low-stock orders, site idempotency, customer-account scope, and test-order warning semantics remain enforced by the Ecommerce service.

## Legacy and file routes

- `GET /api/courier/status?trackingCode=…`: returns limited tracking status or 400/404.
- `POST /api/courier/webhook/{provider}`: signed exact-raw-body webhook, 256 KiB cap, duplicate-safe response.
- `GET /api/reports/export`: stream or queue CSV/XLSX/PDF; `GET /api/reports/download?token=…`: user-owned export with permission checks.
- `POST /api/uploads`: multipart image upload (authenticated product edit/create); `GET /api/uploads/{path}`: authenticated private image serving.
- Better Auth routes remain under `/api/auth/*`; these legacy handlers do not necessarily use the v1 envelope.

For CORS, set exact `API_CORS_ORIGINS` and, for auth sign-in, `BETTER_AUTH_TRUSTED_ORIGINS`. Do not use broad wildcards or expose user/session/site secrets in browser source. See root `API.md` for example requests, paging limits, error details, and every wired operation.
