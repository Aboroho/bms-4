# Implementation Plan — Shoes & Bags BMS

A multi-store shoes & bags business management system built as a lean modular
monolith: Next.js App Router + TypeScript (strict) + Tailwind/shadcn UI +
Prisma 6 + PostgreSQL, with feature-first modules under `src/features`.

## Milestones

| # | Milestone | Status |
|---|-----------|--------|
| 0 | Foundation: scaffold, env, Prisma schema + migrations, DB tooling | ✅ |
| 1 | Access control: auth, RBAC permissions, store scoping, app shell, themes, activity log, seed | ✅ |
| 2 | Catalogue: Regular/Variant products, categories, brands, attributes, images, variant cost | ✅ |
| 3 | Inventory: stock items, Null plus nine store-scoped buckets, adjustments, store transfers | ✅ |
| 4 | Purchasing: optional vendor snapshot, partial/over receiving, receipt costs, completion | ✅ |
| 5 | Customers & orders: matching, picker, pricing, lifecycle, reservation | ✅ |
| 6 | Courier: provider interface, Steadfast adapter, webhooks, dispatch | ✅ |
| 7 | Returns, inspections, exchanges, refunds | ✅ |
| 8 | Courier payments, matching, settlement | ✅ |
| 9 | Dashboard, alerts, reports, exports, P&L | ✅ |
| 10 | Hardening: concurrency tests, responsive & theme pass, docs | ✅ |
| 11 | Performance foundation: optional Redis cache pilot, query profiling, and measurement-led database tuning | 🟡 |

## Key architecture decisions

- **Stock identity**: a `StockItem` row is the single sellable SKU identity.
  Regular products own exactly one (`StockItem.variantId = NULL`); variant
  products own one per `ProductVariant`. Orders, purchases, transfers and the
  inventory ledger reference `stockItemId` only.
- **Ten-value ledger**: `InventoryBalance` holds one row per
  (variant, bucket, store) for the nine store-scoped buckets (`IN_AIR`,
  `LOST_IN_AIR`, `AVAILABLE`, `BOOKED`, `INCOMING_TRANSIT`, `OUTGOING_TRANSIT`,
  `DAMAGED`, `COMPLETE`, `LOST`). `NULL` is the balancing side, has no balance
  row, and carries no store. `applyMovements` takes a source and destination
  bucket per movement, refuses any source that does not hold the quantity, and
  writes balances and immutable `InventoryMovement` rows in the caller's
  transaction. Every movement points at exactly one typed line matching its
  document type. Every document (order outcome, purchase receipt, transfer,
  adjustment, exchange, reversal) is explained by its movements. `AVAILABLE` is
  the sole sellable bucket; physical on-hand is derived as `AVAILABLE + BOOKED`.
- **Movement history is irreversible**: posted movements are never edited or
  deleted. Open purchases may be edited or cancelled under their quantity rules;
  posted transfers and adjustments are corrected only by compensating movements
  that retain the original rows. There is no draft transfer or transfer shortfall
  recording.
- **Money**: PostgreSQL `NUMERIC(14,2)` + `Prisma.Decimal`; all arithmetic in
  `src/lib/money.ts` (half-up rounding, proportional allocation with remainder
  assigned to the retained line).
- **Dates**: stored UTC, rendered and filtered in `Asia/Dhaka`
  (`src/lib/dates.ts`).
- **Concurrency**: stock-changing work runs in short interactive transactions
  that insert and lock `InventoryBalance` rows in a stable sorted order (inside
  `applyMovements`), re-validate availability inside the transaction and write
  ledger + balance together. Editable aggregates carry a `version` for
  optimistic concurrency. Mutations accept idempotency keys.
- **Courier**: `src/integrations/courier` exposes a `CourierProvider` interface;
  business services never contain Steadfast payloads. Resolution order is
  order-pinned provider → default active account → demo simulator (development
  builds only, no credentials needed) → refusal. Production never fakes a
  courier: with nothing configured, booking raises `NO_COURIER`. Courier webhooks
  update only the courier dimension; duplicate event IDs are idempotent, and stale
  or impossible transitions are preserved in the audit trail without overwriting
  the current courier status or line-level delivery outcomes.
