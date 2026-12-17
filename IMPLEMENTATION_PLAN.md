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
  connection role has `CREATEDB`), applies the checked-in baseline, and verifies
  the database-only inventory policy constraint. The application never migrates
  the schema during startup. Development demo data and production administrator
  bootstrap use separate seed commands.
- Docker Compose includes a PostgreSQL-only file, a production app container,
  and a separate development app container. The database and uploaded files use
  persistent volumes; credentials remain environment supplied.

## Assumptions recorded

- Phone numbers are normalised to the national `01XXXXXXXXX` form; they are not
  unique and are never auto-merged.
- Delivery charge is the only extra customer charge; no order/product expenses.
- Purchase `extraCharge` stays at purchase-header level and never affects
  product costs or order profit.
- The current unit cost lives on the variant (`ProductVariant.cost`) and is
  edited by hand with a reason; receiving records the receipt's own unit cost and
  never rewrites the variant cost.
