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
| **Catalogue** | Regular and variant products (variant matrix), categories, brands, attributes, images, purchase-cost history, archive/restore. Costs are redacted without `costs.view`. |
| **Inventory** | One stock identity per sellable SKU (`StockItem`). Ledger-based balances (sellable / damaged / pending inspection), reservations, adjustments with a document number, inter-store transfers with shortfalls. |
| **Purchasing** | Supplier data as a per-purchase snapshot, partial and over-receipts (permission + reason), receipt costs recorded on the receipt without rewriting catalogue costs. |
| **Customers** | Phone lookup that tolerates shared numbers and never merges; archive instead of delete when orders exist. |
| **Orders** | Creation with live pricing preview and stock reservation. After dispatch, the internal header is re-derived transactionally from line outcomes (`Partially delivered`, `Partially exchanged`, or `Mixed outcomes`); bulk actions are blocked when quantities are ambiguous. Courier and settlement remain independent dimensions. Optimistic concurrency (`version`), idempotency keys, transition matrix with an administrator override. |
| **Returns** | Expected returns and exchanges are tracked by quantity. Physical receipt immediately dispositions stock to sellable or damaged; attention cannot be cleared while linked return/exchange units still need receipt or disposition. Refunds are capped at collected money, with reasoned overrides; exchanges create a normal replacement order in the same transaction as their links. |
| **Courier** | Provider interface with a live Steadfast adapter and a built-in demo simulator. Booking, cancel, status sync and webhooks from the order page; service-level permission/store checks and audited reasons protect restricted changes. Authenticated duplicate webhooks are idempotent, and stale/conflicting reports are retained without replacing the current courier status or changing internal line outcomes. The demo runs in development builds only and is the automatic fallback when no real courier is configured. |
| **Payments** | Courier settlement batches with the courier's own charges kept separate, order matching (partial matches allowed), reversals, unmatched-amount tracking. |
| **Reports** | Date-windowed order book, daily value chart, courier success rate, stock value, profitability behind `reports.profit`, CSV export. |
| **Administration** | Staff accounts, roles with a grouped permission picker, employee directory, catalogue vocabulary, general settings, append-only activity log. |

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

**Concurrency.** Every stock change goes through `applyStockMovements`, which
locks balance rows in a deterministic order inside a short interactive
transaction, re-validates availability, then writes the balance and the immutable
ledger row together. Editable aggregates carry `version` for optimistic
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

**Order, courier, returns, and exchange workflow.** Order outcome status is
re-derived from line quantities after dispatch; the old derived line-resolution
flag is not stored. `MIXED` and the partial outcomes describe the actual line
outcomes, while courier sync/conflict and delivery-attention warnings remain
separate, live conditions. Booking a courier is the normal path from `CONFIRMED`
to `READY_TO_DISPATCH`; a manual Ready override is an audited, authorized action
for a homogeneous Confirmed order and does not book a parcel. Bulk status actions
cannot skip that workflow or dispatch orders with ambiguous line states.

The order detail page has four tabs: **Customer & Delivery**, **Financial
Summary**, **Returns & Exchanges**, and **Related & Activity**. Delivery outcome
allocation is separate from courier status. A return records expected quantities
first; the **Receive returned goods** panel records only physically received
units and their sellable/damaged stock disposition in one transaction.

Exchange item picks are temporary form/URL state. No exchange relationship or
original-line quantity is written until the normal-priced replacement order saves;
then the replacement, exact original quantities, link records, reservation, and
history are committed atomically. Delivery of the replacement never marks the
original goods received. Staff record that physical receipt separately in the
returned-goods panel; partial receipt keeps the original quantity in exchange
processing, while full receipt marks it Exchanged and commits the stock movement
and audit/history. An outstanding-receipt warning is derived from the link's
receipt counters and is independent of replacement delivery or courier attention.
The Related & Activity tab shows exchange branches and shared chronology, with
links to each order in the chain.

`npm run db:migrate` runs the idempotent, targeted cleanup for the obsolete
`Order.lineResolutionNeeded` column and then applies the Prisma schema without
`--accept-data-loss`. The cleanup checks only that one column and preserves order,
line, stock, and activity history. Check the configured target database and the
planned DDL before running it. `npm run db:reset` remains a destructive
development/test utility and must not be used as a production schema migration.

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
