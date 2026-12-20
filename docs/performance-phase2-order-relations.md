# Phase 2 — Order page relation-query comparison

Status labels: **Tested-passed**, **Tested-failed**, **Not-tested**, **N/A**.

## 1. Question

The order list/detail read model loads its display relations through Prisma. On the order list that is currently **15 queries per page** (measured by the Phase-1 budget suite, `orders-list queries=15`). Is one joined statement faster, and is Prisma's `relationJoins` preview a practical alternative?

## 2. What was measured

`scripts/perf/relations.mjs` (new) runs three variants against the **stress seed** database (`bms_perf_test`: 20 000 orders, 40 000 order lines, 80 000 movements, 3 200 courier payments) on page sizes 10 / 25 / 50, five repeats each, taking p50/p95 of wall time:

1. **Sequential (Prisma query strategy):** one page query + one query per relation, issued in sequence on one connection — the shape Prisma produces for a nested select without `relationJoins`.
2. **Parallel (best case for variant 1):** the same relation queries issued in parallel.
3. **Single joined SQL statement:** page query with `json_agg`/`json_build_object` subqueries for lines, status history, deliveries, collections, collectable, consignment and store.

The harness also verifies correctness of the joined variant: identical id ordering and identical per-order `OrderLine` counts for a 25-row page, and captures `EXPLAIN (ANALYZE, BUFFERS)` for the joined statement.

## 3. Results

| Page size | Variant | Queries per page | p50 (ms) | p95 (ms) | Rows returned | Bytes returned |
| --- | --- | --- | --- | --- | --- | --- |
| 10 | sequential | 13 | 4.9 | 6.2 | 75 | 13 458 |
| 10 | parallel | 13 | 3.9 | 5.1 | 75 | 13 458 |
| 10 | one joined statement | 1 | 1.7 | 2.0 | 10 | 9 293 |
| 25 | sequential | 13 | 5.0 | 6.2 | 75 | 13 458 |
| 25 | parallel | 13 | 4.9 | 7.3 | 75 | 13 458 |
| 25 | one joined statement | 1 | 1.9 | 2.1 | 25 | 9 293 |
| 50 | sequential | 13 | 6.2 | 7.5 | 150 | 26 863 |
| 50 | parallel | 13 | 4.8 | 5.8 | 150 | 26 863 |
| 50 | one joined statement | 1 | 2.7 | 2.8 | 50 | 18 576 |

Joined statement plan (page size 25): `Limit → Incremental Sort → Index Scan`, **0.9 ms execution, 484 shared buffer hits, 0 reads**. Page size 50: 1.5 ms, 842 hits, 0 reads.

Correctness: `idOrderMatches = true`, `lineCountMismatches = 0` for the 25-row page.

## 4. What the numbers do and do not say

- **Tested-passed:** for these shapes the single statement is ~2.3× faster than the parallel multi-query form and ~2.5–3× faster than the sequential form, with fewer bytes on the wire (relations no longer arrive as flat row sets) and 1 round trip instead of 13–15.
- **Caveat that limits the conclusion:** the joined variant covers **7 of the 13 relation loads** measured (lines, status history, deliveries, collections, collectable, consignment, store). Labels, charges, refunds and exchange links are not included, and the real order-list select also computes derived fields. The measured advantage therefore describes the relation-loading cost difference, not a drop-in replacement.
- **Caveat on scale:** the seed's relation tables are sparse (two lines per order, few history rows), so the multi-query variant is not stressed by large per-order payloads. The advantage would grow, not shrink, with denser relations, but that is an inference, not a measurement.
- **N/A:** `relationJoins` preview — Prisma's `relationLoadStrategy`/`relationJoins` is unavailable in this pinned Prisma version without a preview feature; the earlier Phase-1 attempt produced TS2322 and was reverted. Enabling it would require a preview flag, a client regeneration and a schema-wide behavioural review, which is out of scope for this phase. The measured single-statement alternative shows the ceiling that preview could approach.

## 5. Decision

**Keep the current Prisma implementation.** Reasons, in order:

1. The measured gain (2–4 ms per page at stress scale) is far below the request cost dominated by the app server (order list p50 ≈ 1 100 ms at 50 users in `performance-phase2-concurrency.md`). Optimising 3 ms while the process is CPU-saturated would not move the user-visible number.
2. Rewriting the order list into one hand-written statement would duplicate pricing, status and permission logic that currently lives in typed Prisma selects — a correctness risk the user constraint explicitly forbids without evidence of need.
3. Prisma's own `relationJoins` preview is the lower-risk route to the same benefit, and it is not available in this version.

Recorded as a future option: revisit `relationJoins` on a Prisma upgrade, and re-measure the same three variants with dense relations before changing the query.

## 6. Reproduction

```bash
PERF_DATABASE_URL='postgresql://bms:bmspass@localhost/bms_perf_test?schema=public&host=/tmp/bms-pgdata' \
node scripts/perf/relations.mjs
```

Read-only. Prints JSON with per-page-size results, plans and the correctness check.