- **ROMS outcome derivation**: after physical dispatch, internal order status is
  derived in the same transaction as quantity-level delivery, return, and exchange
  changes. Known mixtures map to `PARTIALLY_DELIVERED` / `PARTIALLY_EXCHANGED`; other
  heterogeneous outcomes become `MIXED`. Bulk status operations reject ambiguous
  line states, and delivery attention cannot be cleared until dispatched quantities
  and linked return/exchange receipts are reconciled.
- **Demo courier**: a scripted journey derived from the tracking code (stable,
  repeatable), events replaying through the same signed webhook path a real
  courier uses, so booking/tracking/sync logic is exercised end to end without
  credentials. Gated by `NODE_ENV === 'development'` at the provider registry,
  the account form, and the webhook processor.
- **Authorization**: explicit permission keys (`src/lib/permissions`) enforced in
  server actions, services, page loads and route handlers through
  `requirePermission` / `requireStoreAccess`. Costs require `costs.view`; profit
  additionally requires `reports.profit`.

## Database and deployment

- PostgreSQL is the only supported database. Runtime, seeds and Prisma CLI
  schema operations use `PrismaPg` with Prisma's JavaScript Schema Engine; all
  modes require a PostgreSQL `DATABASE_URL`.
- `prisma/migrations/20261213160000_postgresql_current_baseline` creates the
  complete application schema in a fresh, empty PostgreSQL database.
- `npm run db:migrate` creates the target database if missing (when the
  connection role has `CREATEDB`), applies checked-in migrations starting from
  the baseline, and verifies the database-only inventory policy constraint. The application never migrates
  the schema during startup. Development demo data and production administrator
  bootstrap use separate seed commands.
- Docker Compose includes a PostgreSQL-only file, a production app container,
  and a separate development app container. The database and uploaded files use
  persistent volumes; credentials remain environment supplied. Redis 7 is an
  opt-in `cache` profile on an internal, unexposed network with authentication,
  no persistence, and a memory/LRU limit. App startup does not depend on Redis.
- Redis is cache-aside and fail-open, controlled by `CACHE_ENABLED` (false by
  default) and `REDIS_URL`. The pilot caches site-scoped public config (60-second
  base TTL), product catalogue fields/counts and safe exact product-lookup
  pointers (30-second base TTL), and category and brand lists (five-minute base
  TTL with a 60-second stale-while-revalidate window). The order-detail read
  model is also cached for 30 days with generation-fenced, trigger/outbox
  invalidation. Entries are size-bounded; catalogue values are Zod-validated,
  jittered, and invalidated by generation only after committed writes. Conditional
  ETags use private revalidation. Product availability, inventory ledgers,
  financial reconciliation, workflow/authorization checks, carts, sessions,
  credentials, idempotency, customer master data, and feed downloads remain
  PostgreSQL-only.
- `DATABASE_QUERY_PROFILING=true` opt-in records Prisma query durations and
  Ecommerce API runtime aggregates without query parameters. No speculative
  index migration is included: representative query profiles, `EXPLAIN (ANALYZE,
  BUFFERS)`, and write-cost measurements are required before choosing indexes.
  The coding sandbox has no running PostgreSQL instance, so that database-tuning
  step remains open.

## Cache rollout matrix and gates

| Data class | Current policy | Invalidation / freshness rule |
|---|---|---|
| Public site configuration | Cached, site-scoped; excludes webhook secrets and feed tokens | Config generation advances after site or store-binding commits; 60-second TTL plus 30-second stale window |
| Public catalogue fields, categories, brands | Cached; product availability remains separate and live | Catalogue generation advances after product, category, brand, site-mode, or publication commits; bounded TTL if Redis invalidation fails |
| Exact product-lookup pointers | Cache validated slug/CUID-style identifiers only; phone-like or credential-shaped inputs go directly to PostgreSQL | Same catalogue generation, 30-second TTL, hashed Redis keys; pointer stores only product ID or null |
| Order-detail presentation aggregate | Cached by order ID; includes bounded line/history/return/refund/exchange/payment/courier/Ecommerce projections and minimal customer/store fields | 30-day TTL; only a successful DB refresh resets TTL; generation equality with PostgreSQL is checked before a hit; trigger-maintained transactional outbox revalidates indexes and payloads |
| Order mutation and transaction decisions | PostgreSQL only | Cache is not read for authorization, editability, inventory reservation/balances, pricing, payment/settlement/reconciliation, or any workflow decision |
| Inventory availability, ledger, racks | PostgreSQL only | Availability stays live; ledgers/rack state are excluded |
| API credentials / API-key authentication | PostgreSQL lookup on each request | Revocation remains immediate; no token, secret, password hash, or raw phone in Redis keys |
| Meta feed downloads | PostgreSQL-built, `no-store` response | Not cached or ETagged because feed tokens may be query credentials and stock must remain live |
| Carts, sessions, idempotency, customer master data | PostgreSQL only | Only the order snapshot plus a small customer projection are present in the order-detail payload; addresses, email, notes, accounts, and credentials are excluded |

