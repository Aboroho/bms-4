# Shoes & Bags BMS

A multi-store business management system for a shoes and bags business: catalogue,
inventory, purchasing, orders, courier status, returns, settlement, reporting and
administration — built as a lean modular monolith.

- **Stack**: Next.js 15 (App Router, React 19), TypeScript strict, Tailwind v4 +
  hand-written shadcn-style UI primitives, Prisma 6 on PostgreSQL, better-auth,
  Zod, Vitest.
- **Money**: `DECIMAL(14,2)` everywhere, all arithmetic in `src/lib/money.ts`
  (half-up rounding). Currency is BDT.
- **Time**: stored UTC, rendered and filtered in `Asia/Dhaka`.

## Getting started

```bash
cp .env.example .env        # configure PostgreSQL DATABASE_URL and BETTER_AUTH_SECRET
npm install                 # generates the Prisma client
npm run db:migrate          # apply the checked-in PostgreSQL migration history
npm run db:seed             # stores, roles/permissions, demo catalogue
npm run dev                 # http://localhost:3000
```

The application and Prisma tooling require a PostgreSQL `DATABASE_URL`
(`postgresql://` or `postgres://`). The checked-in baseline creates a fresh
PostgreSQL schema; it does **not** copy data from an existing MySQL/MariaDB
installation. For an existing deployment, plan and verify a separate data
export/import before cutover. Do not point this application at the old MySQL URL.

### Optional Docker deployment

Docker Compose starts PostgreSQL 17 and the application, with named volumes for
database files and uploaded images. In `.env`, set a URL-safe
`POSTGRES_PASSWORD` (for example, `openssl rand -hex 32`), `BETTER_AUTH_SECRET`,
and the production encryption keys described below, then run:

```bash
docker compose build app
docker compose up -d db
docker compose run --rm app npm run db:migrate
docker compose run --rm app npm run db:seed
docker compose up -d app
```

The Compose app service constructs its internal `DATABASE_URL` using the
`db` service name, so the host-local URL in `.env.example` is not used inside
the container. Uploaded files persist in the `bms_uploads` volume; database files
persist in `bms_postgres_data`.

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
| `npm run lint` | ESLint (reports warnings without failing) |
| `npm run typecheck` | `tsc --noEmit` |
| `npm test` | Vitest (unit + integration) |
| `npm run test:unit` | Unit tests only |
| `npm run test:integration` | Prepares a test database without dropping it, then runs the integration suite; set `TEST_DB_RESET_CONFIRM` to the exact name to clear an existing test database |
| `npm run test:e2e` | End-to-end smoke against a running server (`--base` to point elsewhere) |
| `npm run db:migrate` | Applies checked-in PostgreSQL migrations, verifies database-only policy constraints, and reconciles legacy courier-payment rows |
| `RESET_DATABASE_NAME=<name> npm run db:reset` | Clears application rows in the confirmed database, preserves schema and migration history, synchronizes the current schema, and runs the seed |
| `npm run db:generate` | Generates the Prisma client |
| `npm run db:seed` | Re-runnable current-policy seed |

## What is implemented

