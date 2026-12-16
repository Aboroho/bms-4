# Shoes & Bags BMS

A multi-store business management system for a shoes and bags business: catalogue,
inventory, purchasing, orders, courier status, returns, settlement, reporting and
administration — built as a lean modular monolith.

- **Stack**: Next.js 15 (App Router, React 19), TypeScript strict, Tailwind v4 +
  hand-written shadcn-style UI primitives, Prisma 6 on MySQL/MariaDB, better-auth,
  Zod, Vitest.
- **Money**: `DECIMAL(14,2)` everywhere, all arithmetic in `src/lib/money.ts`
  (half-up rounding). Currency is BDT.
- **Time**: stored UTC, rendered and filtered in `Asia/Dhaka`.

## Getting started

```bash
npm install                 # also tries to generate the Prisma client
cp .env.example .env        # fill in DATABASE_URL and BETTER_AUTH_SECRET
npm run db:migrate          # push the schema (uses the engine shim when offline)
npm run db:seed             # stores, roles/permissions, demo catalogue
npm run dev                 # http://localhost:3000
```

Seeded logins:

| Role | Email | Password |
| --- | --- | --- |
| Administrator | `admin@bms.local` | `Admin@12345` |
| Staff | `staff@bms.local` | `Staff@12345` |

The administrator is flagged `mustChangePassword` on the seed; both accounts are
demo-only.

### Scripts

| Script | What it does |
| --- | --- |
| `npm run dev` / `build` / `start` | Next.js dev, production build, production server |
| `npm run lint` | ESLint (zero warnings allowed) |
| `npm run typecheck` | `tsc --noEmit` |
| `npm test` | Vitest (unit + integration) |
| `npm run test:unit` | Unit tests only |
| `npm run test:integration` | Recreates `bms_test`, then runs the integration suite |
| `npm run test:e2e` | End-to-end smoke against a running server (`--base` to point elsewhere) |
| `npm run db:migrate` / `db:reset` / `db:generate` | Prisma schema push / reset / client generation |
| `npm run db:seed` | Re-runnable seed |

## What is implemented

| Area | Highlights |
| --- | --- |
| **Catalogue** | Regular and variant products (variant matrix), categories, brands, attributes, images, archive/restore. The current unit cost lives on the variant, so each size/colour can cost differently; `products/set-cost` edits it with a reason and the purchase history keeps the audit. Costs are redacted without `costs.view`. |
| **Inventory** | One stock identity per sellable SKU (`StockItem`). A ten-value ledger (the Null balancing side plus nine store-scoped buckets) where every quantity change is one movement naming a source and a destination bucket. Adjustments are documents that post atomically and are corrected only by reversal; store transfers post one direct Available-to-Available movement per line. Store racks are a separate physical-location projection for On hand stock (Available + Booked), not another inventory bucket or movement ledger. |
| **Purchasing** | Vendor data as a per-purchase snapshot (`vendorId` optional link), units ordered into `IN_AIR` and received into `AVAILABLE` only up to Pending, separately audited extra receipts, and completion that books never-received units into `LOST_IN_AIR`. Receipt items can be edited or soft-deleted only while the purchase is open; compensating ledger movements, actor/reason history, and historical unit costs are retained, and receiving never rewrites variant cost. |
| **Customers** | Phone lookup that tolerates shared numbers and never merges; archive instead of delete when orders exist. |
| **Orders** | Creation with live pricing preview and stock reservation. After dispatch, the internal header is re-derived transactionally from persisted line quantities (`Partially delivered`, `Partially exchanged`, or `Mixed outcomes`); bulk actions are blocked when quantities are ambiguous. Courier and settlement remain independent dimensions. Optimistic concurrency (`version`), idempotency keys, and dedicated workflow transitions. |
| **Returns** | Return & Delivery is the single quantity-status and physical-receipt workspace. Split-quantity status history records actor, time, quantity, status and reason; physical receipt dispositions stock through the ledger without deleting prior events. Refunds are managed only in Customer & Courier and capped at collected money unless a reasoned override is approved. Exchanges create a normal editable replacement order atomically with the direct links and source-quantity status changes. |
| **Courier** | Provider interface with a live Steadfast adapter and a built-in demo simulator. Booking, cancel, status sync and webhooks from the order page; service-level permission/store checks and audited reasons protect restricted changes. Authenticated duplicate webhooks are idempotent, and stale/conflicting reports are retained without replacing the current courier status or changing internal line outcomes. The demo runs in development builds only and is the automatic fallback when no real courier is configured. |
| **Payments** | Courier settlement batches with the courier's own charges kept separate, order matching (partial matches allowed), reversals, unmatched-amount tracking. |
| **Reports** | Date-windowed order book, daily value chart, courier success rate, stock value, profitability behind `reports.profit`, CSV export. |
| **Administration** | Staff accounts, roles with a grouped permission picker, employee directory, catalogue vocabulary, general settings, append-only activity log. |

