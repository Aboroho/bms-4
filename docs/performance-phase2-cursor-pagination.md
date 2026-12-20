# Phase 2 — Cursor pagination assessment

Status labels: **Tested-passed**, **Tested-failed**, **Not-tested**, **N/A**.

## 1. Scope

High-volume chronological lists in the application:

| List | Query | Paging today | Ordering today |
| --- | --- | --- | --- |
| Inventory movement history | `listMovements` (`src/features/inventory/application/queries/movements.ts`) | page number + `COUNT(*)` | `createdAt DESC` (changed in this phase, see §5) |
| Recent movements (drill-down, ≤100 rows) | `recentMovements` | `take` limit | `createdAt DESC` → now `(createdAt, id)` |
| Product ledger excerpt | `getProductLedgerMovements` | `take` limit | `createdAt DESC` → now `(createdAt, id)` |
| Audit / activity log | `activityQuery` (`src/lib/api/v1/api-queries-dashboard.ts`) and admin `listActivity` | page number + `COUNT(*)` | `createdAt DESC` → now `(createdAt, id)` |
| Order activity history (order detail) | `loadOrderActivityLogs` | `take 250` | already `(createdAt DESC, id DESC)` |
| Courier webhook event history | `recentCourierEvents` | `take` (default 15) | `receivedAt DESC` |
| Notifications | `listNotifications` | `take 100` | `(severity DESC, createdAt DESC)` |

Only the two **page-number paginated** lists (movements, audit log) were candidates for a keyset design; the rest are bounded `take` lists where cursor paging adds no value.

## 2. Method

`scripts/perf/cursor-assessment.mjs` (new), read-only, on the stress database with **80 000 inventory movements** and **50 000 audit rows** (synthetic rows inserted into the disposable DB for the audit table, which the seed does not populate):

- ordering-tie count (`GROUP BY "createdAt" HAVING count(*) > 1`);
- `COUNT(*)` cost (the pager needs a total);
- `OFFSET` paging cost at page 1, 100, 400 and the last page, with `EXPLAIN (ANALYZE, BUFFERS)`;
- keyset paging with the compound predicate `("createdAt", id) < ($1, $2)` at the same depths;
- the indexes PostgreSQL actually has;
- a concurrent-insert drift probe on a temporary table with the same shape: four forward pages of 50 while five newer rows are inserted between reads, once with `OFFSET` and once with a frozen keyset cursor.

## 3. Results

### 3.1 Cost by depth (execution time, ms)

| Depth | Movements `OFFSET` | Movements keyset | Audit `OFFSET` | Audit keyset |
| --- | --- | --- | --- | --- |
| page 1 | 0.5 | 0.4 | 0.0 | 0.0 |
| page 100 | 3.7 | 0.3 | 12.5 | 0.1 |
| page 400 | 24.6 | 0.4 | 27.1 | 0.1 |
| last page (1 599 / 999) | **71.1** | **0.9** | 23.1 | 0.1 |

`COUNT(*)`: 9.8 ms for 80 000 movements (Index Only Scan), 9.0 ms for 50 000 audit rows (Seq Scan).

Plan shape: page 1 uses the `createdAt` index (`Limit → Incremental Sort → Index Scan`); deeper `OFFSET` pages fall back to `Limit → Sort → Seq Scan` (24–71 ms). The keyset predicate stays on an index scan (`Limit → Incremental Sort → Index Scan`, 895 buffer hits, 0 reads).

### 3.2 Ordering ties (correctness, not speed)

**180 timestamps in `InventoryMovement`** are shared by more than one row (bulk order-status writes land in the same millisecond). With `ORDER BY "createdAt" DESC` alone, PostgreSQL may return ties in any order, and the order can change between two page requests — the same defect Phase 1 fixed on the order list.

### 3.3 Concurrent inserts

| Strategy | Rows read | Unique rows | Duplicate rows | Missing rows |
| --- | --- | --- | --- | --- |
| Page number (`OFFSET`, 4 pages × 50) | 200 | 185 | **15** | 0 |
| Frozen keyset cursor | 200 | 200 | **0** | 0 |

The `OFFSET` probe read 15 duplicated rows when five newer rows were published between page reads, because every page shifted forward by five. The keyset probe is stable under concurrent inserts by construction (it walks strictly older keys).

## 4. Decision

**Keep page-number navigation on both paginated lists.** The user constraint is explicit: do not force cursor pagination where page-number navigation matters, and both screens show page numbers and a total. The measured cost at the deepest page (71 ms at 80 000 rows) is real but bounded, and it is a tiny share of the ~1 s request latency the saturated app server produces at 50 users.

What was changed, because the measurement showed a correctness problem:

- `listMovements`, `recentMovements`, `getProductLedgerMovements`, the inventory audit list (`api-queries-dashboard.ts`) and the admin activity list now order by **`(createdAt DESC, id DESC)`**, matching the Phase-1 order-list fix. This makes tie order deterministic and keeps page N and page N+1 consistent with each other.
- The order-detail activity query already used the compound order and was left alone.

What is recorded for later, not implemented:

- If any of these lists gains an infinite-scroll or "load more" surface, use the measured keyset form `WHERE (createdAt, id) < ($1, $2) ORDER BY createdAt DESC, id DESC` — 0.4–0.9 ms at any depth in this dataset versus 71 ms at the last page.
- A composite index on `("createdAt", id)` is **not** added: no migration was justified by measurement, and the existing `createdAt` index already serves the deterministic ordering at this scale (the keyset plan hit the index with 0 reads).

## 5. Limitations

- The audit-log numbers come from synthetic rows in a disposable database (the development/performance seed does not create audit rows). Labelled **Tested-passed** for the query shape, but real audit traffic may have a different distribution.
- Notification and courier-event lists were not re-measured; they are bounded `take` lists and no change was made.
- Correctness under **deletes** was not tested (the ledger is append-only by policy).

## 6. Reproduction

```bash
PERF_DATABASE_URL='postgresql://bms:bmspass@localhost/bms_perf_test?schema=public&host=/tmp/bms-pgdata' \
node scripts/perf/cursor-assessment.mjs
```