| Area | Highlights |
| --- | --- |
| **Catalogue** | Regular and variant products (variant matrix), categories, brands, attributes, images, archive/restore. The current unit cost lives on the variant, so each size/colour can cost differently; `products/set-cost` edits it with a reason and the purchase history keeps the audit. Costs are redacted without `costs.view`. |
| **Inventory** | One stock identity per sellable SKU (`StockItem`). A ten-value ledger (the Null balancing side plus nine store-scoped buckets) where every quantity change is one movement naming a source and a destination bucket. Adjustments are documents that post atomically and are corrected only by reversal; store transfers post one direct Available-to-Available movement per line. Store racks are a separate physical-location projection for On hand stock (Available + Booked), not another inventory bucket or movement ledger. |
| **Purchasing** | Vendor data as a per-purchase snapshot (`vendorId` optional link), units ordered into `IN_AIR` and received into `AVAILABLE` only up to Pending, separately audited extra receipts, and completion that books never-received units into `LOST_IN_AIR`. Receipt items can be edited or soft-deleted only while the purchase is open; compensating ledger movements, actor/reason history, and historical unit costs are retained, and receiving never rewrites variant cost. |
| **Customers** | Phone lookup that tolerates shared numbers and never merges; archive instead of delete when orders exist. |
| **Orders** | Creation with live pricing preview and stock reservation. After dispatch, the internal header is re-derived transactionally from persisted line quantities (`Partially delivered`, `Partially exchanged`, or `Mixed outcomes`); bulk actions are blocked when quantities are ambiguous. Courier and settlement remain independent dimensions. Optimistic concurrency (`version`), idempotency keys, and dedicated workflow transitions. |
| **Returns** | Return & Delivery is the single quantity-status and physical-receipt workspace. Split-quantity status history records actor, time, quantity, status and reason; physical receipt dispositions stock through the ledger without deleting prior events. Refunds are managed only in Customer & Courier and capped at collected money unless a reasoned override is approved. Exchanges create a normal editable replacement order atomically with the direct links and source-quantity status changes. |
| **Courier** | Registry-backed adapters declare credential fields and capabilities; booking, cancellation, tracking, webhook, payment and operational calls are capability-checked. Provider settings are generated from those declarations, and stored API/webhook secrets use AES-256-GCM encryption. Authenticated webhooks are deduplicated, retain redacted payloads plus a signed-body hash, and preserve stale or unknown reports for review without changing internal line outcomes. The Steadfast adapter is live; the demo simulator is development-only. |
| **Ecommerce** | Multiple isolated storefronts with hashed site-bound API credentials, aggregate Available-only inventory across active associated stores, a configured order-creation store, low-stock policy, COD checkout and site-scoped idempotency. Versioned routes live under `/api/ecommerce/v1`; orders call the existing order transaction and are marked `WEBSITE` with site metadata atomically. Includes carts/coupons, customer accounts/addresses, customer-scoped orders and tracking, a dedicated hashed Meta feed token, Meta/Google/TikTok event delivery, webhook/provider-event cron retries, OpenAPI docs and a server-proxied playground using per-request short-lived test credentials. |
| **Payments** | Courier settlement batches with the courier's own charges kept separate, order matching (partial matches allowed), reversals, unmatched-amount tracking. |
| **Reports** | Date-windowed order book, daily value chart, courier success rate, stock value, profitability behind `reports.profit`, CSV export. |
| **Administration** | Staff accounts, roles with a grouped permission picker, employee directory, catalogue vocabulary, general settings, append-only activity log. |

### Ecommerce storefronts

Create a site from **Administration → Ecommerce**, associate the stores whose active `AVAILABLE` stock should contribute to its public aggregate, then choose one of those active stores as the order-creation store. Product publication overrides, COD/guest-checkout settings, low-stock policy, district shipping, credentials, feed configuration and event tracking are site-scoped. Ecommerce permissions are seeded from `src/lib/permissions`; administrators receive all grants, while Store Manager receives only the configured non-admin view/tracking grants.

Protected routes under `/api/ecommerce/v1/**` derive the site exclusively from the presented Bearer API key. API key plaintext is shown once at creation; only SHA-256 hashes are stored. The public inventory surface reports the sum of `AVAILABLE` across active stores associated with the site; no store identities, per-store balances, booked stock, costs or ledger movements are exposed. New orders always use the configured order-creation store, not a request-provided store ID. With low-stock orders disabled, checkout rejects a quantity greater than the aggregate availability. When enabled, the existing BMS order service still controls reservations and Pre-order status; Ecommerce does not write inventory directly. Changes to the order store, availability-store set or low-stock setting are audited and affect future orders only. Customer responses translate internal `PRE_ORDER` to `PROCESSING`.

Checkout accepts published item IDs and quantities, recalculates catalogue prices, shipping and coupons on the server, and creates BDT-denominated `WEBSITE` orders through `createOrder`; order and site/source metadata are created in the same database transaction. Idempotency keys are site-scoped and request-hash checked. Cancellation uses existing order transition rules; account order reads are scoped to the authenticated site and customer account. Cart, customer-session and API credential secrets are stored as hashes; a customer token or cart token must be kept private by the storefront.

