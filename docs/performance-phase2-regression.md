# Phase 2 — Full regression report

Status labels: **Tested-passed**, **Tested-failed**, **Not-tested**, **N/A**.

All suites were run on branch `arena/fd86352e-bms-4` at the Phase-2 commit range (`1b131ea`, `b3b6c86`, `e08ff71`). Rows marked *(pre-reset)* were executed before the sandbox workspace was reset mid-session; the application source at that moment is byte-identical to the committed source (the only later edits were removal of unused identifiers in `tests/perf` and `scripts/perf`, which are not part of the application build or of any runtime path).

## 1. Suite results

| Suite | Command | Result | Status |
| --- | --- | --- | --- |
| Type check | `rm -rf .next/types && npx tsc --noEmit` | 0 errors *(pre-reset)* | **Tested-passed** |
| Lint | `npm run lint` | 0 errors, 9 warnings (baseline: the same 9 pre-existing `<img>`/unused-variable warnings) | **Tested-passed** |
| Unit + architecture + ecommerce policy hook | `npm run test:unit` | **411 passed, 1 skipped** (412) *(pre-reset)* | **Tested-passed** |
| Ecommerce policy guard | `npm run verify:ecommerce-policy` | 5/5 pinned policy files unchanged, ledger/outbox hooks additive | **Tested-passed** |
| UI | `npm run test:ui` | **90 passed** across 24 files *(pre-reset)* | **Tested-passed** |
| Integration | `npx vitest run --config vitest.integration.config.ts` (fresh `bms_integration_test`) | **394 passed** across 21 files *(pre-reset)* | **Tested-passed** |
| Performance budgets | `PERF_DATABASE_URL=… node scripts/perf/run.mjs` | **5/5 passed** *(pre-reset)* | **Tested-passed** |
| Production build | `npm run build` | compiled successfully; 48 routes; ~23–43 s *(pre-reset)* | **Tested-passed** |
| Browser E2E, production phase | `node scripts/e2e-browser.mjs` | **57 passed, 1 failed** — see §2 | **Tested-failed** |
| Browser E2E, courier (dev-server) phase | same run | **1 passed, 1 failed** — see §2 | **Tested-failed** |
| Concurrency / pool | `node scripts/perf/load.mjs` | 4 read phases + mixed writes clean; reservation safety passed (`performance-phase2-concurrency.md`) | **Tested-passed** |
| Browser perf, desktop + mobile | `node scripts/perf/browser.mjs` | 20 screens × 2 conditions per project, all measured; final desktop run 0 HTTP errors, 0 console errors | **Tested-passed** |

Perf-budget query counts are unchanged from Phase 1, i.e. no query multiplied:

```
[perf-budget] perf/orders-list queries=15
[perf-budget] perf/order-status-counts queries=1
[perf-budget] perf/courier-payment-list queries=7
[perf-budget] perf/customer-list queries=6
[perf-budget] perf/availability queries=1
```

## 2. The two browser-E2E failures

| # | Test | Failure | Reproduction status |
| --- | --- | --- | --- |
| 1 | `[mobile]` `tests/e2e/orders/creation.spec.ts:160` — "double-submitting the create form yields exactly one order" | `Test timeout of 240000ms exceeded`; the URL *had* changed to the new order (`/orders/cmxw9urp5002cehnzooag7mmm`) but `body.innerText` was empty when the test timed out, i.e. the navigation completed and the page never finished rendering. The desktop variant of the same test passed in 6.6 s | **Not-tested** — could not be re-run: the workspace reset removed the generated Prisma client and `prisma generate` cannot download its engine (`binaries.prisma.sh` is outside the sandbox allowlist), so neither the app nor the E2E harness can start |
| 2 | `[mobile]` `tests/e2e/orders/courier.spec.ts:16` — "courier booking records a consignment without touching order status" | `page.goto('/login')` hit the 150 s timeout on the `next dev` server; the desktop variant passed in 1.0 min | **Not-tested** — same blocker |

