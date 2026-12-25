# Task 7 — Database query and application performance optimisation

Branch `arena/fd86352e-bms-4`, branched from `d854279`. This report covers the
Task 7 optimisation round: a benchmark-driven audit of the hot read paths,
followed by targeted query/projection/laziness changes (§5A–§5I), a closing
audit pass (§6), and full-suite verification. It complements the earlier
round documented in `docs/performance-report.md`.

## Method

- Harness: `scripts/audit/benchmark.bench.ts` (run via
  `vitest.bench.config.mts`), volume seeder
  `scripts/audit/seed-benchmark-volume.mjs`. Every operation is measured
  through the request profiler (`src/lib/db-query-profiler.ts`) with caching
  disabled, so counts are uncached database round trips.
- Benchmark database (`bms_perf_audit`): 3 stores, 403 products, 814 stock
  items, 5,565 balances, 40,042 movements, 1,202 customers, 6,000 orders,
  12,000 order lines, 25,000 activity rows, 600 conversations, 12,300 messages.
- Query count (and, where relevant, returned-row volume) is the primary
  metric: the profiler's DB milliseconds are noisy on small queries against a
  co-located database, while round trips are what a remote deployment pays
  per statement. Before/after figures below are from the same harness and
  database, caching disabled.
- No business rule changed. Store scoping, permissions, filters, sorting and
  pagination are preserved; where a wire shape changed, the affected contract
  is called out explicitly.

## Results by section

