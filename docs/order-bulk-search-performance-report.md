# Order Search, Bulk Actions, Pricing, Inventory & Performance — Completion Report

Branch `arena/fd86352e-bms-4`, sections §1–§17. Implementation commits
`fda78d0` (§§2–4) … `9833c8c` (§15), plus the §9 version-delta correction and
this report. §1 is the earlier audit baseline
(`docs/order-inventory-audit-report.md`, `b203e30`); §13 records the residual
audit findings that remain knowingly open; §15 rewrites the affected tests;
§16 records fresh measurements taken for this task; §17 is the final gate.

## What shipped per section

| § | Change | Commit |
|---|--------|--------|
| §2–4 | Status-wide bulk actions: confirm/dispatch/courier sweeps resolve the caller's store scope on the server and process **every** order in the target status (cursor batches of 100, no cap, failures reported per order, processing continues). Courier status-wide sending always uses the provider **bulk** endpoint (chunked at 100, invoice-matched results, no fallback to individual booking when bulk is unsupported — each order is reported as failed instead). Toolbar visibility comes from permission + server-side `statusWideCounts`, never from the visible page, selection, or non-status filters. Dispatch targets Ready-to-dispatch **and** Packaged together (Packaged racks out nothing twice); the sweep passes the rack-out warning acknowledgement its confirmation dialog states. The deleted preview/candidates APIs are gone. | `fda78d0`, `c290803` |
| §5 | Order search semantics: exact order code / canonical id > exact normalized phone (primary **and** alternative, `01…`/`+880…`/`880…` forms) > exact courier consignment id > partial customer-name. The name rule fires only for letters + combining marks + whitespace queries (Bangla included — vowel signs are category `Mc`, so marks are admitted; digits/symbols disqualify). Tracking codes never match. Ranking is resolved against the full filtered set in the database **before** pagination, so an exact match is never hidden behind newer partial matches on a later page. New `Order_customerAltPhone_idx` index. | `8d5f16d`, `35ffa45` (Bangla fix) |
| §6 | Picker mappers charge the canonical effective price (`resolveEffectivePricing`: discount price wins, otherwise selling price) for detail, summary and price range alike — the figure an order line is seeded with is never the raw selling price when a discount exists. | `eae4efa` |
| §7 | Picker availability is a database predicate applied **before** pagination and counting (sellable = active loose item or item of an active variant, selected store's `AVAILABLE > 0` only). Unresolved availability is shown as unknown, never as zero: Add stays blocked while stock scopes load or fail (with retry), and cart import marks unchecked lines instead of guessing. | `eae4efa` |
| §8 | Ready Parcel confirm racks out through one transaction-scoped batched operation: pulls are aggregated per (stock item, rack), locks are taken once per distinct row set in deterministic order, validation runs against a running (quantity, version) chain per group, and each slice's recorded before/after values remain literally true. Final quantities/versions and one `READY_PARCEL_RACK_OUT` activity per group are identical to sequential single pulls. | `d0464b7` |
| §9 | Movement service batching: bulk balance-row insert + one locking read in deterministic `(stockItemId, bucket, storeId)` order; bulk rack-pending ensure/lock; one set-based balance `UPDATE … FROM (VALUES …)`; one `createMany` ledger insert with pre-generated ids. Balance **versions advance by the number of touching movements**, exactly as the former per-movement writes did (including net-zero batches), so results are byte-identical to sequential application. `place-order` takes its AVAILABLE locks in the same order. | `db87ee7`, `35ffa45` |
| §10 | Bulk-status preview preloads shortages for the whole selection with one `getAvailabilityForStores` read (`stockShortagesForOrders`) instead of two queries per order; per-order calculation is the fallback only. | `df256f1` |
| §11 | Pre-order availability classification runs as a store-scoped CTE with a balance `LEFT JOIN` inside the query (unique balance key ⇒ at most one joined row per line); only the resulting ids cross to Node. The enclosing query still applies every ordinary filter. | `6187a9f` |
| §12 | Packaged order cards show the actual packaging moment (`packagedAt`, stamped at Ready Parcel confirmation); `confirmedAt` is only the legacy fallback. | `0eb6ad4` |
| §13 | Residual audit findings — see below. Nothing here was silently dropped. | — |
| §15 | Tests rewritten/added for the new semantics (details below). | `c290803`, `35ffa45`, `9833c8c` |
| §16 | Fresh profiler + `EXPLAIN ANALYZE` measurements — see below. | — |
| §17 | Final gate — see below. | — |

## §13 Residual findings (knowingly open)

1. **Server still charges the staff-entered line price at order creation.**
   The picker now seeds the canonical effective price (§6), but
   `create-order.ts` writes the client-supplied `unitPrice` and only flags
   `isPriceOverridden` when it differs from `discountPrice ?? sellingPrice`.
   That is the deliberate manual-price-override path; making pricing fully
   server-authoritative would need a permission-gated change with its own
   tests and is **not** done here.
2. **Partial-name search has no trigram index.** The name rank scans via the
   `createdAt` index in descending order and filters `ILIKE`, stopping at the
   page limit. For a rare name over a large table this walks many recent rows.
   Exact ranks (code/id/phone/alt-phone/consignment) are indexed. A
   `pg_trgm` GIN index on `customerName` is the follow-up if name search at
   scale becomes a problem.
3. **Ready Parcel confirm is still 151 queries for 25 entries end-to-end**
   (§16). §8 batched the physical rack-out layer (locks + aggregate writes);
   the remaining per-entry work is workflow state (batch entries, order
   stamps, per-order ledger postings, per-group activities). Further batching
   there is a follow-up, not a regression: quantities, versions and activity
   payloads are proven identical to sequential application by test.
4. **Ecommerce policy guard baseline.** `npm run test:unit` stops at
   `verify:ecommerce-policy`: protected files (`order-status.policy.ts`,
   `order-lines.ts`, `pricing.ts`, `movement.service.ts`) changed on this
   branch (earlier commits plus §9). The guard itself says intentional changes
   need a separately reviewed baseline update; that review/update is pending.
   The unit suite was therefore run directly (see §17).
5. **Alt-phone migration checksum.** The unicode comment header was stripped
   from `20270103120000_order_customer_alt_phone_index` because Prisma's
   script splitter choked on it during `migrate deploy`. The SQL is unchanged
   (single `CREATE INDEX`). Fresh databases are unaffected; an environment
   that already applied the commented version must not edit it again.
6. **Global search stays exact-only** (phone → order code → SKU). It is
   deliberately narrower than order-list search and was left as designed.

## §15 Tests

Rewritten or added (all passing, see §17):

- `tests/integration/order-status-sweeps.test.ts` — status-wide confirm/
  dispatch semantics: ignores non-status attributes, no chunk cap
  (105 orders), joint Ready+Packaged dispatch without double rack-out,
  continue-past-failure reporting, store-scope-only counts, demo bulk booking.
- `tests/integration/courier-bulk-status-wide.test.ts` — stub providers
  injected at the registry seam: bulk endpoint called once, reordered results
  matched back by invoice, per-order provider failures reported, single-only
  provider never receives individual calls under a status-wide send, and
  selected-order booking still uses the individual endpoint.
- `tests/integration/order-search.test.ts` — §5 matching/ranking and §11
  filters end to end, including the Bangla combining-mark case that caught a
  real defect in the first implementation.
- `tests/integration/picker-summaries.test.ts` — §6 canonical-price literals
  and §7 filter-before-pagination (titles arranged so paginate-then-filter
  would return an empty first page).
- `tests/integration/movement-batching.test.ts` — §9 sequential equivalence:
  quantities, per-bucket version counts, ledger order/after-balances,
  all-or-nothing rejection, net-zero version accounting.
- `tests/integration/ready-parcel-confirm-batching.test.ts` — §8 aggregate
  drain, version += slice count, one activity per group, `packagedAt`
  stamping, and whole-confirm refusal when rack stock moved underneath.
- `tests/integration/bulk-preview-shortages.test.ts` — §10 classification
  correctness plus a seam assertion that the preview makes exactly one
  batched shortage call for the whole selection and never the per-order one.
- `tests/unit/order-list-card-data.test.ts` — §12 date precedence
  (dispatch > packaged > confirmed fallback).
- `tests/ui/send-all-to-courier.test.tsx` — new `count`-only component API;
  the browser sends no filters/selection, per-order failures are listed.
- `tests/ui/order-product-picker-mobile.test.tsx` — availability mock now
  answers per requested item (unknown blocks Add by design since §7).
- `tests/unit/responsive.test.ts` — contract updated to the status-wide
  visibility (`wideCounts`) wiring.

## §16 Measurements

Method: local sandbox PostgreSQL (127.0.0.1:5434), disposable test database,
seeded with 60 products and 240 orders (plus a 25-entry Ready Parcel batch in
an isolated store). Query counts come from the app's own
`src/lib/db-query-profiler.ts` (`DATABASE_QUERY_PROFILING=true`); plans are
`EXPLAIN (ANALYZE, BUFFERS)` on the equivalent predicates after `ANALYZE`.
Absolute milliseconds are first-touch local numbers — the durable signals are
the **query counts and plan shapes**, not the timings.

Profiler (queries / total ms):

| Operation | Queries | Total ms |
|-----------|--------:|---------:|
| Picker list, IN_STOCK filter, page 20 | 6 | 71.7 |
| Order card list, page 25 | 13 | 42.6 |
| Order search, exact phone (`+880…`) | 17 | 57.0 |
| Order search, partial name | 19 | 29.2 |
| Order list, pre-order AVAILABLE filter | 17 | 26.0 |
| `statusWideCounts` | 2 | 4.8 |
| Bulk preview, 50 orders → CONFIRMED | 4 | 6.9 |
| `applyMovements`, 60 movements | 8 | 82.6 |
| Ready Parcel confirm, 25 entries | 151 | 228.5 |

Notes: bulk preview is flat in selection size (the integration test asserts
one batched shortage call regardless of count). The 60-movement batch costs
8 statements total (bulk ensure + one ordered locking read, rack-pending
ensure/lock, one set-based balance update, one `createMany` ledger insert).
Ready Parcel confirm remains per-entry for workflow writes (§13.3); only the
rack-out physical layer is set-based.

`EXPLAIN ANALYZE` highlights:

- **Picker IN_STOCK predicate** — 0.30 ms execution / 1.23 ms planning;
  planner drives from `InventoryBalance` into `StockItem` PK lookups at this
  scale. The filter is inside the counted `WHERE`, so totals/pages are exact.
- **Exact phone search** — 0.04 ms; `BitmapOr` over
  `Order_customerPhone_idx` **and** the new `Order_customerAltPhone_idx`.
- **Partial-name search** — 0.08 ms via backward `Order_createdAt_idx` scan
  with `ILIKE` filter (see §13.2 caveat for rare names at scale).
- **Pre-order CTE** — 0.28 ms execution; single grouped pass with the store
  scope inside the CTE and a balance left join (no per-line subquery).
- **Batched availability** — 0.03 ms, one statement for all stores/items
  (the §10 preview and §11 classification both ride on this shape).

Existing perf budgets (`tests/perf/query-budgets.test.ts`, run this session):
6/6 pass — orders list 15q, card list 12q, status counts 1q, courier payments
7q, customers 5q, batched availability 1q.

## §17 Verification (final gate)

Run 2026-12-25 on this branch:

- `tsc --noEmit` (includes tests): **clean**.
- `eslint` on all touched files: **clean** (one pre-existing unused-import
  warning in `movement.service.ts` removed).
- Architecture check: **passed** (959 source files, 25 features).
- Unit: `npm run test:unit` stops at the ecommerce policy guard (§13.4,
  pre-existing on this branch). Run directly: **102 files passed,
  955 tests passed, 1 skipped** (103 files / 956 tests).
- UI: **64 files / 538 tests passed**.
- Integration: **69 files / 987 tests passed** (test DB reset via
  `scripts/test-db.mjs` against the sandbox instance; 9 migrations applied,
  typed-line-ref constraint verified).
- Perf budgets: **6/6 passed**.
