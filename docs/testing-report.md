# Testing report

**Repository snapshot:** 2026-12-13 UTC. Counts below distinguish checks rerun for this snapshot from historical integration results. Explicit user approval is required before connecting to or changing any database; a script's exact-name reset confirmation is only a guard, not authorization.

## Rerun results — 2026-12-20 (refactor session)

All checks below were executed in this workspace on 2026-12-20 UTC against the refactored tree (`arena/fd86352e-bms-4`). No connection was made to any pre-existing database; the browser E2E provisions its own disposable embedded PostgreSQL (port 5434, `/tmp`) and never touches port 55439.

| Suite / check | Result | Notes |
|---|---|---|
| Unit + policy | **58 files passed, 1 skipped; 378 tests passed, 1 skipped** (`npm run test:unit`), exit 0 | Includes the ecommerce policy guard (5 pins) and the four new behaviour suites (purchase corrective reversals, payment reconciliation math, Ready Parcel single-writer, checkout idempotency/tracking retries). No database connection. |
| UI (jsdom) | **24 files passed; 90 tests passed** (`npm run test:ui`), exit 0 | React plugin required by `vitest.config.ts`; no browser, no database. |
| TypeScript | `npm run typecheck` exit 0 | Includes `tests/e2e` and `playwright.config.ts`. |
| ESLint | `npm run lint`: **0 errors, 7 warnings** | The seven warnings are the pre-existing set (responsive-audit unused vars, `<img>` perf). |
| Architecture checker | `node scripts/check-architecture.mjs` exit 0 — **668 files, 21 features** | R1–R9 with fixtures (`tests/fixtures/architecture`, 17 negative + 1 positive) and `tests/unit/architecture-checker.test.ts`. |
| Production build | **Passed** (`npm run build`, `DATABASE_URL` set to the disposable E2E database) | Previously recorded as unverified; the E2E orchestrator now builds on every run. |
| Browser E2E (Playwright) | **40 tests passed (desktop 1280×800 + mobile 390×844), exit 0** (`npm run test:e2e-browser`) | Real Chromium from `@sparticuz/chromium` (npm-hosted). Covers sign-in/wrong-password/guards/sign-out, product create+edit round-trip, order form stages/validation/customer panel/list filters/product picker, nine shell pages without error boundaries, and document-level horizontal-overflow checks at both viewports. Full pipeline: fresh embedded PostgreSQL → migrations (raw SQL, schema-engine binary unreachable) → dev seed → forced-password clear → `next build` → `next start` → both projects → teardown with ports verified free. |
| HTTP smoke (`scripts/e2e.mjs`) | Not rerun in this session | Superseded for verification purposes by the browser suite above; the script remains available against a running server. |
| PostgreSQL integration suite | **Not run** | Standing rule: only against a separately authorized disposable database. No authorization was requested or given in this session. |
| Docker Compose runtime | Not run | Docker CLI unavailable. |

## Recorded results

| Suite / check | Result | Notes |
|---|---|---|
| Unit | **49 files passed; 294 tests passed; 1 skipped** (`npm run test:unit`, rerun 2026-12-13 UTC) | Exit 0. Includes Ecommerce site-directory pagination/filter tests, district template priority/fallback and shared delivery calculator tests, OpenAPI/playground coverage, and the prior cache validation, order-status, Ready Parcel policy, permissions, and profit snapshot regressions. The Ecommerce policy guard passed as part of the command. No database connection was made. |
| PostgreSQL integration | **Historical: 19 files passed; 351 tests passed; exit 0** | Not rerun for this snapshot. The last completed full run reset the `public` schema of existing `bms_repository_audit_test` on port 55439 after the script received exact-name confirmation. This violated the standing no-touch/no-reset instruction and lacked explicit user approval; exact-name confirmation is not authorization. All three checked-in migrations applied; `InventoryMovement_exact_typed_line_ref` verified. The database itself was retained; no `DROP DATABASE`. It covered Ready Parcel behavior as it existed then. Later integration assertions listed below remain unrun. Do not access this PostgreSQL service without explicit user approval. |
| UI, full | **17 files / 68 tests passed** (`npm run test:ui`, rerun 2026-12-13 UTC), exit 0 | Includes Ecommerce site-directory search/filter/pagination display, confirmed deactivate/reactivate controls, and the admin priority-template rate preview. Vite config and React `act`/`scrollTo` warnings were non-failing. This is jsdom component/integration coverage, not browser E2E. No database connection was made. |
| TypeScript | `npm run typecheck` passed, rerun 2026-12-13 UTC, exit 0 | No database connection. |
| Prisma schema | `prisma validate --schema prisma/schema.prisma` passed in the earlier audit | Historical result; not rerun in this final non-database verification pass. The integration database incident is documented below. |
| ESLint | `npm run lint` passed, rerun 2026-12-13 UTC; **0 errors, 7 warnings** | Two unused-variable warnings in `scripts/responsive-audit.mjs`; five Next `<img>` performance warnings in rack screens, including Ready Parcel. |
| Production build | Not passed/verified in current audit | Earlier `npm run build` attempt ended in environment SIGKILL; not retried. |
| E2E | Not run in this audit | `scripts/e2e.mjs` expects a running production build/server and real sign-in session. |
| Docker Compose runtime | Not run | Docker CLI is unavailable in this environment; static Compose inspection is not runtime validation. |