### Physical rack locations

Racks are store-scoped locations for physical **On hand** stock only (Available +
Booked). Each store can use its own positive integer rack numbers; a number is
unique inside that store, leading-zero forms such as `007` are rejected, and a
rack can be renumbered only to an unused number. Stock stays attached to the
rack's internal ID when its displayed number changes. A rack can be deleted
only when its stored quantities are all zero.

Rack stock and pending rack-in / rack-out quantities are stored directly, with
row locking and idempotency/version checks. `inventory.racks.view` grants read
access and `inventory.racks.manage` grants changes; both are included for the
default Store Manager role. Rack work never creates an inventory movement or
edits an inventory bucket. Conversely, an inventory movement never
requires a rack to exist or have enough assigned stock. Movement-triggered rack
work is applied in the same database transaction as the movement; users then
complete the physical put-away or pull-out separately. The generic activity log
records operation metadata but omits rack quantity deltas, so it is not a
rack-movement ledger.

| Inventory movement shape | Default rack task |
| --- | --- |
| Outside On hand → Available or Booked | Pending rack-in increases at the destination store |
| Available or Booked → outside On hand | Pending rack-out increases at the source store |
| Available ↔ Booked within one store | No task: both buckets are On hand |
| Available-to-Available transfer between stores | Rack-out at the source and rack-in at the destination |
| Outside On hand → outside On hand | No rack task |

These triggers are based on the On hand boundary, so movements among any other
buckets do not touch rack quantities or pending work. Completing rack-in adds
the units to the selected rack and decreases pending rack-in; completing
rack-out removes units from a selected rack and decreases pending rack-out.
Setting a rack count also clears matching pending work up to the count change.
Rack counts cannot exceed On hand plus units still awaiting rack-out. The rack
and pending values update atomically, without touching inventory balances.

Every important mutation writes an `ActivityLog` entry (append-only, with reason
and before/after snapshots), and any override of a business rule requires a
reason.

## Architecture

```
src/
  app/                 App Router routes (auth, dashboard pages, API routes)
  components/          layout shell, shared page pieces, UI primitives
  features/            feature modules (catalogue, inventory, orders, payments, …)
  lib/                 db, money, dates, errors, auth, permissions, activity, settings
prisma/                schema + re-runnable seed
scripts/               DB tooling, engine shim, test database setup
tests/                 unit and integration suites
```

**Stock identity.** A `StockItem` row is the single sellable SKU identity.
Regular products own exactly one (`variantId = NULL`); variant products own one
per variant. Orders, purchases, transfers and the ledger reference `stockItemId`
only, so a stock question always has one answer.

**Concurrency.** Every stock change goes through `applyMovements`, which
declares a source bucket and a destination bucket (both sides of the ledger),
inserts any missing balance rows, locks them by key in a deterministic order
inside a short interactive transaction, re-validates that every source holds its
quantity, then writes the balances and the immutable ledger rows together. A
reversal is another movement pair with `reversesMovementId` set, so no posted
document is ever edited or deleted. Editable aggregates carry `version` for optimistic
concurrency, and mutations accept idempotency keys so double submits and webhook
retries are safe.

**Status dimensions.** An order has an internal workflow, a courier status and a
settlement status. Changing one never implies another: a courier "delivered" webhook
records only the provider report, does not change line quantities or complete the
internal order, and settlement only moves when money is matched. Internal outcomes
are re-derived from quantity-level lines in the same transaction; heterogeneous
outcomes become `MIXED` unless they have a defined partial status. Duplicate webhook
IDs are applied once, while stale or impossible transitions remain auditable and
preserve the current courier status. `courierSyncStatus` and the separate delivery
attention flag surface reconciliation work; attention cannot be cleared while
physical delivery quantities or linked return/exchange receipts remain outstanding.