Both failures are mobile-only timeouts, in a run where the same specs passed on desktop, and the second is a plain navigation timeout on a dev server that was compiling on a 2-vCPU box. The likely explanation is environment/CPU starvation rather than a product regression — but that is an inference, and the task forbids presenting inferences as measurements. They are therefore recorded as **Tested-failed** with the exact errors, and re-running them is the first item on the follow-up list.

They cannot be attributed to any Phase-2 change: the production-phase tests that exercise the changed code all passed, including inventory lists and the adjusted ordering paths (unit, UI and 394 integration tests include the movement/activity read models).

## 3. Old-versus-new comparison for the changed business queries

Two application changes were made in this phase; both are covered.

### 3.1 Deterministic ordering on movement/activity lists (`b3b6c86`)

| Check | Old ordering (`createdAt DESC`) | New ordering (`createdAt DESC, id DESC`) |
| --- | --- | --- |
| Ordering ties in the 80 000-row `InventoryMovement` table | 180 timestamps shared by >1 row → page boundaries not reproducible | Ties broken by `id`, total order |
| Five 50-row pages | — | 250 rows, **250 unique ids**, exactly equal to the first 250 rows of the compound ordering (`matchesTop250: true`) |
| Result-set content | same rows | same rows — only the order of tied rows is fixed; no filter, scope or projection changed |
| Integration coverage | — | 394 integration tests pass, including the movement and activity read models |

### 3.2 Inventory "Adjust" links (`1b131ea`)

UI-only change: `href` values. No query, transaction, permission or calculation touched. Verified by the post-fix browser run (0 HTTP 4xx, 0 console errors on all 20 screens) and by the production build.

## 4. Business invariants explicitly re-verified

| Invariant | Evidence | Status |
| --- | --- | --- |
| Inventory movements: ledger append-only, balances consistent | 394 integration tests (movement/balance suites) + reservation-safety test (5 Available, 7 concurrent confirmations → 5 succeed, 2 rejected, no negative balances) | **Tested-passed** |
| Order transitions obey the matrix | desktop E2E "status transitions obey the allowed matrix in UI and backend" passed (11.3 s) | **Tested-passed** |
| Financial calculations exact | integration report tests assert exact currency strings (`collected 1060.00`, `profit 460.00`, …) + Phase-2 independent Decimal equality for the sales aggregate | **Tested-passed** |
| Payment associations preserved | integration payment/reconciliation suites passed; report `payment-reconciliation` returns HTTP 200 with 750 rows | **Tested-passed** |
| Permissions and store scoping untouched | architecture checker (inside `test:unit`), API permission tests (integration), `@permissions` E2E tests passed on desktop and mobile | **Tested-passed** |
| Ecommerce policy frozen | `verify:ecommerce-policy` 5/5 | **Tested-passed** |

## 5. What could not be run after the workspace reset

| Suite | Why | Status |
| --- | --- | --- |
| Browser E2E re-run | `prisma generate` needs `schema-engine` from `binaries.prisma.sh`; the host is outside the sandbox allowlist and the pre-generated client was removed with the workspace | **Not-tested** |
| `npm run build` / `tsc` re-run on the final commit | same missing generated client | **Not-tested** (both passed pre-reset; no application source changed afterwards) |
| `npm run db:seed:dev`, integration suites, perf suites | depend on the same client | **Not-tested** |

This is an environment limitation, not a code result. `npm run db:generate` was attempted three times and failed each time with the same TLS/allowlist error.

## 6. Net assessment

- Every runnable suite passes, with query counts and budget assertions unchanged from Phase 1.
- The only red results are two mobile browser-E2E timeouts that could not be reproduced or dismissed because the environment lost its Prisma engine.
- No business rule, migration, ledger, order-lifecycle, financial or permission path was modified in this phase; the two application changes are an ordering tiebreaker and six `href` values.
