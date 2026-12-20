# Phase 2 — Remaining bottlenecks and limitations

Status labels: **Tested-passed**, **Tested-failed**, **Not-tested**, **N/A**.

This report collects what the phase measured but did not change, what it could not measure, and the order in which the remaining items are worth attacking.

## 1. The dominant bottleneck: one Node process, one CPU core

**Evidence** (`performance-phase2-concurrency.md`):

| Users | Throughput (req/s) | p50 latency (ms) | Server CPU (cores) | Max active DB backends |
| --- | --- | --- | --- | --- |
| 5 | 60.6 | 74 | 0.96 | 2 |
| 10 | 60.0 | 149 | 0.97 | 2 |
| 25 | 58.2 | 424 | 0.98 | 1 |
| 50 | 56.3 | 924 | 1.05 | 1 |

Throughput is flat, latency rises linearly, the process pins one core, and the database is idle (≤2 active backends, 0 block reads). Nothing in the application code can remove this ceiling: it is a deployment-shape limit (single process, one core) on a 2-vCPU host.

**Not done, deliberately:** no caching, pooling or query rewrite was applied to chase this, because none of those move a CPU-bound render path. The realistic fixes are operational (more processes/instances behind a proxy, or a bigger CPU allocation) and are the user's decision.

## 2. Web Vitals measurement gaps (Tested-failed as a measurement)

- **LCP is not reproducible run to run.** Two desktop runs of identical build, data and script gave LCP p50 **232 ms** and **468 ms** (worst screen 652 ms). The other navigation metrics were stable (TTFB 39/40 ms, load 191/195 ms, 985 requests both runs).
- **INP is not measured to the Web Vitals definition.** Only one interaction (product picker) is instrumented, and INP is reported as an Event Timing candidate (192 ms desktop, 80 ms mobile via the DOM-click fallback).
- **CLS is near zero but also varies** (0.0073 in one run, 0.0003 in the other) on the coupon/payment-detail screen.

**Recommended fix:** make the browser harness take the median of 3 runs per screen and observe LCP for a fixed 5 s window after `load`, then publish medians. This is a harness change, not an application change, and was not done in this phase because it triples the run time.

## 3. React render-phase visibility (Not-tested)

- `actualDuration`, component trees and prop stability require React's profiling build. The profiling bundle compiles and serves, but `window.__BMS_PROFILER__` is never created, so no `onRender` data exists (`performance-phase2-react-profiler.md` §1).
- What *is* measured — commit counts and commit-phase durations via the DevTools hook — shows no cold screen above 10 ms of commit phase, one 56 ms long task (order list) and a 40.9 ms commit burst on the product picker.
- **Consequence:** the questions "expensive component", "oversized subtree", "unstable props" remain **Not-tested**, and no memoisation was added on a guess.

## 4. Redis could not be measured (Not-tested, blocked)

No Redis/Valkey binary could be obtained offline (see `performance-phase2-redis.md` for the three attempts). Cache-on versus cache-off latency, query count, hit/miss, invalidation delay and outbox backlog are all unmeasured. The outbox design and the "never cache authoritative decisions" rule were verified by inspection only.

## 5. Diagnostic surface gaps

| Gap | Effect | Suggested follow-up |
| --- | --- | --- |
| `getDbPoolStats()` has no HTTP/diagnostic surface | pool acquisition wait and saturation cannot be read from outside the process; saturation had to be inferred from `pg_stat_activity` | expose a token-protected internal endpoint, or emit pool stats into the existing query-profile log line |
| No per-request server-timing header | TTFB is measured, but the split between render, query and serialisation is not | add `Server-Timing` behind an env flag |
| PostgreSQL CPU/memory not attributable | app and database share one host | run the load generator against a separate database host for capacity claims |

## 6. Behavioural limitations of the new harnesses

- **Auth rate limit vs load model:** Better Auth limits `/sign-in/email` to 8/minute in production, so the load generator signs in **once** and reuses the session. Session validation happens per request, but the sign-in burst is not modelled. Measured as HTTP 429 when attempted (Tested-failed by design).
- **Single-session reuse** also means the per-user cache partition is not exercised under load.
- **Mobile project has no CPU/network throttling**, so mobile numbers describe layout/scale effects, not low-end phones.
- **Product picker on mobile required a DOM-click fallback** because the sticky action bar covers the button. That is a real usability finding, not only a harness workaround: a user tapping "Add products" on a 390×844 viewport at the tested scroll position would hit the overlay. The fallback is recorded in the artifact (`clickMode: dom-fallback`).
- **Reservation safety exercised the confirmation path only.** Dispatch safety (two users dispatching the same consignment) needs a courier provider and was not tested, per the no-real-courier constraint.

## 7. Items measured and deliberately left alone

| Candidate | Measurement | Why no change |
| --- | --- | --- |
| Order page relation loading (15 queries) | 13 relation loads ≈ 4.9 ms parallel / 6.2 ms sequential vs 1.9–2.7 ms for one joined statement at 25–50 rows | 2–4 ms is noise next to a ~1 100 ms order-list request at 50 users; a hand-written statement would duplicate pricing/status/permission logic. Revisit `relationJoins` on a Prisma upgrade (`performance-phase2-order-relations.md`) |
| Cursor pagination for movements/audit log | OFFSET last page 71 ms vs keyset 0.9 ms at 80 k rows; 15 duplicate rows under concurrent inserts with OFFSET, 0 with keyset | Both screens use page-number navigation, which the task says not to replace. The *correctness* half was fixed: compound `(createdAt, id)` ordering |
| Report aggregates | 23 reports, slowest 162 ms with 1 500 rows; exact Decimal equality verified for sales | All bounded; no report is slow enough to justify rewriting (`performance-phase2-report-scaling.md`) |
| Redis caching | Blocked | N/A |
| Inventory/postgres indexes | 0 block reads everywhere; existing indexes chosen by the planner | No index added — the task forbids speculative indexes |

## 8. What would be measured next, in order of value

1. Split the web process across cores/instances and re-run `scripts/perf/load.mjs` — the single number that would change the user-visible latency today.
2. Harness change for repeatable LCP (median of 3, 5 s observation) so the browser reports can carry a stable number.
3. Fix the profiling build so `onRender` fires, then profile the product picker and the order-list → order-detail transition (the only two measured commit bursts).
4. Redis comparison once a binary is available, with a database snapshot per run.
5. Server-Timing/pool-stats diagnostics so future concurrency runs can name the bottleneck directly instead of inferring it.
