# Implementation Plan — Shoes & Bags BMS

A multi-store shoes & bags business management system built as a lean modular
monolith: Next.js App Router + TypeScript (strict) + Tailwind/shadcn UI +
Prisma + MySQL/MariaDB, with feature-first modules under `src/features`.

## Milestones

| # | Milestone | Status |
|---|-----------|--------|
| 0 | Foundation: scaffold, env, Prisma schema + migrations, DB tooling | ✅ |
| 1 | Access control: auth, RBAC permissions, store scoping, app shell, themes, activity log, seed | ✅ |
| 2 | Catalogue: Regular/Variant products, categories, brands, attributes, images, variant cost | ✅ |
| 3 | Inventory: stock items, nine-bucket ledger, adjustments, store transfers | ✅ |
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
- **Nine-bucket ledger**: `InventoryBalance` holds one row per
  (variant, bucket, store) over `NULL`, `IN_AIR`, `LOST_IN_AIR`, `ON_HAND`,
  `BOOKED`, `INCOMING_TRANSIT`, `OUTGOING_TRANSIT`, `DAMAGED`, `COMPLETE` and
  `LOST`. `applyMovements` takes a source and a destination bucket per movement,
  refuses any source that does not hold the quantity, and writes the balances and
  the immutable `InventoryMovement` rows in the caller's transaction. Every
  document (order outcome, purchase receipt, transfer, adjustment, exchange,
  reversal) is explained by its movements, and `available = onHand − booked`.
  Business-wide buckets (`NULL`, `IN_AIR`, `LOST_IN_AIR`) never carry a store.
- **Documents are irreversible**: purchases, transfers and adjustments are posted
  once and corrected by a reversal that writes compensating movements and keeps
  the original rows. There is no draft transfer, no transfer shortfall recording
  and no purchase cancellation.
- **Money**: MySQL `DECIMAL(14,2)` + `Prisma.Decimal`; all arithmetic in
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

## Database tooling in restricted networks

Prisma normally downloads native engines from `binaries.prisma.sh`. Where that
host is unreachable:

- `scripts/setup-engines.mjs` copies the engines bundled inside the `prisma`
  npm package and exports `PRISMA_SCHEMA_ENGINE_BINARY` /
  `PRISMA_QUERY_ENGINE_LIBRARY`.
- `scripts/prisma-engine-shim.mjs` implements the schema-engine JSON-RPC
  protocol used by `prisma db push` / `migrate diff` (MySQL DDL generation,
  additive schema application, index reconciliation, FK ordering) and its
  `--datasource` CLI pre-flight modes.
- `scripts/with-engines.sh` wraps commands with those env vars; the npm scripts
  (`db:migrate`, `db:reset`, `db:generate`) use it automatically and fall back
  to the normal behaviour when the CDN is reachable.

## Assumptions recorded

- Phone numbers are normalised to the national `01XXXXXXXXX` form; they are not
  unique and are never auto-merged.
- Delivery charge is the only extra customer charge; no order/product expenses.
- Purchase `extraCharge` stays at purchase-header level and never affects
  product costs or order profit.
- The current unit cost lives on the variant (`ProductVariant.cost`) and is
  edited by hand with a reason; receiving records the receipt's own unit cost and
  never rewrites the variant cost.
