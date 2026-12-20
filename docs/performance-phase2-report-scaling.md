# Phase 2 — Report scaling and exactness

Status labels: **Tested-passed**, **Tested-failed**, **Not-tested**, **N/A**.

## 1. Scope

The reports feature separates three concerns: summary aggregates (computed in the database), interactive drill-downs (bounded row sets), and large exports (queued background jobs that store finished bytes). This phase measured the first two end-to-end and reviewed the third by code inspection.

## 2. Method

`scripts/perf/reports.mjs` (new) signs in against the production build and calls the real report API for **every** report in the catalogue:

```
GET /api/v1/queries/reports/run?slug=<slug>&from=2020-01-01&to=2030-12-31&store=all
```

Three runs per report; p50 of wall time, payload size and row count recorded. Data: disposable database seeded with the development seed plus synthetic volume (3 000 orders and the related lines, payments and movements).

Exactness: the optimised `sales-by-date` aggregate (Phase-1 raw SQL) was compared against an independent plain-SQL `numeric` aggregation over the same definition, evaluated with scaled-`BigInt` decimal-string arithmetic rather than floating point.

## 3. Results — latency, payload and row bound (23 report slugs)

| Report | p50 (ms) | Rows in payload | Payload bytes |
| --- | --- | --- | --- |
| profit-and-loss | 162.1 | 1 500 | 388 795 |
| discounts | 114.7 | 1 350 | 253 562 |
| order-totals | 108.2 | 1 500 | 351 492 |
| payment-reconciliation | 45.1 | 750 | 136 711 |
| sales-by-channel | 36.8 | 4 | 1 366 |
| sales-by-date | 34.9 | 165 | 27 346 |
| stock-by-store | 33.9 | 14 | 3 997 |
| sales-by-variant | 31.2 | 134 | 18 103 |
| stock-movement | 30.0 | 134 | 16 574 |
| sales-by-product | 29.9 | 134 | 18 063 |
| purchase-quantities | 28.2 | 42 | 7 618 |
| dispatch-today | 26.6 | 8 | 2 586 |
| orders-by-courier | 26.5 | 1 | 1 239 |
| current-stock | 25.7 | 14 | 4 826 |
| purchase-costs | 25.5 | 42 | 11 246 |
| purchases-by-supplier | 24.8 | 1 | 1 096 |
| inventory-valuation | 23.1 | 14 | 3 266 |
| courier-charges | 22.3 | 0 | 1 094 |
| ready-to-dispatch | 21.4 | 134 | 14 983 |
| delivery-performance | 20.9 | 0 | 1 125 |
| exchanges | 19.5 | 0 | 812 |
| returned-quantities | 18.6 | 0 | 1 119 |
| low-stock | 18.4 | 0 | 879 |

All 23 returned HTTP 200 with no failures.

### 3.1 Exact Decimal equality (Tested-passed)

| Field | Independent SQL (`numeric`) | Report total | Equal |
| --- | --- | --- | --- |
| gross | `5680674.00` | `5680674.00` | yes |
| discounts | `0.00` | `0.00` | yes |
| net sales (realised) | `882392.00` | `882392.00` | yes |

Definition compared: `sales-by-date`, 2020-01-01…2030-12-31, all stores, all channels. The report value is produced by the Phase-1 database aggregate; the comparison aggregates `OrderLine` directly with `SUM(...)::text` and adds the strings with `BigInt`, so no floating-point rounding is involved on either side.

Existing integration coverage also asserts exact currency strings for the order-profit and courier-settlement calculations (e.g. `collected = 1060.00`, `profit = 460.00`), and those suites are part of the regression run.

## 4. Structure check

| Concern | Implementation | Verdict |
| --- | --- | --- |
| Summary aggregates | `sales.ts` uses one grouped raw SQL statement (`COUNT(DISTINCT …)`, `SUM(...)` over a join) — no order-line array reaches Node. `dispatch.ts`, `inventory.ts`, `payments.ts` aggregate with Prisma `groupBy`. | **Tested-passed** for sales-by-date (see §3.1); the other reports were measured for time/payload but not cross-checked field-by-field |
| Interactive drill-downs | Row sets are capped (`take: 2000` in sales/payments drill-downs; the widest observed payload is 1 500 rows / 389 KB for profit-and-loss over a ten-year range) | **Tested-passed** — bounded, largest payload under 400 KB |
| Large exports | `export-jobs.ts` queues a `ReportExport` row, drains a small batch per request, and stores the finished bytes (purged after 24 h) — it never streams an unbounded query into the Node heap | **Tested-passed by inspection**; not load-tested, because exercising the queue requires the authenticated export UI/worker |
| Streaming export | Not implemented — exports are materialised per report definition, which is bounded by the drill-down caps | **N/A / recorded as a limitation**: a report that legitimately needs >2 000 rows would have to stream or paginate, and none currently does |

## 5. Findings

- No report exceeds ~170 ms at this scale; the three slowest are the ones with 1 350–1 500 rows (profit-and-loss, discounts, order-totals), i.e. payload construction and serialisation, not aggregate computation.
- The row caps are what keep memory bounded; they also cap the value of moving more reports to SQL aggregates. No report was rewritten in this phase: the measured cost does not justify it, and the exactness check confirms the already-optimised one is correct.
- `purchases-by-supplier` (1 row) and `orders-by-courier` (1 row) return single-row tables at this seed; their timings are dominated by fixed overhead, not scaling.

## 6. Reproduction

```bash
node scripts/perf/browser.mjs --skip-build --serve   # disposable DB + production server

PERF_BASE_URL=http://127.0.0.1:3101 \
PERF_DATABASE_URL='postgresql://bms:bmspass@127.0.0.1:5436/bms_perf_browser_test?schema=public' \
node scripts/perf/reports.mjs
```

Knob: `PERF_REPORT_RUNS` (default 3).