The admin playground proxies requests server-side. With a blank API-key field, it creates a five-minute, per-request test credential, calls the site-bound API, and removes the credential in `finally`; no persistent plaintext or encrypted copy is kept. Test-created orders are flagged `isTest`, but still use the real configured order store and reservation policy and can affect inventory. They do not emit live Purchase conversions. Customer/profile/address changes made in the playground are still persistent database writes, and pasted live API keys retain their normal effects. All playground writes require confirmation.

Machine-readable OpenAPI 3.1 is at `/api/ecommerce/v1/openapi.json`; the dashboard’s Ecommerce API docs describe routes and policy. The Meta Commerce CSV uses a separate `ec_feed_…` token whose SHA-256 hash is stored. Its full URL is shown once and supports a query token or `X-Ecommerce-Feed-Token` header; treat the URL as a password because feed crawlers can fetch it. Tracking settings store Meta, Google and TikTok provider credentials encrypted; event mappings are validated, Meta/TikTok email and phone values are normalized and SHA-256 hashed, and events are deduplicated by `(siteId, platform, eventName, eventId)`. Both tracking webhooks and provider events are retried by `POST /api/ecommerce/v1/cron/tracking`, protected by `ECOMMERCE_CRON_SECRET`. Webhook targets use DNS checks, reject non-public/mixed address sets, pin the validated address for TLS delivery, and do not follow redirects. Expiring database leases prevent overlapping cron runs from claiming the same active event; delivery remains at-least-once after crashes, so consumers should deduplicate stable event IDs. No long-running worker is required.

Before deployment, configure `ECOMMERCE_CREDENTIALS_ENCRYPTION_KEY` (32-byte hex/base64) and `ECOMMERCE_CRON_SECRET`, apply the current Prisma schema with `npm run db:migrate`, then seed permissions with `npm run db:seed`. For browser storefronts, add exact origins to `API_CORS_ORIGINS`; CORS is not authentication, and the site API key must not be embedded in public browser code. The Ecommerce encryption key is separate from the courier key; losing it makes stored webhook and tracking-provider secrets unrecoverable. Currency conversion and payment-provider capture/refund are not implemented. COD is the only supported payment method, and shipping uses configured Bangladesh district rates plus an optional free-shipping threshold.

### Physical rack locations

Racks are store-scoped locations for physical **On hand** stock only (Available +
Booked). Rack numbers are unique positive integers within a store; leading-zero
forms such as `007` are rejected. New racks are empty, and only empty racks may
be renumbered or deleted. Stock stays attached to a rack's internal ID when its
displayed number changes.

Rack stock and pending rack-in / rack-out quantities are maintained in a
separate physical projection, never as another inventory bucket or movement
ledger. The invariant is **On hand = sum of rack stock + pending rack-in −
pending rack-out**. Inventory boundary movements update pending work in the same
transaction as the inventory ledger; completing rack-in/out adjusts rack stock
and pending work atomically without changing inventory buckets.

The Rack list provides searchable rack and variant views with lazy-loaded rack
details. Pending rack-in is assigned partially to a staff-selected rack, with no
automatic location recommendation. Rack-out can be processed partially or with
a fixed **Default out** plan: positive-stock racks are picked by lowest quantity
first, then lowest rack number. The plan is not recalculated at submission; any
stale pending or rack-stock snapshot is rejected. Uncovered quantities remain
pending and are reported as not yet racked. Read-only suggestions use that same
planner for Ready-to-dispatch order lines, show shortfalls, and are suppressed
while the variant has pending rack-in or rack-out work.

Rack transfers stage net moves between two racks in one store, preserve staged
moves while searching or paging, and validate all stock snapshots before one
atomic save. Rack management, rack-in, rack-out, rack transfer, and rack stock / suggestion viewing have separate permissions:
`inventory.racks.manage`, `inventory.racks.in`, `inventory.racks.out`,
`inventory.racks.transfer`, and `inventory.racks.view`. The Store Manager role
receives all five by default. Mutations are store-locked, idempotent, and use
optimistic versions to provide clear stale-data feedback. Rack work does not
require a rack to exist or have enough assigned stock before the related
inventory movement can post.