### Order-detail cache contract

- Keys share the `CACHE_PREFIX:{order-detail-v1}:` namespace. The canonical
  payload is `data:<orderId>`; direct ID and code pointers use
  `lookup:id:<HMAC>` and `lookup:code:<HMAC>`; phone and provider/consignment
  memberships are Redis Sets at `lookup:phone:<HMAC>` and
  `lookup:consignment:<HMAC>`. A per-order `fence:<orderId>` generation prevents
  stale in-flight refreshes from resurrecting data after a newer write/delete.
  Phone keys use `normalizePhone` and an HMAC derived from
  `BETTER_AUTH_SECRET`; raw phone numbers and consignment values are not key
  material exposed in Redis keys.
- Payload includes the order/line snapshots, minimal customer and store
  projections, consignment fields needed by the detail view, bounded status and
  delivery history (250 each), return/refund/exchange history (250 each), active
  payment associations, and bounded courier/Ecommerce tracking summaries (100
  each). Large generic ActivityLog before/after snapshots remain live PostgreSQL
  reads and are capped at 250. Courier request/response bodies, webhook/Ecommerce
  payloads, payment raw payloads, tracking errors/leases, credential material,
  password hashes, customer addresses/email/notes, and inventory balances are
  never serialized. Cache entries are capped by `ORDER_CACHE_MAX_ENTRY_BYTES`.
- A read checks the durable PostgreSQL generation before using Redis; an ordinary
  hit does not refresh the 30-day canonical or index TTL. Only a DB-backed cache
  refresh sets the TTL. Phone and consignment indexes are Sets (shared phone
  numbers remain multi-order), and index lookup helpers return candidate IDs
  only; callers reload and verify PostgreSQL records. Existing phone/code order
  search remains PostgreSQL-backed.
- PostgreSQL triggers increment a per-order generation in the auxiliary
  `OrderCacheOutbox` table in the same transaction as order/line/history,
  consignment/courier, return/refund/exchange, payment association/settlement,
  customer/store, and Ecommerce-order/tracking changes. Exchange triggers enqueue
  both linked orders; a courier-payment change enqueues every associated order.
  The outbox has no FK to Order so deletion tombstones and hashed index refs
  survive deletion. Its worker uses leases/`SKIP LOCKED`, idempotent Lua scripts,
  generation compare-and-set, and bounded exponential retry. `withTransaction`
  drains after commit best-effort; a server worker polls and detail reads drain
  pending rows. A duplicate event is safe; a failed Redis invalidation remains
  pending for retry.
- Redis outages, disabled cache, invalid entries, and oversize payloads fail
  open to PostgreSQL. A hit is eligible only when its cached generation equals
  the current PostgreSQL generation, so a pending/failed Redis invalidation does
  not make stale detail authoritative. Financial, inventory, workflow, and
  authorization decisions continue to read/validate PostgreSQL directly. Redis
  remains internal/authenticated in Compose and uses the existing passworded
  `REDIS_URL` adapter.

Caching remains opt-in and off by default. Expand beyond the pilot only after
cache-on/off equivalence, post-commit invalidation, failure, concurrency, privacy,
and order/inventory invariant tests pass for each new row. Enable profiling on a
representative workload before adding an index; compare plans and write costs,
then roll out changes incrementally.

## Assumptions recorded

- Phone numbers are normalised to the national `01XXXXXXXXX` form; they are not
  unique and are never auto-merged.
- Delivery charge is the only extra customer charge; no order/product expenses.
- Purchase `extraCharge` stays at purchase-header level and never affects
  product costs or order profit.
- The current unit cost lives on the sellable stock item (`StockItem.currentCost`)
  and is edited by hand with a reason; receiving records the receipt's own unit
  cost and never rewrites the catalogue cost.
