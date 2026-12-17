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

The standard local development setup runs PostgreSQL in Docker and Next.js on
the host. Start with a **new, empty PostgreSQL database**: the checked-in
baseline creates the current schema from scratch; it is not a data-transfer or
upgrade path for a database with an existing application schema or data.

```bash
cp .env.example .env
# Edit .env: set POSTGRES_PASSWORD, match DATABASE_URL to the POSTGRES_* values,
# and set BETTER_AUTH_SECRET plus the encryption keys before using integrations.
docker compose up -d db
npm ci
npm run db:migrate
npm run db:seed:dev
npm run dev                 # http://localhost:3000
```

Use a URL-safe PostgreSQL password (for example, generate one with
`openssl rand -hex 32`). The host-side `DATABASE_URL` must point at the published
PostgreSQL port and use the same database, user and password as `POSTGRES_DB`,
`POSTGRES_USER` and `POSTGRES_PASSWORD`. Keep real credentials in the local
`.env` or a secret manager; never commit them. `npm run db:migrate` creates the
named PostgreSQL database when it is missing, then applies the fresh schema. The
`DATABASE_URL` role must have `CREATEDB` and access to the PostgreSQL maintenance
database for this first step; on managed hosts, create the database through the
provider if the role cannot create databases. The command never drops an existing
database.

### Run modes

| PostgreSQL | Next.js | Example use |
| --- | --- | --- |
| Docker Compose | Host process | Local development (quickstart above) |
| Docker Compose (`db`) plus standalone Docker Redis | Host process | Local Next.js with Dockerized PostgreSQL and Redis (see Redis setup below) |
| Docker Compose | Docker development container | Local development with PostgreSQL, Next.js, and optional Redis containerized (see below) |
| Docker Compose | Docker production container | Production-style deployment with optional Redis (see below) |
| Docker Compose only | Not started | Run or inspect PostgreSQL without the app |
| Existing/local PostgreSQL | Host process | Run only Next.js against a database managed elsewhere |

**PostgreSQL only.** Set `POSTGRES_PASSWORD` in `.env`, then run
`docker compose -f compose.db.yaml up -d db`. This standalone Compose file starts
PostgreSQL 17, publishes the configured `POSTGRES_PORT` on
`POSTGRES_BIND_ADDRESS` (localhost by default), and does not require app secrets
or build/start the app. Run `docker compose -f compose.db.yaml stop db` to stop
it; the named `bms_postgres_data` volume persists. Do not use `down -v` unless
you intend to delete the database volume and its data.

**PostgreSQL and Next.js together in Docker, development.** Configure `.env` as
above, then use the development override. The one-off command installs the
locked dependencies, creates the schema and loads demo data before the app starts:

```bash
docker compose up -d db
docker compose -f compose.yaml -f compose.dev.yaml run --rm app-dev \
  sh -c 'npm ci && npm run db:migrate && npm run db:seed:dev'
docker compose -f compose.yaml -f compose.dev.yaml up -d app-dev
```

The Next.js development server is available at `http://localhost:3000`; source
changes are bind-mounted. This mode uses the same PostgreSQL service and named
data volume as the production Compose file.

