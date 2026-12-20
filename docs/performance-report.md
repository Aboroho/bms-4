# BMS-4 performance audit and optimisation

Branch `arena/fd86352e-bms-4`. Baseline commit for every before/after number in
this report: `f7ed0ed` (the baseline tree used for all measurements; it includes
the feature-module refactor, money model, payment batches and courier payment
reconciliation).

Environment used for all measurements: PostgreSQL 16.2 running in the sandbox,
same host as the Node process (unix socket), Prisma 6.19.3 with the `pg` driver
adapter, Node 22. Absolute times are therefore *lower bound* values — a remote
database adds network latency per round trip, which is exactly why the query
counts below matter more than the milliseconds.

Nothing in this work changed a business rule. The inventory ledger, order
lifecycle, courier-status/settlement split, permission and store scoping,
Decimal money model and migration history are untouched.

---

## A. Executive summary

The audit covered every feature module's database access (auth, catalogue,
customers, suppliers, orders, inventory, purchases, transfers/adjustments,
racks/Ready Parcel, returns/exchanges, courier, payments/reconciliation,
in-store payments, payment batches, accounting batches, financials, reports,
expenses, notifications, search, POS, ecommerce and settings). The verified
problems were all of the same two kinds:

1. **Work in Node that belongs in PostgreSQL** — loading every matching row to
   total it, sorting/paging a full result in memory, or re-reading an order to
   derive a value the page already had.
2. **Unbounded or duplicated reads** — per-store availability loops, a
   per-order existence check that re-scanned an indexed column once per order,
   a CTE that PostgreSQL inlined into a quadratic nested loop, and a second
   identical provider-configuration read on the order detail page.

Implemented and measured (stress dataset: 20,000 orders, 40,000 lines, 80,000
movements, 3,200 courier payments, 2 stores):

| Hot path | Before | After | Change |
| --- | --- | --- | --- |
| Pre-order availability classification (`EXPLAIN ANALYZE`) | 1,361 ms | 22 ms | one grouped pass over pre-order lines instead of two correlated `EXISTS` per order |
| Courier payment totals (`EXPLAIN ANALYZE`) | 1,772 ms | 9.7 ms | per-payment lateral aggregate instead of an inlined CTE joined quadratically |
| Sales report by date / channel / product | every line in the range loaded into Node | one `GROUP BY` in SQL | memory flat in the result size |
| Customer list revenue | one query per customer page chunk (Prisma `groupBy` over `OrderCollectable` per id set) | one `GROUP BY SUM` per page | fewer round trips, Decimal preserved |
| Overview headline counts | 3 `COUNT` queries | 1 aggregate with `FILTER` | 3 → 1 |
| Store availability for N stores | 1 query **per store** | 1 query for all stores | N → 1 |
| Order detail | duplicate courier-config read + order re-read for pre-order availability | one read each, joined into the existing parallel batch | −2 round trips per detail view |

Query round-trip budgets now enforced by `tests/perf` (seeded 120-order
dataset): order list page **15** queries (constant per page, not per row),
status counts **1**, courier payment list **7**, customer list **6**, batched
availability **1**.

---

## B. Query optimisation

### B.1 Orders

* **List page** (`features/orders/application/queries/order-list.ts`)
  * Pre-order availability is classified in SQL. The first implementation used
    a `LEFT JOIN` against `InventoryBalance` inside a correlated `EXISTS`; the
    planner scanned a store's balances for every line (50 ms at 400 pre-orders,
    752 ms at 2,000). The final implementation groups the order's lines once
    (`bool_or` for "has a live line" and "any line is short") and looks up each
    balance through the `(stockItemId, bucket, storeId)` unique index —
    22 ms at 2,000 pre-orders.
  * The expensive filter set is resolved once (`prepareOrderListScope`) and
    shared by the page rows and the status chips, so the pre-order/exchange
    predicates are not executed twice per render.
  * Ordering now has a stable tie-breaker (`createdAt desc, id desc`); two
    orders created in the same millisecond can no longer repeat or vanish
    across pages.
  * Availability after the page loads is one batched read for every store on
    the page instead of one read per store.
* **Order detail** (`order-detail-page.ts`, `order-detail.ts`)
  * `courierConfigurationSummary()` was awaited twice (booking options and the
    consignment provider label). It is now read once and reused.
  * Pre-order shortages are computed from the already-loaded cached order and
    one batched balance read (`stockShortagesForLines`) instead of re-reading
    the order, its lines and its balance.
  * Return/exchange context, catalogue options and availability are still
    fetched with `Promise.all` so independent reads overlap.
