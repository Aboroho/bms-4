# Backend architecture

## Shape

This application is a TypeScript modular monolith built on Next.js 15 App Router and React 19. There is one web/API deployment and one PostgreSQL database, with feature boundaries organized under `src/features/`. PostgreSQL is the authority for business state; Redis is optional and limited to declared cache use cases.

```text
Browser / external client
   ├─ App Router page request ──> Server Component ──> feature query/service ──> Prisma / PostgreSQL
   ├─ Server Action request ────> guardedAction + Zod ─> feature service ─────> transaction + ledger
   └─ Route Handler request ────> auth/API guard ──────> existing service or integration adapter
                                                                  └─ optional cache/outbox/Redis
```

## Entry points

- `src/app/(dashboard)/...` contains authenticated server-rendered pages and loading/error states. `src/app/(auth)` contains login pages.
- `src/app/api/v1/[...path]/route.ts` dispatches the versioned internal API through the existing feature services/actions. The dispatch layer itself lives in `src/lib/api/v1/`: `queries.ts` is a thin feature-organized switch (`runApiQuery`) delegating to `api-queries-{orders,catalogue,inventory,purchases,parties,payments,reports,dashboard}.ts`, with cross-feature helpers in `api-query-shared.ts` and route wiring in `router.ts`. Routes, envelopes, permission checks and errors are unchanged by the split. Better Auth, courier webhook/status, uploads, and report routes remain dedicated handlers.
- `src/app/api/ecommerce/v1/[...path]/route.ts` is a separate site-key-authenticated API surface. It derives site identity from the credential; it is not the internal user-session API.
- Feature Server Actions are grouped in `src/features/<domain>/actions.ts`. `guardedAction` authenticates, checks declared permissions, validates Zod input, calls the handler, and normalizes domain errors as `ActionResult`.
- `src/features/<domain>/service.ts` and supporting modules hold business rules, database reads/writes, transaction boundaries, and workflow orchestration. Pure policy modules (status, pricing, money/formatters) are separated where useful.

## Persistence and transaction boundary

`src/lib/db.ts` lazily constructs a singleton Prisma client using `PrismaPg`, requiring a PostgreSQL URL. `DATABASE_POOL_SIZE` defaults to 10; driver connections use a 10-second connect timeout and 30-second idle timeout. `server-only` marks the database and sensitive services so they do not belong in client bundles.

`src/lib/db-utils.ts` wraps interactive transactions with a 30-second timeout and bounded retry (three attempts) for recognized deadlock/serialization/lock errors. The retried callback must not perform external HTTP side effects; courier requests are kept outside the business transaction. Inventory writes take the separate single-writer path `applyMovements` in `src/features/inventory/service.ts`: validate movement shape, lock balance rows in deterministic order, simulate the whole batch, reject negative real source buckets, update the projections, and append ledger rows in the caller's transaction.

Idempotency keys are reserved inside the business transaction, so rollback releases a failed reservation. Workflow records use version checks for stale concurrent edits. Multi-row business operations (exchange creation, purchase receipt, transfer, order transitions) are intended to commit atomically with stock movement and audit data.

Ready Parcel is implemented in `src/features/inventory/ready-parcel.ts` with guarded Server Actions and a persistent store-scoped batch model. The service locks/version-checks the active batch, current entry, orders, rack balances, and pending rack work; persists immutable membership, suggestions, frozen allocations, actor events, and completion snapshot; and confirms rack-out plus inventory movements inside one transaction. The later `PACKAGED → DISPATCHED` courier handoff is a separate order operation and suppresses a second stock movement only when the batch reference proves the package-time movement already committed.

## Authorization and validation

- Better Auth validates cookie or bearer session. `src/lib/auth/session.ts` hydrates the active application user, permission set, role, and store assignments.
- `requirePermission`, `requireStoreAccess`, and `requireActiveStore` implement independent permission and location checks. Administrators bypass permission and store checks according to the app's `SessionUser` semantics.
- `guardedAction` maps request errors into a typed success/error result. Route handlers use `src/lib/api/http.ts` for `{ok,data}` / `{ok:false,error}` responses and stable HTTP mapping.
- Zod schemas in each feature define input contracts; services still enforce invariants and re-check current document status, quantity limits, store scope, and versions.
- `src/lib/activity.ts` records actor/action/entity/reason/before/after data. Sensitive read models redact costs unless the caller has the appropriate grant.