| § | Change | Before | After |
|---|---|---|---|
| 5A | Inbox unread counts: one grouped aggregation instead of per-conversation counts (`2094635`) | page 1: 41q / 822ms DB · unread-only: 130q / 4,211ms | **9q / ~14ms** (all three inbox scenarios) |
| 5B | Exact-SKU global search: dedicated point query, no inventory-wide summary; valuation gated off when not displayed (`d6d382d`, `3859488`) | 15q / 53ms | **12q / 13ms** |
| 5C | Order detail page: return context derived from the already-loaded aggregate (`caf32ab`); Communication tab loads on demand behind a 2-query probe (`c0dd831`); line-editor picker filters load on editor open (`bde14ce`) | full page load 54q | **32q** (36 after derivation, −4 after the two lazy loads; the harness's hand-written page scenario still invokes the history read directly, so the real page pays the 2q probe instead of 8q) |
| 5D | Product grid: sellability applied in SQL; total derived from the status count instead of a second count (`49c4947`) | 16q | **15q**, identical rows/totals |
| 5E | Inventory/stock status filters: candidate selection and worst-variant fold in one SQL statement (`8b4e6af`) | 4q + unbounded candidate-id transfer into Node | **3q**, ids never leave the database; oracle-equivalence tests guard the Prisma-mirroring predicate |
| 5F | Product pickers return summaries; full detail loads on expansion (orders) / confirm (purchases) (`2358582`) | orders list 11q · purchases list 12q, costs retrieved then blanked for unauthorised users | **orders list 6q · purchases list 4q**; purchase detail reads `currentCost` only when the caller holds `costs.view`; one batched read hydrates a confirmed selection |
| 5G | Customer list: revenue + last-order date in one conditional grouped aggregation (`6c48c9d`) | 6q | **5q**, empty pages issue no aggregation query |
| 5H | Reports: only the filter options a report declares are read; report/options/exports run concurrently (`3335418`) | options (no filters) 5q | **1q** (~1ms); all-options build 5q for 5 keys |
| 5I | Order list: dashboard + global search read a lean card projection; full projection retained for the v1 API (`cb8c9ac`) | page path 15q / 100 rows · search-by-phone 14q / 20 rows | **page path 12q / 75 rows · search 11q / 15 rows**; API path unchanged at 15q |
| 6 | Audit: product overview duplicate read eliminated (`cec51a3`) | 22q | **13q** |
| 6 | Audit: purchase detail single read (`cec51a3`) | 20q | **19q** |

### Notes on the larger items

**§5C order detail (54q → 32q on the harness scenario; less on the real page).**
Baseline decomposition: metadata 1q, return context 18q, catalogue options 4q,
courier config 2q, delivery-log keys 1q, communication history 8q, core
aggregate 28q. The return context is now derived from the aggregate through
the same `buildReturnContext()` assembly (falling back to the dedicated read
for bounded/orders-with-incoming-exchanges cases), the Communication tab
renders only when a 2-statement probe finds visible history and loads content
on first activation, and the line editor fetches its picker filters when
opened. The 28-query aggregate itself is deliberately retained whole: the v1
order-detail API returns it verbatim.

**§5F pickers.** Collapsed rows previously carried every product's full variant
matrix (axes, attribute links/images, stock items — and, for purchases, current
costs that were then blanked for users without `costs.view`). Lists now return
summaries (title/SKU/image/price range/unit count; purchases: `_count` only).
Full detail loads on row expansion (orders) or in one bounded batch at confirm
time (purchases), with `currentCost` selected only for cost-authorised callers.
*Contract note:* the v1 `orders/search-products` and `purchases/search-products`
actions now return summary rows; the detail endpoints
(`orders/product-detail`, `purchases/product-variants`) are unchanged.

**§5I order list.** Field audit of every reader of an order-list row (card
view-model, order card, expanded row, row targets/warnings, search card)
showed `statusHistory`, `deliveries` and `refunds` unread by any card, plus
unused label/collection/link/line sub-fields. The card projection drops those;
Prisma's one-query-per-relation strategy makes that −3 round trips per remove.
Bulk actions (id/code/status maps, re-read by id) and print flows (own POS
queries) never consumed list rows. `listOrders`/`ORDER_LIST_SELECT` remain the
full v1 API projection, unchanged.

**§6 audit — audited and deliberately unchanged.** Statement-level profiling
of the remaining hot paths found no further safe wins:
inventory overview (13q) and stock visibility (13q) run at the floor of the
shared read model — every loaded relation renders (axes, variant attribute
labels, image inheritance, category names), and residual counts are Prisma's
per-relation strategy plus data-dependent empty-set relation firings
(`IN (NULL)` probes when a page's products carry no attributes). Product grid
(15q) and cart options (16q) are the same shape. Further reduction would mean
restructuring the shared read models into hand-batched loads — disproportionate
risk for ~1–3 queries. The order-detail aggregate (28q) stays whole by API
design (see §5C).

## Verification

Final gate, run after the last code change:

- `npx tsc --noEmit` (6 GB heap): clean.
- Architecture check: 958 source files, 25 features — passed.
- Integration suite: **62 files / 946 tests passed** (task-start baseline:
  55 files / 890 tests; the growth is the new regression suites below).
- UI suite: **64 files / 531 tests passed**.
- Unit suite: **101 files passed (1 skipped) / 952 tests passed (1 skipped)**.
- Perf budgets (`tests/perf/query-budgets.test.ts`): **6/6 passed**, including
  the new card-projection budget (orders page path 12q ≤ 15; full/API path
  15q ≤ 18).
- Live smoke: order-detail page suite of routes returned 200 with no server
  errors (§5C); `/orders` and `/search?phone` rendered from the lean
  projections under a headless browser with zero page errors (§5I).

New regression coverage added by this round:

- `tests/integration/conversation-unread-counts.test.ts` (§5A)
- `tests/integration/global-search-sku.test.ts` (§5B)
- `tests/integration/order-detail-return-context.test.ts` (§5C derivation
  equivalence + lazy communication probe/action + lazy catalogue options)
- `tests/ui/order-communication-tab.test.tsx` (§5C lazy tab)
- `tests/integration/product-list-grid.test.ts` additions (§5D)
- `tests/integration/inventory-status-filters.test.ts` (§5E oracle equivalence)
- `tests/integration/picker-summaries.test.ts` (§5F summary/detail parity,
  cost non-retrieval, batch hydration)
- `tests/integration/customers.test.ts` additions (§5G edge cases)
- `tests/integration/order-list-projection.test.ts` (§5I consumer equivalence)
- `tests/integration/product-overview-availability.test.ts` (§6 equivalence
  against the Stock feature's figures)
- Picker/order-list UI tests updated to the summary/detail splits.

## Known limitations

- The order-detail aggregate (28q) is retained in full because the v1 API
  returns it directly; a page-only lean aggregate is future work if the API
  contract ever splits.
- List pages that genuinely render many relations (inventory, stock
  visibility, product grid) sit at Prisma's per-relation query floor
  (12–16q). This is inherent to nested `select`s; the audit found no
  fetched-but-unused data left in them.
- The harness `search by order code` scenario currently returns 0 rows
  (sample-order/store-scope mismatch in harness data); the by-phone scenario
  exercises the same select and enrichment, so coverage is unaffected.
- Absolute milliseconds on the co-located benchmark database are lower bounds;
  query counts and returned-row volumes are the portable signal.

## Final benchmark (after §6, caching disabled)

```
GROUP          OPERATION                            QUERIES     DB ms  TOTAL ms   ROWS
--------------------------------------------------------------------------------------
overview       order stats                                4      27.9      25.0      -
orders         list page 1 (full projection)             15     374.3      76.3    100
orders         list page 50 (deep, full)                 15     117.1      37.3    116
orders         list status filter (full)                 15     124.4      48.3    100
orders         list page 1 (card projection)             12      66.5      30.3     75
orders         list page 50 (deep, card)                 12      65.5      19.9     66
orders         list status filter (card)                 12     107.8      39.4     75
orders         status counts                              1       2.0       6.7      -
orders         customer order summaries                   3       3.0       4.0      5
order-detail   full page load                            32     306.9      94.5      -
order-detail   core order aggregate                      28     111.3      20.4      -
od-breakdown   getOrderTitle (metadata)                   1       0.6       1.6      -
od-breakdown   getReturnContext                          18      47.4      12.7      -
od-breakdown   catalogue options                          4      21.5       8.8      -
od-breakdown   courier configuration                      2       1.4       2.3      2
od-breakdown   order delivery log keys                    1       0.6       1.0      0
od-breakdown   order communication history                8      11.3      14.7      0
od-breakdown   order communication probe                  2       2.2       4.0      -
inbox          filter options                             3       4.6       5.3      -
inbox          conversations page 1                       9      12.1      13.3     30
inbox          conversations page 5                       9       8.7       9.4     30
inbox          conversations unread only                  9      20.5      20.1     30
inbox          messages first page                        9      11.1      10.8     30
inbox          messages incremental poll                  9       6.2       6.3      0
search         by exact phone                            11      24.5       8.9     15
search         by order code                              2       1.7       2.0      0
search         by exact sku                              12      13.2      13.7      1
catalogue      product grid page 1                       15      45.9      20.7     24
catalogue      product grid page 20                      15      28.6      10.6      0
catalogue      product grid search                       15      77.1      21.8     24
catalogue      product cart options                      16      21.0      14.1      -
catalogue      product overview (detail)                 13      25.9      27.8      -
catalogue      product stock visibility                  11      15.2      16.9      2
picker         picker list page 1                         6      23.6      11.3     20
picker         picker search                              6      12.2       5.0     20
picker         picker expand product                     10      12.3       8.2      -
picker         purchase picker list page 1                4      20.5      13.8     12
picker         purchase picker search                     4      11.1       8.2     12
picker         purchase picker expand product            11      21.0      13.5      -
picker         purchase picker batch confirm (3)         11      10.9       8.2      1
picker         picker availability                        1       1.1       2.3      -
picker         cart hydration (20 items)                 14      20.6      12.5     20
picker         batched availability 3 stores              1       1.0       1.6      -
stock          stock visibility page 1                   13      18.4      18.4     25
stock          stock visibility search                   13      72.6      42.2     25
stock          store breakdown                            0       0.0       0.3      -
inventory      overview page 1 (no filter)               13      43.4      23.6     25
inventory      overview no value                         13      30.1      15.9     25
inventory      overview status filter LOW                 3      13.6      14.9      0
inventory      overview status filter OUT                 3      12.9      14.3      0
inventory      summary with value                         2       8.7       9.6      -
inventory      summary no value                           2       8.4       9.1      -
customers      list page 1                                5       9.4      11.9     25
customers      list search                                5       8.8      10.0     25
customers      list activity filter                       5      12.1      11.6     25
reports        filter options (no filters)                1       0.5       8.8      -
reports        filter options (all)                       5       8.7       3.3      -
reports        recent exports                             1       0.8       1.6      0
reports        sales-by-date                              1       8.4      45.8      -
reports        current-stock                              4      44.1      94.7      -
purchases      list page 1                                4       5.5       5.5     25
purchases      detail                                    19      29.6      16.2      -
--------------------------------------------------------------------------------------
TOTAL                                                   523    2178.0
```

Commits: harness `5c517ba` · §5A `2094635` · §5B `d6d382d`+`3859488` ·
§5G `6c48c9d` · §5H `3335418` · §5D `49c4947` · §5C-A `caf32ab` ·
§5C-B `c0dd831` · §5E `8b4e6af` · §5F `2358582` · §5C lazy options `bde14ce` ·
§5I `cb8c9ac` · §6 `cec51a3`.
