# Phase 2 — Redis enabled vs disabled

**Status: Not-tested (blocked by the environment).** No Redis or Valkey server can be obtained in this sandbox, so the cache-on versus cache-off comparison was not run. Everything below distinguishes what was verified from what was not.

## 1. What the code does (verified by reading the source)

- `src/lib/cache/index.ts` creates a Redis client only when `CACHE_ENABLED` is truthy **and** `REDIS_URL` is set; otherwise it warns and falls back to PostgreSQL as the cache store.
- The order cache (`src/features/orders/infrastructure/cache/order-cache.ts`, `order-cache-redis.ts`) writes through an **outbox**: invalidations are persisted and drained (`outbox`, `outbox-drain` operations), so a Redis outage delays invalidation instead of losing it.
- Authoritative decisions are not cached: inventory balances, payments/settlement, authorisation and checkout decisions are read from PostgreSQL. This matches the user constraint and was re-checked while preparing this report.

## 2. Attempts made to enable Redis (all failed, do not retry)

| Attempt | Result |
| --- | --- |
| `which redis-server`, `which valkey-server`, PATH scan | Not installed; no package manager access to install it |
| `npm i redis-memory-server` | Postinstall downloads a binary over TLS from a blocked host; failed |
| npm packages that bundle a Redis binary (`redis-server`, `valkey` wrappers) | No binary artefact available offline; registry reachable but the packages fetch binaries at install time |

Outbound network access in this sandbox is limited to specific hosts (`github.com`, `codeload.github.com`, `api.github.com`, `registry.npmjs.org`, `pypi.org`, `files.pythonhosted.org`); a Redis distribution could not be fetched from any of them.

## 3. What this means for the phase

| Required measurement | Status |
| --- | --- |
| Latency with cache on vs off | **Not-tested** |
| Query count with cache on vs off | **Not-tested** |
| Hit/miss counts and serialisation cost | **Not-tested** |
| Invalidation delay and outbox backlog | **Not-tested** |
| Memory/connection overhead of the cache client | **Not-tested** |
| Invalidation under concurrent updates | **Not-tested** |
| Cache never holds authoritative inventory/payment/authorisation/checkout state | **Tested-passed by code inspection** (see §1) |

No numbers are reported for this item. Any figure would be invented, which the task forbids.

## 4. How to run it when a Redis binary is available

The application already supports it without code changes:

```bash
# terminal 1
redis-server --port 6380 --save '' --appendonly no

# terminal 2 — same disposable database and seed, cache ON
CACHE_ENABLED=true \
REDIS_URL=redis://127.0.0.1:6380 \
node scripts/perf/browser.mjs --skip-build --serve

PERF_BASE_URL=http://127.0.0.1:3101 \
PERF_DATABASE_URL='postgresql://bms:bmspass@127.0.0.1:5436/bms_perf_browser_test?schema=public' \
node scripts/perf/load.mjs

# repeat with CACHE_ENABLED=false on an identical database snapshot
```

For a like-for-like comparison the database must be restored from the same snapshot before each run (the load test writes orders and adjustments), and the same `PERF_LEVELS`/`PERF_PHASE_MS` used. The harness already records latency percentiles, DB commits/buffer hits and server CPU/RSS, which are the dimensions the missing comparison needs.

## 5. Residual risk if Redis stays unmeasured

The outbox design means a Redis outage or a cache bug can only make reads slower or (with a stale entry) serve a stale *display* payload — not corrupt stock, payments or authorisation, because those are read through the database. The unmeasured part is the performance benefit and the invalidation delay under load; both remain open items in `performance-phase2-bottlenecks.md`.