**Order, courier, returns, and exchange workflow.** The order status is derived
from line quantities (§5): when every line holds one status the order is that
status, and specific combinations (Delivered + Return processing → PD processing,
Delivered + Exchanged → Partially exchanged, and so on) are checked before the
generic `MIXED`.

Before dispatch, the pre-dispatch statuses — Pending, Confirmed, Pre-order, On
hold and Cancelled — move with the **whole order** (§3), never one line at a time;
`READY_TO_DISPATCH` is produced only by a successful courier booking, and a booked
order can never go back to Pending or Confirmed. Dispatch itself is an
order-level action available only from Ready to dispatch: it stamps **every line**
`DISPATCHED` and moves each line's units `Booked → Outgoing transit` (§3.3,
§7). From then on the line matrix takes over and each line reports only the
courier's outcome — Delivered, Return processing, and through them the return,
exchange, damage and loss dispositions. Terminal statuses have no ordinary edge;
a correction is an authorized reversal that restores the previous status and
reverses its movement. Cancelled may be reopened to any pre-dispatch status
before dispatch, and a paused booked order resumes to Ready to dispatch when its
stock is available again. Bulk status actions cannot skip that workflow or
dispatch orders with ambiguous line states.

The order detail page places exactly six tabs below the header and order timeline:
**Line Items**, **Customer & Courier**, **Return & Delivery**, **Exchange**,
**Related Activity**, and **Exchange History**. Line Items show image/SKU,
quantity, and the persisted status of each quantity split (not a status inferred
from exchanged counters); Financial Summary calculations remain in that tab.
Customer & Courier retains customer, delivery, courier and settlement sections,
and is the only place to record or review refunds. There is no duplicate refund
workflow.

Return & Delivery is the sole interface for delivery outcomes, expected returns,
return receipt, and exchange-original receipt. Partial transitions split only the
selected quantity; concurrent submissions use optimistic version checks and
return/exchange quantity limits are revalidated in services. Reversals require
confirmation, keep prior audit rows, and use compensating inventory-ledger
movements when a received disposition changes. Return and exchange receipts
remain separate from refunds. `EXCHANGE_PROCESSING` can only be created by the
atomic exchange-order workflow, and `EXCHANGED` is reached only after physical
receipt of the linked original goods. `markReturned` receives one disposition per
change (`RETURNED`, `DAMAGED`, `LOST`) and a store, so a mixed parcel restocks and
writes off in one transaction.

Exchange selection is temporary until the normal editable replacement-order
form saves. The replacement, direct links, source-line splits/status changes,
reservation and audit history commit atomically. Before dispatch or receipt,
cancelling a replacement releases its reservations and reverses every pending
linked original quantity back to Delivered. A live courier booking is deliberately
left untouched and flagged for separate cancellation. The backward-compatible
link-cancellation endpoint cancels the whole replacement because its lines are
not mapped one-to-one to original links. A replacement order's own return remains
handled by its ordinary Return & Delivery flow. Related Activity shows
chronological order/status/audit events without a second chain visualization.
Exchange History contains only the direct previous order and direct replacement
orders, in separate sections with linked quantities, statuses,
receipt/disposition counts and links to open each order.

`prisma/migrations/20261213120000_order_inventory_policy` is the policy
migration: it replaces the fixed stock columns with the bucket ledger, moves the
current unit cost from the product to the variant, and reworks purchases,
transfers and adjustments to their document forms. It is destructive by design
(old fixed-quantity columns and product-level costs cannot be mapped onto the new
model automatically), so check the configured target database and the planned DDL
before running it. `npm run db:reset` remains a destructive development/test
utility and must not be used as a production schema migration.

