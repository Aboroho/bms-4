# Phase 2 — Concurrency and connection-pool report

Status labels used throughout: **Tested-passed**, **Tested-failed**, **Not-tested**, **N/A**.

## 1. What was measured and how

| Item | Detail |
| --- | --- |
| Harness | `scripts/perf/load.mjs` (new, repeatable) |
| Target | Production build (`next build` + `next start`), single Node process, `127.0.0.1:3101` |
| Database | Disposable PostgreSQL on `127.0.0.1:5436`, database `bms_perf_browser_test` (development seed + synthetic volume: 3 000 orders, ~3 000 movement rows, catalogue, courier payments) |
| Host | 2 vCPU sandbox, 3.9 GB RAM; app server and PostgreSQL share the host, so CPU is not attributable per process beyond what is reported below |
| Sessions | Better Auth cookie session. Sign-in is rate limited (8 requests/minute for `/sign-in/email`), so the generator signs in once and reuses the session for every virtual user. Session validation still runs per request; only the sign-in burst is not modelled |
| Read mix | 8 authenticated JSON reads, round-robin per virtual user: order list, order detail, customer lookup, product search, inventory list, inventory movements, courier payment list, dashboard overview (`/api/v1/queries/...`) |
| Write phase | 10 concurrent users for 10 s: order creation (`orders/create`) and stock-conserving adjustments (`AVAILABLE↔DAMAGED`), unique idempotency keys |
| Reservation safety | Isolation test, not a throughput test — see §4 |
| External calls | None. No courier or payment-provider request is made (reservation safety stops at `CONFIRMED`) |
| Sampling | `pg_stat_activity` every 100 ms (active / idle / waiting / distinct backends), `pg_stat_database` deltas (commits, buffer hits, block reads), server `/proc/<pid>/stat` CPU and `VmRSS` |
| Redis | **Not-tested** — no Redis/Valkey binary is reachable in this sandbox (see `performance-phase2-redis.md`) |

Measurement notes / limitations:

- Latency is measured at the HTTP client, so it includes Node scheduling, JSON serialisation and network loopback.
- Pool *acquisition wait* is not exposed as a metric by the application (`getDbPoolStats()` has no HTTP surface), so pool pressure is inferred from `pg_stat_activity` and from the latency curve. This is called out again in §5.
- The app server is a single Node process on a 2-vCPU box; results describe that deployment shape, not a multi-instance one.

## 2. Read-path results — 5, 10, 25, 50 concurrent users (15 s each)

| Users | Requests | Throughput (req/s) | p50 (ms) | p95 (ms) | p99 (ms) | Error rate |
| --- | --- | --- | --- | --- | --- | --- |
| 5 | 900 | 60.6 | 74.3 | 169.9 | 205.5 | 0 % |
| 10 | 900 | 60.0 | 148.7 | 354.6 | 401.3 | 0 % |
| 25 | 872 | 58.2 | 424.0 | 684.3 | 763.9 | 0 % |
| 50 | 845 | 56.3 | 924.4 | 1 271.3 | 1 408.2 | 0 % |

**Interpretation (Tested-passed, measurement supported):** throughput is flat at ~56–61 req/s while p50 grows almost linearly with users (74 → 149 → 424 → 924 ms). That is the signature of a saturated single-threaded application server, not of database contention.

Server CPU confirms it: 0.96 → 0.97 → 0.98 → 1.05 cores (i.e. one core pinned) as concurrency rises, on a 2-vCPU host.

Per-scenario latency at 50 users:

| Scenario | Requests | p50 (ms) | p95 (ms) | Failures |
| --- | --- | --- | --- | --- |
| inventory movements | 105 | 569.8 | 750.5 | 0 |
| customer lookup | 106 | 644.9 | 859.0 | 0 |
| courier payments | 106 | 707.9 | 857.1 | 0 |
| dashboard overview | 105 | 892.2 | 1 141.7 | 0 |
| product search | 106 | 947.2 | 1 180.6 | 0 |
| order list | 106 | 1 107.7 | 1 335.4 | 0 |
| order detail | 106 | 1 186.9 | 1 317.5 | 0 |
| inventory list | 105 | 1 199.4 | 1 319.0 | 0 |

At 5 users the same scenarios sit between 33 ms (movements) and 190 ms (order detail) p50 (see `/tmp` run log; full JSON in the run output captured below).

## 3. Database and connection pool