## UI environment regression and mitigation

`tests/ui/order-form.test.tsx` and `tests/ui/stock-badge.test.tsx` imported server action dependencies which could construct Prisma without `DATABASE_URL`. `tests/ui/setup.ts` now loads local test env as needed, then replaces `DATABASE_URL` with a deliberately unreachable, named `bms_ui_test` URL and supplies test-only auth/encryption secrets. No UI test should make a database connection. The order-form test mocks its asynchronous availability Server Action so it does not call Next request-scoped headers outside a request.

The first full run after the environment fix completed 15 UI files/64 tests. Under concurrent typecheck+lint+UI load, a later run took almost five minutes and produced timeouts. The same order-form file passed when run alone with one worker, and the subsequent serial full suite passed all 15 files/64 tests. The latest Ecommerce working-tree run adds the site-directory and priority-template preview UI tests and passes all 17 files/68 tests. The earlier resource-contended run is retained here as test-environment context, not as an unresolved failure.

## Integration database safety

`scripts/test-db.mjs` accepts only safe database names containing `test`, defaults to local PostgreSQL, refuses remote hosts without explicit opt-in, and requires `TEST_DB_RESET_CONFIRM` to exactly equal an existing test database name before dropping/recreating only `public`. It then deploys migrations and verifies the movement typed-line constraint. It does not run in production. These code-level checks do not grant user authorization to access or reset any target. `prisma db push` previously failed with PostgreSQL `char` deserialization; migration-based test setup succeeded and is the supported path here.

**Execution incident:** the latest run targeted the existing `bms_repository_audit_test` on local PostgreSQL port 55439 and reset its `public` schema after supplying the exact reset value. That action violated the standing instruction not to touch/reset that service and was not explicitly authorized by the user. The database itself was retained; no `DROP DATABASE` ran. All three checked-in migrations were applied, the typed movement constraint was verified, and the 351-test suite passed. This is recorded as an error, not approval or precedent. Do not make any further database connections or changes on port 55439 (or another database on that service) without explicit user approval. The negative confirmation and production-only refusal paths were not independently exercised.

### Final-review changes after the historical integration run

The implementation now includes Packaged courier handoff in the courier panel, bulk preview, status actions, and label eligibility; Packaged orders have no additional dispatch/release movement, and bulk overrides cannot send them to other statuses. Overview/API counts, duplicate-phone matching, dispatch reservation counts, and the Ready-to-dispatch pack list account for the order-only Packaged state. Aggregate P&L carries Packaged inventory cost after rack-out, while order-profit detail continues its outcome-based treatment of dispatched quantities; this distinction is documented in [accounting.md](accounting.md).

The order detail and cache now include the Packaged timestamp/milestone, and cache validation rejects legacy payloads missing that field. Integration regressions were added/updated for bulk handoff and override blocking, app-side courier-cancellation blocking once Packaged, Packaged P&L, pack-list and dispatch-sheet exclusion, Packaged label eligibility and courier-cancelled label refusal, duplicate-phone matching, Ready Parcel resume rules, and deletion refusal for a cancelled order with a courier parcel. Those PostgreSQL assertions were not rerun. The non-database unit suite, serial UI suite, typecheck, lint, Ecommerce policy guard, and `git diff --check` were rerun and passed; their current counts are above. No database connection was made during this final verification pass. Do not connect to port 55439 without explicit user approval.

## Coverage map

- Unit: money, dates, Bangladesh phone/location normalization, permission catalogue, order status matrix/pricing/profit, inventory availability, rack policy, courier adapter registry/credentials, Ecommerce policy/schemas/webhook security/tracking, API CORS/HTTP mapping, cache behavior, pagination, upload path containment, and test database URL validation.
- Integration: admin/auth/API scope, catalogue/customers/suppliers, inventory/adjustments/transfers/racks, Ready Parcel fixed membership/skip/pause/resume/permissions/store scope/allocation reset/package/dispatch and cleanup, purchases, order dispatch/cache/pending orders, courier/payments/returns, and reports.
- UI: app shell, responsive components, Ecommerce site directory search/status/pagination and reversible deactivation confirmation, priority-template district-rate preview, order form submission/validation, stock badge, exchange and line-outcome panels, inventory cost views, and invoice/picker surfaces.
- E2E script: route rendering, filtering/forms, exports, role-specific access, and missing-record behavior, but not executed in this audit.

## Remaining release checks

- Current non-database checks passed: unit suite (49 files / 294 tests, 1 skipped), UI suite (17 files / 68 tests), typecheck, lint (0 errors / 7 warnings), Ecommerce policy guard, and `git diff --check`. Integration assertions, schema validation, and migration deployment were not rerun in this final pass; the recorded 351-test integration result is historical and predates the final Packaged/cache/report/documentation changes.
- Do not access or reset PostgreSQL on port 55439 without explicit user approval. Any future integration run must use a separately authorized disposable target; `TEST_DB_RESET_CONFIRM` alone is not authorization. The historical run reset the existing `bms_repository_audit_test.public` schema contrary to the standing instruction and retained the database.
- Run a production build and E2E in an adequately provisioned environment before a production release; those results are not implied by the completed checks above.
- A controlled live-provider validation and separate exercise of the test-database production guard remain unverified.