* **Cache/outbox** (`order-cache.ts`)
  * Read paths drain the invalidation outbox through
    `processOrderCacheOutboxThrottled(25)`, gated by
    `ORDER_CACHE_OUTBOX_OPPORTUNISTIC_MS` (default 500 ms, clamped 0–5000).
    Previously every read path attempted a full drain, so a page with several
    cached reads issued several outbox queries.
  * The drain records `order-cache/outbox-drain` runtime time and an
    `outbox invalidations` measurement on the request profile.

### B.2 Customers

* `listCustomers` now aggregates revenue with one `$queryRaw` `GROUP BY SUM`
  over `OrderCollectable` for the visible customer ids (revenue-eligible
  statuses only), instead of a Prisma per-id aggregate. Money stays a
  `Prisma.Decimal` from SQL to the row; the only test change was an assertion
  that compared a Decimal to a JS number.
* Phone-sharing detection (spec 6.1 / BP-28) and last-order date are unchanged.

### B.3 Payments and reconciliation

* `listCourierPayments` computes row totals, unallocated amounts and return
  charges over the **complete filtered set** in SQL. Unallocated money keeps the
  per-payment contract `max(received − included matches, 0)` before summing.
* The summary used a CTE that PostgreSQL inlined and re-evaluated per payment;
  `EXPLAIN ANALYZE` showed 2,405,721 join-filter comparisons. A `LEFT JOIN
  LATERAL` aggregate per payment (on the existing
  `OrderPaymentAssociation_courierPaymentId_idx`) brings the same query to
  9.7 ms at stress scale.
* `paymentQuickCounts()` returns the five filter chips from a single aggregate
  pass.
* Active/included association semantics, API-vs-local amount preference and the
  discrepancy filter are unchanged; `tests/integration/payments.test.ts` and the
  reconciliation suite pass.

### B.4 Catalogue and ecommerce

* Public catalogue in-stock filtering is a relational `EXISTS` over the site's
  associated active stores. The previous version built an id list from balances
  and passed it to `stockItems.some.id.in`, which grows without bound.
* Price sorting, pagination and the total are computed in SQL
  (`MIN(COALESCE(discountPrice, sellingPrice))`, `ORDER BY price dir, title, id`,
  `LIMIT/OFFSET`). Node never materialises the unsorted catalogue. The SQL
  predicate mirrors site isolation (publish overrides and catalogue mode),
  category, brand, featured, price range, escaped `ILIKE` search and stock.
* The integration suite plus a new report-parity test cover the aggregate
  rewrites; catalogue visibility/order behaviour is unchanged (ecommerce policy
  guard passes).

### B.5 Inventory, racks and availability

* `getAvailabilityForStores(storeIds, stockItemIds)` reads all requested
  stores' buckets in one query and returns a `get(storeId, stockItemId)` lookup.
  `getAvailability(storeId, ids)` now delegates to it, so every existing caller
  keeps its behaviour while multi-store call sites (product detail, catalogue
  API, inventory movement page, order list, search) stop issuing one query per
  store.
* The read is never an authorisation: stock-changing commands still revalidate
  balances and versions inside their own transaction.
* Rack list, rack stock, pending tasks and transfers already use bounded
  SQL-backed pagination; no N+1 was found there.

### B.6 Reports and exports

* `salesByDate`, `salesByChannel` and `salesByProduct` now aggregate in SQL
  (period `to_char(... AT TIME ZONE 'Asia/Dhaka')`, `COUNT(DISTINCT order)`,
  units, gross, discounts, realised net). Realised net keeps the policy: only
  `DELIVERED` / `EXCHANGED` lines with a positive quantity.
* A new integration test recomputes the same figures line by line and asserts
  exact Decimal equality for gross, discounts, units, net, channel average and
  product rows, plus store isolation.
* Exports above 5,000 rows are already handed to the background export queue
  (`enqueueExport`), so a large report never builds inside the request; the
  synchronous path is bounded to that limit.
* Profit-and-loss totals still come from `computeOrderFinancials()`; no report
  duplicates the financial formulas.

### B.7 Overview