## Integrations and background work

`src/integrations/courier/` defines a provider contract and a registry for Steadfast, a development-only demo provider, and a manual/no-API provider. The feature layer resolves capabilities, encrypts credentials, normalizes status, stores webhook events, and coordinates booking/cancel/poll operations. External HTTP calls are separated from stock transactions.

Ecommerce owns a site-bound API credential model and site policy. Its event/webhook deliveries and export jobs use persistent DB rows, leases/retries, and cron/action triggers rather than requiring an in-process durable queue. The optional Redis order-detail cache uses a PostgreSQL-triggered `OrderCacheOutbox`; outbox rows survive order deletion, and generation checks fence stale writes. Cache failures fail open to PostgreSQL and do not turn a committed business transaction into an application failure.

## Operational support modules

- `src/lib/money.ts`, `dates.ts`, `validation/phone.ts`, `permissions/`, and `errors.ts` centralize shared rules.
- `src/lib/storage/` stores image uploads locally by default (configurable via `UPLOAD_DIR`) and serves them through authenticated `/api/uploads` routes.
- `src/lib/db-query-profiler.ts` provides opt-in DB query profiling.
- `src/features/reports/` implements a catalogue-driven report engine and synchronous/background exports.
- Root scripts provide schema/client generation, migration/reset/seed, test DB setup, policy checks, and E2E orchestration.

## Feature folder responsibilities

Twenty-one features live under `src/features/`. Each follows the same layout: `domain/` (pure rules), `application/` (commands, queries, workflows with transaction boundaries), `server/` (server-only persistence/IO helpers), `ui/` (components, hooks, forms), and an optional `index.ts` barrel (server modules are never re-exported through shared barrels — see [architecture/dependency-rules.md](architecture/dependency-rules.md)).

| Feature | Responsibility |
|---|---|
| `orders` | Order lifecycle, create/edit forms, detail tabs, product picker, status rules |
| `catalogue` | Products, variants, categories/brands, images, product forms |
| `inventory` | Stock movements (single-writer `applyMovements`), racks, transfers, Ready Parcel |
| `purchases` | Purchase orders, receiving, receipt corrections, cost snapshots |
| `payments` | Courier payment import-by-ID and matching at `/courier-payment` (the consignment money it reports is written to `OrderCollection`/`OrderCharge` by `financials`; COD charge and net received are derived per consignment, and a missing delivery charge can be entered provisionally) |
| `courier` | Courier accounts and reconciliation UI (provider HTTP lives in `src/integrations/courier/`) |
| `returns` | Returns and exchanges workflows |
| `customers` / `suppliers` | Party records, profiles, search |
| `notifications` | Notification reads/mark-read, unread counts, application commands/queries |
| `auth` | Sign-in/out, session, active-store cookie selection (`store.actions.ts` selects only) |
| `admin` | Users/roles/employees, store records (`listStores`), permission administration |
| `financials` | The single money model: collectable/collections/charges/refunds, derived financials, settlement status, courier money sync, snapshot staleness, accounting-batch summaries, row locks |
| `payment-batches` | Snapshot batches of finished orders, re-sync, membership and accounting blockers |
| `accounting-batches` / `expenses` | Store-scoped period closing from payment batches and expenses; expense records and their accounting state |
| `reports` | Reporting surfaces reading the shared financial projections |
| `pos` | Counter-sale POS flow (in-store orders settle through the same collection records) |
| `ecommerce` | Public site: catalogue, checkout (idempotent place-order), tracking event delivery, webhooks |
| `settings` / `search` | Application settings; global search |

Cross-cutting shared code: `src/components/shared/`, `src/lib/api/v1/` (versioned API dispatch), `src/lib/` (auth, db, validation), `src/integrations/` (external providers), `src/hooks/`.

## Current constraints

The current baseline migration is only a fresh-database bootstrap, not a populated-database upgrade path — see [operations/data-preserving-upgrades.md](operations/data-preserving-upgrades.md) for the forward-only upgrade contract. Docker runtime checks could not be performed because Docker CLI is unavailable. The production build and a real-browser E2E run (40 tests, desktop+mobile) **were** verified on 2026-12-20; see [testing-report.md](testing-report.md).