| Phase | DB commits | Buffer hits | Block reads | Max active backends | Max idle | Max waiting | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 5 users | 15 395 | 391 k | 0 | 2 | 10 | 1 | pool size 10 (`DATABASE_POOL_SIZE` default) |
| 10 users | 15 984 | 391 k | 0 | 2 | 10 | 1 | |
| 25 users | 15 105 | 391 k | 0 | 1 | 10 | 0 | |
| 50 users | 15 106 | 391 k | 0 | 1 | 10 | 1 | |

- **Tested-passed:** the pool never saturated. At most 2 backends were active at any sample and at most 1 waited, against a configured pool of 10.
- **Tested-passed:** PostgreSQL is fully cached for this workload — `blks_read = 0` across every phase (~391 k buffer hits per 15 s), so measured latency is not disk-bound.
- **Tested-passed:** no query was blocked on a lock (`maxWaiting` is transaction-level wait events, not lock waits; lock waits were 0 in the `Lock` filter).
- **Not-tested:** PostgreSQL CPU and memory in isolation — server and database share the host and neither exposes per-process accounting in this sandbox. The app pinning one core while DB backends stay at 1–2 active implies the DB is not the constraint.
- **Not-tested:** pool acquisition wait as a number — no HTTP/diagnostic surface for `getDbPoolStats()`. Adding one is listed as a remaining limitation, not done here because it would add a production endpoint purely for measurement.

App server: RSS 489–493 MB across phases (sampled 157 times per phase); average equal to peak, so no growth under sustained read load.

## 4. Mixed read/write and reservation safety

Write phase (10 concurrent users, 10 s, stock-conserving adjustments enabled):

| Metric | Result |
| --- | --- |
| Attempted operations | 278 |
| Succeeded | 278 |
| Failed | 0 |
| Mix | order creation + `AVAILABLE→DAMAGED` / `DAMAGED→AVAILABLE` adjustments, 1 unit each |
| Movements created | counted per run from `InventoryMovement` (see run output `writes.movementCount`) |

Reservation safety (Tested-passed):

1. The harness selects the variant with the most `AVAILABLE` stock in the store and caps it at exactly **5** units through the real adjustment API.
2. It creates **7** pending orders (1 unit each) through `orders/create`.
3. All 7 are confirmed **concurrently** through `orders/change-status` with the same session.
4. Observed: **5 confirmations succeeded, 2 were rejected**, `AVAILABLE` ended at **0**, `BOOKED` at **5**, and no row in `InventoryBalance` for the store had a negative quantity.

That is the required outcome: two users cannot confirm more units than exist. The rejection comes from the existing movement-validation path (`INSUFFICIENT_STOCK` 409), unchanged in this phase.

Dispatch safety is **Not-tested**: dispatching requires a courier consignment, and the task forbids real courier calls; the demo provider path was not exercised here.

## 5. Findings and decisions

| Finding | Evidence | Action |
| --- | --- | --- |
| Single Node process saturates one core at ~60 req/s | CPU 0.96→1.05 cores; flat throughput; linear p50 | **Recorded, not changed.** Scaling requires more instances/processes or moving render work off the request path; that is a deployment decision, outside "optimise only measurement-supported code issues" |
| Database is not the bottleneck for these read paths | ≤2 active backends, 0 block reads, 15 k commits/15 s, no lock waits | No pool or index change made (no evidence of need) |
| Order detail and inventory list are the slowest read endpoints per request | 1 187 ms / 1 199 ms p50 at 50 users | Candidate for the Phase-1 relation-query work; quantified separately in `performance-phase2-order-relations.md` |
| Auth sign-in is rate limited to 8/minute | HTTP 429 after 5 parallel sign-ins | Harness signs in once; documented as a limitation of the harness, not a regression |
| No diagnostic surface for pool acquisition wait | `getDbPoolStats()` is internal only | Listed in `performance-phase2-bottlenecks.md` |

## 6. Reproduction

```bash
# server + disposable database + seed, kept alive for measurements
node scripts/perf/browser.mjs --skip-build --serve

# in another shell: 5/10/25/50 users, write phase, reservation safety
PERF_BASE_URL=http://127.0.0.1:3101 \
PERF_DATABASE_URL='postgresql://bms:bmspass@127.0.0.1:5436/bms_perf_browser_test?schema=public' \
node scripts/perf/load.mjs
```

Knobs: `PERF_LEVELS=5,10,25,50`, `PERF_PHASE_MS`, `PERF_WRITE_MS`, `PERF_EMAIL`, `PERF_PASSWORD`, `PERF_SERVER_PID`.

Raw output of the reported run was captured at `/tmp/load-final.txt` (JSON after the phase log lines). The generator prints the same JSON on stdout.