The courier-payment reconciliation migration has an explicit SQL equivalent in
`prisma/migrations/20261215130000_courier_payment_reconciliation`. The supported
repository rollout is `npm run db:migrate`: Prisma `db push` applies the additive
schema and unique index, then the idempotent
`scripts/migrations/reconcile-courier-payments.mjs` backfills verified received
totals, resolves legacy duplicate active associations, recomputes payment
allocation/unallocated balances, and populates the unique active-order key. Do not
execute the SQL migration after `db push` has already created those schema
objects. Before `db push`, the same rollout runs
`scripts/migrations/replace-on-hand-with-available.mjs`: it adds the new enum
value, relabels legacy `ON_HAND` balance and movement rows as `AVAILABLE` without
changing quantities, then lets Prisma remove the old enum member. Existing
`BOOKED` balances are preserved, so physical on-hand is derived as
`AVAILABLE + BOOKED` after the rollout. The rack schema is additive; its direct
DDL equivalent is `prisma/migrations/20261213140000_physical_store_racks` (do
not apply it after `db push`). `npm run db:migrate` also runs
`scripts/migrations/add-inventory-rack-permissions.mjs` after the schema push to
upsert the rack permission catalogue entries and grant them to an existing
Store Manager role. Fresh databases receive the same permissions from the seed.

**Courier setup.** Settings → Courier stores credentials per provider. The
effective courier is shown at the top of the screen; with nothing configured, a
development build uses the demo simulator automatically. In production nothing is
faked — booking refuses until a real account is active. Steadfast can also be
configured with server-only `STEADFAST_API_KEY`, `STEADFAST_SECRET_KEY`, and
`STEADFAST_WEBHOOK_TOKEN` environment variables; these override the stored
values and are never sent to the browser. `STEADFAST_API_BASE_URL` is optional
(the adapter defaults to Steadfast's production API URL).

**Permissions.** Explicit permission keys (`src/lib/permissions`) are enforced in
server actions, services, page loads and route handlers. Administrator-only keys
cannot be granted to a normal role. Store access is separate from role permissions.

## Database tooling in restricted networks

Prisma normally downloads native engines from `binaries.prisma.sh`. Where that
host is unreachable:

- `scripts/setup-engines.mjs` copies the engines bundled inside the `prisma` npm
  package and exports `PRISMA_SCHEMA_ENGINE_BINARY` /
  `PRISMA_QUERY_ENGINE_LIBRARY`.
- `scripts/prisma-engine-shim.mjs` implements the schema-engine JSON-RPC protocol
  used by `prisma db push` / `migrate diff` (MySQL DDL generation, additive schema
  application, index reconciliation, FK ordering).
- `scripts/with-engines.sh` wraps commands with those environment variables; the
  npm scripts use it automatically and fall back to normal behaviour when the CDN
  is reachable.

## Testing

- `tests/unit` — money, dates, phone normalisation, permissions, order status
  matrix, pricing, and the form-schema contract (cleared inputs arrive as null).
- `tests/integration` — real MySQL, one test file per area: catalogue, inventory,
  purchases, orders, transfers/adjustments, payments, administration, courier and
  returns. `scripts/test-db.mjs` recreates the test database and applies the
  schema before each run.

Concurrency is covered by racing the same operation (concurrent sales, double
dispatch, two simultaneous courier bookings, duplicate webhook deliveries) and
asserting the invariant rather than a particular interleaving.

Integration tests reset only the test database and never truncate shared tables;
they delete child rows first and use unique factories, so runs are safe to repeat.

`scripts/e2e.mjs` drives a running server over HTTP with real sign-in cookies:
every rail page renders, the list filters work, the stage-navigated forms serve
their rails, exports are permission-checked per role, and a missing record shows
the not-found screen. Run it against a production build:

```bash
npm run build && npm start &
npm run test:e2e
```

## Business rules worth knowing

- Phone numbers normalise to national `01XXXXXXXXX`; they are not unique and are
  never auto-merged.
- Delivery charge is the only extra customer charge.
- Purchase `extraCharge` stays at the purchase header and never affects product
  costs or order profit.
- Purchase cost is manual only; receiving never rewrites catalogue costs. Order
  lines snapshot the cost at sale time so reports never change retroactively.
- Refunds can never exceed the amount collected for the order.
- Deactivating catalogue vocabulary, staff or employees never deletes history.

## Known limitations

- The Steadfast adapter is written against Steadfast's documented API but has not
  been exercised against a live account. The demo courier covers the whole flow
  locally; add real credentials in Settings → Courier to go live.
- Only Steadfast is implemented as a live courier. Other couriers can be used
  today by recording their tracking code manually on the order.