* The three headline counts (active orders, ready to dispatch, awaiting
  settlement) share one base scope and are now one `COUNT(*) FILTER (...)` pass
  over `Order`, scoped to the caller's stores. Recent orders and the other
  panels remain parallel and unchanged.
* The whole page is measured from the permission check to the last panel with
  `recordRequestMeasurement('overview request', …)`.

---

## C. Database

### C.1 Plans

Plans were captured with `EXPLAIN (ANALYZE, BUFFERS)` on the deterministic seed
(`scripts/perf/explain.mjs`). Representative findings:

* Order list page: `Index Scan using "Order_storeId_status_idx"` + top-N
  heapsort, 3–9 ms at 20k orders. A composite `("storeId", "createdAt" DESC)`
  index was created on the disposable database and measured: 0.075 ms → 0.040 ms
  for the page. **Not added** — the existing `Order_createdAt_idx` already gives
  a bounded index scan, so the benefit did not justify another write-path index.
* Pre-order classification and payment totals were **plan** problems, not index
  problems: both are fixed by the rewrites in B.1/B.3, no new index.
* Phone search: exact phone lookups already use `Order_customerPhone_idx` and
  the unique customer/code indexes. Substring customer search remains a
  sequential scan (2.6 ms for 2,000 customers). `pg_trgm` is **not available**
  in the bundled PostgreSQL build used here, so no trigram index could be
  evaluated; adding one stays a documented option for a database that ships the
  extension.
* No index was added in this pass, therefore no new migration was created. The
  migration history is unchanged (10 migrations, baseline untouched).

### C.2 Connections, pool and transactions

* `src/lib/db.ts` creates an explicit `pg.Pool` with a Prisma adapter and
  exposes `getDbPoolStats()` (active / idle / waiting / timeouts). Knobs:
  `DATABASE_POOL_SIZE` (10), `DATABASE_CONNECT_TIMEOUT_MS`, `DATABASE_IDLE_TIMEOUT_MS`,
  `DATABASE_STATEMENT_TIMEOUT_MS`, `DATABASE_QUERY_TIMEOUT_MS`,
  `DATABASE_IDLE_TX_TIMEOUT_MS`, `DATABASE_SCHEMA`.
* Interactive transactions (`withTransaction`) keep `ReadCommitted`, 10 s
  `maxWait`, 30 s timeout, three attempts and deadlock retry. No external calls
  run inside a transaction.
* Pool saturation under concurrent browser sessions was **not load-tested** in
  this environment (see F).

### C.3 Cache and outbox

* Redis cache service with keys, metrics and domain invalidation was kept.
* Post-commit outbox processing is capped by `CACHE_POST_COMMIT_DRAIN`
  (default 25, clamped 0–250) instead of a fixed 100, so a committed write does
  not pay for a large drain; the opportunistic read-path drain is throttled as
  described in B.1. Invalidation failures never fail the committed write.
* Cache-time recording is available through `recordCacheTime` and appears on
  request profiles.
* Redis-on vs Redis-off comparison on the same dataset was **not re-run** in
  this pass (F); the profiler supports it via the existing cache metrics.

### C.4 Profiler

`src/lib/db-query-profiler.ts` now reports per query shape: calls, total,
average, p50/p95/p99, max, slow count, all keyed by a redacted SQL shape (no
bind parameters, literals, dollar-quoted text or comments). Request profiles
record total time, query count, DB time, slow count, cache time and bounded
numeric measurements. Logging stays behind `DATABASE_QUERY_PROFILING`,
`DATABASE_SLOW_QUERY_MS`, `DATABASE_SLOW_REQUEST_MS`, `REQUEST_PROFILE_LOGGING`.

---

## D. Frontend