**PostgreSQL and Next.js together in Docker, production.** Set `POSTGRES_PASSWORD`,
`BETTER_AUTH_SECRET`, the required encryption keys, and the production bootstrap
variables described under [Seeding](#seeding). Build and migrate before starting
the app; migrations and seeds are explicit commands and never run on app startup:

```bash
docker compose build app
docker compose up -d db
docker compose run --rm app npm run db:migrate
docker compose run --rm app npm run db:seed:prod  # first bootstrap; safe to rerun for role sync
docker compose up -d app
```

The container connects to PostgreSQL through the Compose service name `db`.
`APP_DATABASE_URL` is an optional override for a database reachable from inside
the app container; it must not use `localhost` to reach another container. The
app publishes port 3000 and stores uploaded files in the persistent
`bms_uploads` volume.

**Next.js only, development.** Use an already-running PostgreSQL server (local,
managed, or started with `docker compose up -d db`), set `DATABASE_URL` to a URL
reachable from the host, then run:

```bash
npm ci
npm run db:migrate
npm run db:seed:dev       # only for a fresh development database
npm run dev
```

**Next.js only, production without Docker.** Point `DATABASE_URL` at the
production PostgreSQL service and supply `NODE_ENV=production`, `BETTER_AUTH_SECRET`,
encryption keys, and the other runtime settings through the process manager or
secret store. For a new deployment, also configure `SEED_ADMIN_EMAIL`,
`SEED_ADMIN_NAME` and `SEED_ADMIN_PASSWORD` for the first administrator:

```bash
npm ci
npm run db:migrate
NODE_ENV=production npm run db:seed:prod  # first bootstrap
npm run build
npm run start
```

**No Docker, development.** Start PostgreSQL with your operating system's
service manager, set `DATABASE_URL` to that local PostgreSQL instance, then run
the same host commands shown above: `npm ci`, `npm run db:migrate`,
`npm run db:seed:dev`, and `npm run dev`. For the production seed, an existing
administrator password is never overwritten; the initial password must be at
least 12 characters, and the new user is required to change it after login.

### Optional Redis cache and query profiling

Redis is optional and `CACHE_ENABLED` defaults to `false`; the app starts and
serves directly from PostgreSQL without Redis. The first cache pilot covers
public Ecommerce product, category, and brand lists, plus public site config.
Product lists and safe exact product-lookup pointers use a 30-second base TTL;
site config uses 60 seconds plus a 30-second stale window; category and brand
lists use five minutes plus a 60-second stale window while one background
refresh runs. Phone-like identifiers and free-form search bypass the catalogue
cache, and search responses remain no-store. Product availability, in-stock
filters, carts, sessions, API-key authentication, idempotency, inventory ledgers,
and all mutation/transaction decisions remain PostgreSQL-backed. The order
*detail presentation aggregate* also has an optional 30-day Redis cache, described
below; PostgreSQL remains authoritative for all decisions. Conditional ETags are
available on read-only site, config, and catalogue GET responses, with private
revalidation so site-specific content is not stored by shared caches. Cache
errors fail open to PostgreSQL; after Redis failures, reconnect attempts are
suppressed for `CACHE_FAILURE_COOLDOWN_MS` (5 seconds by default). Catalogue and
config writes advance their generations only after commit; the order cache uses a
transactional PostgreSQL outbox plus generation checks for revalidation.

#### Order-detail cache contract

The cached canonical object is the detail-page read model, not a source of truth
for operations. Its keys are namespaced by `CACHE_PREFIX` and versioned:

```text
<CACHE_PREFIX>:{order-detail-v1}:data:<orderId>
<CACHE_PREFIX>:{order-detail-v1}:lookup:id:<HMAC(orderId)>
<CACHE_PREFIX>:{order-detail-v1}:lookup:code:<HMAC(normalizedCode)>
<CACHE_PREFIX>:{order-detail-v1}:lookup:phone:<HMAC(normalizedPhone)>          # Redis Set of order IDs
<CACHE_PREFIX>:{order-detail-v1}:lookup:consignment:<HMAC(provider + ID)>     # Redis Set of order IDs
<CACHE_PREFIX>:{order-detail-v1}:fence:<orderId>
```

Phone input is normalized with the existing Bangladesh-phone normalizer;
provider names are lower-cased and consignment IDs trimmed. HMAC keys are
space-separated by lookup type and derived from `BETTER_AUTH_SECRET`, so raw
phone/consignment values are not present in Redis keys. Order-code and ID indexes
are pointers; phone and consignment indexes are Sets and do not assume phone
uniqueness. The phone and consignment APIs return **candidate IDs only**. A caller
must reload and validate them from PostgreSQL; existing order search still queries
PostgreSQL for complete, scoped results.

The payload includes order and line snapshots, the minimal current customer and
store projection, consignment details, status/delivery history (up to 250 rows
each), returns/refunds/exchange links (up to 250 each), active payment
associations, and courier/Ecommerce tracking summaries (up to 100 each). Generic
audit `beforeData`/`afterData` remains a bounded live PostgreSQL read (up to 250)
so sensitive audit snapshots are not copied to Redis. Courier request/response
bodies, webhook/Ecommerce/payment payloads, raw tracking errors and leases,
credentials/secrets, password hashes, customer master addresses/email/notes, and
inventory balances are excluded. `ORDER_CACHE_MAX_ENTRY_BYTES` bounds the cached
object size (2 MiB default).

A successful PostgreSQL-backed cache refresh writes the canonical object and all
related indexes atomically with a 30-day TTL. An ordinary hit does **not** extend
the TTL; expiry causes a PostgreSQL reload and a new TTL only after a successful
cache write. The detail read checks the durable PostgreSQL order-cache generation
before accepting a hit. That small generation lookup prevents a pending Redis
invalidation from serving an older aggregate, while avoiding the full joined
history read on a hit. No cached value is used for authorization, editability,
inventory/reservation, price, refund, settlement, payment reconciliation, or
other workflow/financial decisions.

A new auxiliary PostgreSQL `OrderCacheOutbox` table has no foreign key to Order,
so deletion tombstones and hashed reverse-index references survive. Database
triggers enqueue/increment generations in the same transaction for order/line
writes, status and delivery history, courier bookings/webhooks, returns/refunds,
exchange links on both sides, payment associations and all orders attached to a
reconciled courier payment, included customer/store changes, and Ecommerce order
and tracking rows. The outbox consumer claims rows with leases and
`FOR UPDATE SKIP LOCKED`, then uses idempotent Redis Lua scripts to update/remove
related keys atomically. Generations fence stale concurrent refreshes; duplicate
outbox delivery is safe. `withTransaction` attempts a post-commit drain, a
background worker polls every `ORDER_CACHE_OUTBOX_INTERVAL_MS` (5 seconds by
default), and order-detail reads also drain a small batch. Failed Redis writes
leave the outbox pending with bounded exponential retry; Redis-disabled,
misconfigured, or unavailable requests continue from PostgreSQL without failing
the business transaction. Re-enabling Redis resumes pending invalidations.

#### Run Next.js, PostgreSQL, and Redis together in Docker Compose

The main `compose.yaml` defines Redis from the official `redis:7-alpine` image
under the opt-in `cache` profile. This keeps the default stack lightweight;
start the profile when you want the app container to use the cache. First create
a URL-safe Redis password (hex is safe to place in a Redis URL):

```bash
openssl rand -hex 32
```

Put the same generated value in the local, untracked `.env` file and enable the
cache. Leave `COMPOSE_REDIS_URL` blank to use Docker's internal service DNS:

```dotenv
CACHE_ENABLED="true"
REDIS_PASSWORD="<generated-hex-secret>"
COMPOSE_REDIS_URL=""
REDIS_MAXMEMORY="256mb"
CACHE_METRICS_LOGGING="true"
```

For a **production container** deployment, build and migrate before bringing up
the app. Redis, PostgreSQL, and Next.js share the Compose network; the app uses
`redis` as the Redis hostname and `db` as the PostgreSQL hostname:

```bash
docker compose --profile cache build app
docker compose --profile cache up -d db redis
docker compose --profile cache run --rm app npm run db:migrate
docker compose --profile cache run --rm app npm run db:seed:prod  # first bootstrap only
docker compose --profile cache up -d db redis app
```

For **containerized development**, run the one-time schema/demo bootstrap and
start all three services with the development override:

```bash
docker compose --profile cache -f compose.yaml -f compose.dev.yaml run --rm app-dev \
  sh -c 'npm ci && npm run db:migrate && npm run db:seed:dev'
docker compose --profile cache -f compose.yaml -f compose.dev.yaml up -d db redis app-dev
```

The Redis service requires `REDIS_PASSWORD`, has a healthcheck, uses a 256 MB
`allkeys-lru` limit by default, and disables RDB/AOF persistence. It has no
published host port or data volume and is reachable only on the internal
app/cache network. The app deliberately does **not** depend on Redis health or
startup: if Redis is stopped or misconfigured, cache operations fail open to
PostgreSQL. To disable caching, set `CACHE_ENABLED="false"` and restart the app.

`REDIS_URL` is for a Next.js process running on the **host**. The containerized
app instead gets `REDIS_URL` from `COMPOSE_REDIS_URL`, which defaults to
`redis://:<password>@redis:6379/0`; do not point a container at `localhost` to
reach Redis in another container. Set `COMPOSE_REDIS_URL` only when the app
container needs a different reachable Redis endpoint.

#### Run Redis in Docker separately (host-run Next.js)

You can also run only Redis in Docker while running Next.js on the host. The
standalone `compose.redis.yaml` publishes Redis on loopback only, so the host
app can reach it at `127.0.0.1` without exposing it to the network. Set the
password to the same URL-safe generated value used by Redis, and configure the
host-side URL explicitly in `.env`:

```dotenv
CACHE_ENABLED="true"
REDIS_PASSWORD="<generated-hex-secret>"
REDIS_URL="redis://:<generated-hex-secret>@127.0.0.1:6379/0"
REDIS_BIND_ADDRESS="127.0.0.1"
REDIS_PORT="6379"
```

Start Redis and PostgreSQL, then start Next.js on the host as usual:

```bash
docker compose -f compose.redis.yaml up -d redis
docker compose -f compose.db.yaml up -d db
npm ci
npm run db:migrate
npm run db:seed:dev
npm run dev
```

The standalone Redis container requires the password, uses the same bounded
memory/LRU settings, and has no persistence or data volume because Redis holds
only disposable cache entries. `REDIS_BIND_ADDRESS` and `REDIS_PORT` change the
host-side bind address and port if needed; keep the bind on loopback unless you
have a deliberate, secured remote-access design. Check it with
`docker compose -f compose.redis.yaml ps` or
`docker compose -f compose.redis.yaml logs -f redis`, and stop it with
`docker compose -f compose.redis.yaml stop redis`. Use the combined Compose
profile above instead when Next.js is also containerized, so all containers use
the private service network.

For either Docker mode, Redis is optional and PostgreSQL remains authoritative.
Without Redis, or with `CACHE_ENABLED="false"`, the app continues with direct
PostgreSQL reads.

To measure the current baseline, first run with `CACHE_ENABLED="false"`, enable
Prisma query/runtime profiling, then exercise representative pages and API
routes with realistic data:

```dotenv
DATABASE_QUERY_PROFILING="true"
DATABASE_SLOW_QUERY_MS="100"
DATABASE_QUERY_PROFILE_INTERVAL_MS="60000"
```

The server emits `[db-slow-query]` for queries over the threshold and periodic
`[db-query-profile]` summaries ranked by total query time, with call count,
average, p95 and max durations plus low-cardinality Ecommerce API runtime
aggregates. SQL literals and bound parameters are redacted; raw query parameters,
phone numbers, tokens and request URLs are never logged. Set
`CACHE_METRICS_LOGGING="true"` to emit interval hit/miss/stale-serve,
background-refresh, bypass, backend-error, write and invalidation counters.
Compare the same workload with caching enabled before expanding cache coverage.
Use the normalized SQL shape to locate the query in source, then inspect its plan
on a representative PostgreSQL database with `EXPLAIN (ANALYZE, BUFFERS)`. No
index migration is included until those read plans and corresponding write-cost
measurements justify one; this sandbox has no running PostgreSQL service, so
measurement-led index selection remains a deployment-side step.

### Seeding

- **Development:** `npm run db:seed:dev` synchronizes the current permission
  catalogue and roles, creates demo stores, sample catalogue and opening stock,
  and creates demo accounts if they do not already exist. It is disabled when
  `NODE_ENV=production`. Fresh demo accounts are
  `admin@bms.local` / `Admin@12345` and `staff@bms.local` / `Staff@12345`;
  these credentials are for development only. Re-running the seed does not
  reset an existing user's password.
- **Production:** `npm run db:seed:prod` synchronizes roles and permissions and
  bootstraps a store plus the first administrator. Set `NODE_ENV=production` and
  `SEED_ADMIN_EMAIL` for each run. On first creation only, also set
  `SEED_ADMIN_NAME` and a strong `SEED_ADMIN_PASSWORD` (at least 12 characters).
  `SEED_ADMIN_USERNAME`, `SEED_STORE_NAME` and `SEED_STORE_CODE` are optional.
  The command does not create demo users, products or opening stock; rerunning
  with the same administrator email only synchronizes roles and permissions and
  never changes the administrator's password. The initial administrator must
  change the password at sign-in.

### Scripts

| Script | What it does |
| --- | --- |
| `npm run dev` / `build` / `start` | Next.js development, production build and production server |
| `npm run lint` | ESLint (reports warnings without failing) |
| `npm run typecheck` | `tsc --noEmit` |
| `npm test` | Vitest (unit + integration) |
| `npm run test:unit` | Unit tests only |
| `npm run test:integration` | Prepares a PostgreSQL test database without dropping the database; an existing test database's `public` schema is reset and migrated only when `TEST_DB_RESET_CONFIRM` exactly matches its name. Obtain explicit operator/user authorization for the exact target and reset scope first; the variable is only a script guard. |
| `npm run test:e2e` | End-to-end smoke against a running server (`--base` to point elsewhere) |
| `npm run db:migrate` | Creates the missing PostgreSQL database if needed (role needs `CREATEDB`), applies the checked-in migrations and verifies the inventory policy constraint |
| `RESET_DATABASE_NAME=<name> npm run db:reset` | Development-only destructive data reset; preserves schema and migration history, synchronizes schema and runs the development seed |
| `npm run db:generate` | Generates the Prisma client without connecting to a database; uses a local PostgreSQL placeholder when `DATABASE_URL` is unset |
| `npm run db:seed:dev` | Re-runnable development/demo seed; refuses `NODE_ENV=production` |
| `npm run db:seed:prod` | Production bootstrap seed for roles, store and first administrator |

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

Before deployment, configure `ECOMMERCE_CREDENTIALS_ENCRYPTION_KEY` (32-byte hex/base64) and `ECOMMERCE_CRON_SECRET`, apply the fresh PostgreSQL schema with `npm run db:migrate`, then use `npm run db:seed:dev` for demo development data or `npm run db:seed:prod` for the production administrator and permission bootstrap. For browser storefronts, add exact origins to `API_CORS_ORIGINS`; CORS is not authentication, and the site API key must not be embedded in public browser code. The Ecommerce encryption key is separate from the courier key; losing it makes stored webhook and tracking-provider secrets unrecoverable. Currency conversion and payment-provider capture/refund are not implemented. COD is the only supported payment method, and shipping uses configured Bangladesh district rates plus an optional free-shipping threshold.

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
automatic location recommendation. Manual rack-out remains available for
staff-selected source racks and quantities; each action validates current rack
and pending-work versions. Rack transfers stage net moves between two racks in
one store, preserve staged moves while searching or paging, and validate all
stock snapshots before one atomic save.

**Ready Parcel** replaces the former read-only Rack Suggestion page. It creates
one persistent, resumable batch per selected store from a stable ordered snapshot
of eligible Ready-to-dispatch orders. Each order is one parcel. The shared rack
picker chooses positive stock by lowest current quantity, then rack number, and
batch suggestions subtract allocations already marked Packaged. Packaging and
skip decisions, navigation, pause/resume, actor timestamps, and frozen rack picks
are persisted server-side. Unchecking or skipping keeps a saved pick until an
explicit reset releases it and calculates a new suggestion from current stock.
Skips make no inventory movement and leave the order Ready to dispatch.
Confirmation locks and revalidates the batch, orders, rack stock, and pending
work, then atomically writes `Booked → Outgoing transit` movements, removes the
matching stock from racks, and marks orders **Packaged**. Packaged is not yet
courier-dispatched: delivery outcomes remain unavailable until the handoff. A
later courier dispatch records the handoff without posting those inventory
movements a second time. Completed batches retain an immutable historical
snapshot; discard requires explicit confirmation and applies no stock changes.

Rack management, rack-in, rack-out, rack transfer, rack stock viewing, and Ready
Parcel capabilities are separate permissions. `inventory.racks.manage`,
`inventory.racks.in`, `inventory.racks.out`, `inventory.racks.transfer`, and
`inventory.racks.view` control rack operations. The batch workflow uses
`inventory.ready_parcel.view`, `.start`, `.update`, `.confirm`, and `.discard`;
confirmation also requires rack-out permission. The Store Manager role receives
these non-administrator permissions by default. Mutations are store-locked,
idempotent, and use optimistic versions to provide clear stale-data feedback.
Ordinary inventory movements can post without an existing rack or enough
assigned rack stock; any rack-in/out delta is retained as pending work. Ready
Parcel confirmation is stricter by design: it revalidates the frozen rack picks,
rack balances, and pending tasks before committing package-time rack-out and the
inventory movement atomically.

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

**Order, courier, returns, and exchange workflow.** The order status is normally
derived from line quantities (§5): when every line holds one status the order is
that status, with Ready Parcel's order-only **Packaged** state as the explicit
pre-handoff exception. Specific combinations (Delivered + Return processing →
PD processing, Delivered + Exchanged → Partially exchanged, and so on) are
checked before the generic `MIXED`.

Before dispatch, the pre-dispatch statuses — Pending, Confirmed, Pre-order, On
hold and Cancelled — move with the **whole order** (§3), never one line at a time;
`READY_TO_DISPATCH` is produced only by a successful courier booking, and a booked
order can never go back to Pending or Confirmed. Ready Parcel adds the order-only
**Packaged** state after rack picks have been confirmed: its inventory has already
moved to `Outgoing transit`, but the courier handoff has not yet been recorded.
Dispatch is an order-level action from either Ready to dispatch or Packaged. The
ordinary path stamps **every line** `DISPATCHED` and moves units from the `Booked`
bucket to `Outgoing transit`; the Packaged path only records the handoff,
avoiding a second inventory movement (§3.3, §7). Delivery/return outcomes are
unavailable until that handoff.
From then on the line matrix takes over and each line reports the courier's
outcome — Delivered, Return processing, and through them the return, exchange,
damage and loss dispositions. Terminal statuses have no ordinary edge; a
correction is an authorized reversal that restores the previous status and
reverses its movement. Cancelled may be reopened to an eligible pre-dispatch
status before dispatch; Packaged orders cannot be cancelled or reopened this way.
A paused booked order resumes to Ready to dispatch when its stock is available
again. Bulk status actions cannot skip that workflow or dispatch orders with
ambiguous line states.

Permanent deletion is narrower than cancellation. A cancelled order may be removed only if it has no money, courier consignment, return/exchange history, or inventory movements. The inventory ledger is append-only: when reservations or other stock changes have been posted, the order remains cancelled so its typed movement references and audit evidence are retained. This reconciles the deletion action with the irreversible-ledger invariant; deleting a cancelled order never deletes or detaches ledger history.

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

**Current PostgreSQL baseline.** `prisma/migrations/20261213160000_postgresql_current_baseline/migration.sql` creates the complete schema from `prisma/schema.prisma`, including all current enums and models, millisecond-precision `timestamptz`, indexes, foreign keys, and the typed movement-line CHECK. It is a bootstrap for a new, empty PostgreSQL database, not a data-transfer migration or a migration to apply over an existing application schema. Run `npm run db:migrate` to create the schema and verify the database-only inventory invariant. Then run `npm run db:seed:dev` to create demo stores, accounts, sample catalogue and opening stock, or `npm run db:seed:prod` for the production roles, store and first administrator.

`npm run db:reset` is a destructive development-only data reset: it clears application tables but preserves the database and migration history, synchronizes the current Prisma schema, and runs the development seed. It requires `RESET_DATABASE_NAME` to exactly match the configured target. Non-local targets additionally require `ALLOW_REMOTE_DATABASE_RESET=YES`; test database names require `ALLOW_TEST_DATABASE_RESET=YES`. It refuses to run when `NODE_ENV=production`; never use it against production business data.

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
are encrypted with AES-256-GCM. Before entering stored credentials or deploying,
set a stable `COURIER_CREDENTIALS_ENCRYPTION_KEY` (generate one with
`openssl rand -hex 32`) and back it up outside the database. Losing the key
makes stored credentials unrecoverable. Configure the key before saving
credentials; the application rejects stored secret values that are not
encrypted. The key is independent of the database and must not be committed or
shared with the browser.

**Permissions.** Explicit permission keys (`src/lib/permissions`) are enforced in
server actions, services, page loads and route handlers. Administrator-only keys
cannot be granted to a normal role. Store access is separate from role permissions.

## PostgreSQL tooling

`prisma.config.ts` uses Prisma's JavaScript Schema Engine with the PostgreSQL
`PrismaPg` adapter for CLI schema operations; runtime queries use the same
adapter. `npm run db:migrate` explicitly ensures the target database exists,
applies the fresh-database baseline, and verifies the database-only inventory
constraint.
The application does not change the schema during startup. `npm run db:reset` is
separate and destructive, guarded by an exact database-name confirmation and
disabled in production.

## Testing

- `tests/unit` — money, dates, phone normalisation, permissions, order status
  matrix, pricing, courier adapters/capabilities, credential encryption, and the
  form-schema contract (cleared inputs arrive as null).
- `tests/integration` — real PostgreSQL, one test file per area: catalogue,
  inventory, purchases, orders, transfers/adjustments, payments, administration,
  courier and returns. `scripts/test-db.mjs` creates a missing test database or,
  after an explicitly authorized target plus exact `TEST_DB_RESET_CONFIRM`, drops
  and recreates only the existing test database's `public` schema, applies
  checked-in migrations, and re-verifies the database-only inventory constraint.
  The environment variable is a script guard, not authorization; it never drops
  the database itself.

Concurrency is covered by racing the same operation (concurrent sales, double
dispatch, two simultaneous courier bookings, duplicate webhook deliveries) and
asserting the invariant rather than a particular interleaving.

Integration test factories delete child rows first and use unique fixtures. The
setup script can reset a configured test database's entire `public` schema, so
run it only against an explicitly authorized disposable target; exact-name
confirmation alone is not approval. Never point it at a shared or business DB.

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