| Inventory movement shape | Default rack task |
| --- | --- |
| Outside On hand → Available or Booked | Pending rack-in increases at the destination store |
| Available or Booked → outside On hand | Pending rack-out increases at the source store |
| Available ↔ Booked within one store | No task: both buckets are On hand |
| Available-to-Available transfer between stores | Rack-out at the source and rack-in at the destination |
| Outside On hand → outside On hand | No rack task |

These triggers are based on the On hand boundary, so movements among any other
buckets do not touch rack quantities or pending work.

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

**Current PostgreSQL baseline.** `prisma/migrations/20261213160000_postgresql_current_baseline/migration.sql` is the complete PostgreSQL bootstrap generated from the current `prisma/schema.prisma`. It includes all current enums and models (including Ecommerce), millisecond-precision `timestamptz`, indexes, foreign keys, and the typed movement-line CHECK. This replaces the former MySQL/MariaDB migration history and is intended for a new, empty PostgreSQL database. It is not a data-transfer migration and must not be applied over an existing schema. `npm run db:migrate` runs Prisma `migrate deploy`, verifies the database-only inventory invariant, and reconciles legacy courier-payment rows when present. Run `npm run db:seed` afterward to synchronize the permission catalogue and roles, including all five rack capabilities for Store Manager, and create demo opening stock through the canonical inventory ledger.

`npm run db:reset` is a destructive data-only reset: it clears application tables but preserves the database, schema, and `_prisma_migrations` history, synchronizes the current Prisma schema, and runs the current seed. It requires `RESET_DATABASE_NAME` to exactly match the configured target. Non-local targets additionally require `ALLOW_REMOTE_DATABASE_RESET=YES`; test database names require `ALLOW_TEST_DATABASE_RESET=YES`. Never use it against production business data.

**Courier setup.** Settings → Courier lists the providers registered in
`src/integrations/courier`; each adapter declares its credential fields and
capabilities. The effective courier is shown at the top of the screen; with
nothing live configured, a development build uses the demo simulator
automatically. In production nothing is faked — booking refuses until a real
provider is active. Steadfast can also be configured with server-only
`STEADFAST_API_KEY`, `STEADFAST_SECRET_KEY`, `STEADFAST_WEBHOOK_TOKEN`, and
`STEADFAST_API_BASE_URL` environment variables; these override stored values
and are never sent to the browser.

Stored courier API keys, webhook secrets, and provider-declared secret fields
are encrypted with AES-256-GCM. Before configuring stored credentials or deploying,
set a stable `COURIER_CREDENTIALS_ENCRYPTION_KEY` (generate one with
`openssl rand -hex 32`) and back it up outside the database. Losing the key
makes stored credentials unrecoverable. After the updated schema is applied, run
`npm run courier:encrypt-credentials` once against the target database to
re-encrypt legacy plaintext credentials; the command is safe to rerun. Production
refuses to use legacy plaintext credentials, so complete this step before
cutting over. The encryption key is independent of the database and must not be
committed or shared with the browser.

**Permissions.** Explicit permission keys (`src/lib/permissions`) are enforced in
server actions, services, page loads and route handlers. Administrator-only keys
cannot be granted to a normal role. Store access is separate from role permissions.

## PostgreSQL tooling

`prisma.config.ts` configures Prisma's JavaScript schema engine with the same
`PrismaPg` adapter used by the application. `npm run db:migrate` explicitly
applies the checked-in PostgreSQL migration history; the application does not
change the schema during startup. `npm run db:reset` is deliberately separate
and destructive, guarded by an exact database-name confirmation.

## Testing

- `tests/unit` — money, dates, phone normalisation, permissions, order status
  matrix, pricing, courier adapters/capabilities, credential encryption, and the
  form-schema contract (cleared inputs arrive as null).
- `tests/integration` — real PostgreSQL, one test file per area: catalogue,
  inventory, purchases, orders, transfers/adjustments, payments, administration,
  courier and returns. `scripts/test-db.mjs` creates a missing test database or,
  after exact `TEST_DB_RESET_CONFIRM` confirmation, clears rows from an existing
  test database without dropping it, then synchronizes the Prisma schema.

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