* **Product picker** (`use-order-product-picker.ts`): the search is debounced
  (220 ms) and cancels stale responses. A filter change used to reset the page
  in an effect, which produced a second identical search for page 1; paging is
  now adjusted during render (React's documented pattern), so one filter change
  produces one request. Availability is fetched once per changed stock-item id
  set, not per quantity edit.
* **Order submission** (`use-order-submission.ts`): the `save-print` path
  refreshed the create page and then immediately replaced it with the print
  route; the refresh was removed because the navigation makes it unobservable.
  The `push` + `refresh` pairs used after saving an order were kept: they ensure
  a cached order detail/list is not served stale, and removing them could not be
  proven safe.
* **Rendering**: no rerender regressions were introduced. React Profiler traces
  for dashboard/list/detail/picker were **not captured** in this environment,
  so no rerender claim is made (F).
* **Virtualisation** was not added anywhere: no audited table exceeded the DOM
  sizes where virtualisation pays for itself, and adding it would change
  keyboard/mobile behaviour without evidence.
* Accessibility, keyboard navigation and responsive layout were untouched.

---

## E. Regression

Commands actually run on this branch, with results:

| Command | Result |
| --- | --- |
| `rm -rf .next/types && npx tsc --noEmit -p tsconfig.json` | pass, 0 errors |
| `npx eslint .` | pass, 0 errors / 9 pre-existing `<img>` warnings |
| `npx vitest run tests/unit` | pass, 61 files / 411 tests (1 skipped) |
| `npx vitest run --config vitest.ui.config.mts` | pass, 24 files / 90 tests |
| `npx vitest run --config vitest.integration.config.ts` (PostgreSQL 16.2) | pass, 21 files / 394 tests |
| `npx vitest run --config vitest.perf.config.ts` (disposable DB) | pass, 5 budget tests |
| `node scripts/check-architecture.mjs` | pass, 674 files / 21 features |
| `npm run verify:ecommerce-policy` | pass, 5 pinned policy files |
| `DATABASE_URL=… npm run build` | pass |
| `node scripts/perf/seed.mjs stress` + `node scripts/perf/explain.mjs` | pass, plans captured |

Behaviour comparisons kept in the suites (no rule changes):

* Ordering, counts, pre-order classification and store scoping: order,
  pending-order and dispatch integration tests; the order list keeps a stable
  tie-breaker.
* Customer revenue and last order date: customers suite, now asserting the
  Decimal value.
* Payment totals, unallocated amounts and discrepancies: payments and
  courier-payment-reconciliation suites.
* Balances, availability and ledger movement counts: inventory, racks and
  transfers/adjustments suites; `getAvailability` delegates to the batched read
  and all availability-consuming tests pass.
* Report financials: new SQL-vs-line-by-line parity test plus the existing P&L
  suite (`computeOrderFinancials()` authority unchanged).
* Catalogue visibility and order: catalogue/ecommerce suites and the policy
  guard.
* Auth boundaries and store isolation: api-auth/api-scope/admin suites; the new
  report parity test also asserts that another store sees zero.

Exact Decimal comparison is used for money assertions (string or Decimal
`toFixed(2)`), not floating point.

**Not run in this pass:** Playwright E2E (desktop and mobile), Web Vitals/CLS
and waterfall capture, duplicate-request capture, concurrency/pool load test,
Redis-on/off comparison, React Profiler traces. These are required by Stage 11
before the frontend section can be called complete; they need the browser
toolchain and a booted app, which this sandbox did not run in this pass.

---

## F. Known limitations

1. **Absolute timings are local-socket numbers.** Treat them as relative
   indicators; the enforced budgets are query counts, not milliseconds.
2. **Order list issues 15 queries per page** because Prisma's default query
   strategy loads each selected relation separately. The count is constant in
   the number of rows (no N+1), but a join strategy would need the
   `relationJoins` preview feature and schema regeneration; that was not enabled.
3. **Offset pagination** (`skip/take`) is still used for order/customer/payment
   lists. Deep pages remain linear in the offset; a cursor pagination would
   change the URL/UI contract and was left as a follow-up.
4. **`pg_trgm` is unavailable** in the bundled PostgreSQL build, so substring
   search indexes could not be evaluated; the current substring search is a
   bounded sequential scan on 2,000 customers (2.6 ms) but will grow.
5. **No new indexes were added**, because no captured plan justified one. The
   composite order-list index measured a 0.035 ms improvement on the seed and
   was deliberately rejected.
6. **Browser performance was not measured** (E2E, Web Vitals, CLS, duplicate
   requests). The performance suite covers server-side query budgets only.
7. **Concurrency/pool saturation** was not load-tested; `getDbPoolStats()` and
   the timeout knobs exist for that test, and the scheduled CI job runs the
   scaled suite but does not yet drive concurrent sessions.
8. **Redis cache on/off comparison** was not repeated on an identical dataset.
9. **Reports that remain row-oriented** (`salesLines` based drilldowns) still
   load the filtered lines; only the aggregate reports were converted. The
   export path caps synchronous work at 5,000 rows and queues the rest.
10. The E2E suite's known mobile courier flake was not addressed here (it is a
    test-environment issue, unchanged by this work).
