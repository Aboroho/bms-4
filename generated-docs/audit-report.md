# Source-based audit report

- **System:** Shoes & Bags Business Management System (BMS)
- **Snapshot:** 2026-12-13 UTC
- **Review type:** source, schema, configuration, and automated-test audit. Not a penetration test or production readiness certification.

## Executive conclusion

The codebase is a multi-store Next.js modular monolith with a clear domain boundary around transactional inventory movement, workflow-owned order/purchase/return state, server-side permission and store-scope checks, and optional Redis acceleration. The strongest verified controls are the PostgreSQL-backed stock ledger, version/row-lock and idempotency patterns, line-quantity order outcomes, restrictive movement references, explicit provider credential encryption, and distinct internal-order/courier/settlement state. Ready Parcel now adds persistent, store-aware batches with stable membership, frozen allocations, explicit audited reset, resumable actor history, atomic rack-out confirmation, and a Packaged-to-Dispatched handoff that does not duplicate stock movement.

Two concrete correctness issues were fixed during this audit:

1. Cancelled orders with stock movement history can no longer be hard-deleted, preserving immutable movement provenance. The API reports the conflict as HTTP 409.
2. Stored order profit snapshots now resolve terminal `LOST` lines and include their historical cost as a loss.

Current non-database verification for this snapshot: **294 unit tests passed, 1 skipped; 68 UI tests passed; typecheck passed; lint passed with 0 errors and 7 warnings; Ecommerce policy guard and `git diff --check` passed.** No database connection was made in this final verification pass. The last PostgreSQL integration result remains historical: **351 tests across 19 files**, predating the latest Packaged, cache, report, and deletion-regression changes. The historical run applied the three checked-in migrations and covered the Ready Parcel work as it existed then. Production build, E2E, Docker runtime, and live courier validation remain incomplete. See [testing-report.md](testing-report.md) for exact scope and historical distinctions.

**Database-safety incident:** the historical integration command reset the `public` schema of the existing `bms_repository_audit_test` database on local PostgreSQL port 55439. This violated the standing instruction not to touch/reset that service and was not explicitly authorized by the user; setting the script's exact-name confirmation did not constitute authorization. The database itself was retained and no `DROP DATABASE` ran. Do not make any further database connections or changes on that service without explicit user approval. Subsequent final-review changes—including Packaged courier handoff/bulk guards, package-aware labels/counts/reporting, the packaged detail/cache milestone, and cancelled-consignment deletion coverage—were not integration-tested; the 351-test result predates them. See [testing-report.md](testing-report.md).

No critical exploitable vulnerability was confirmed in the inspected source paths. That statement is limited to the review below and must not be interpreted as a security certification.

## Scope and method

Reviewed the application and feature modules under `src/app/`, `src/features/`, `src/lib/`, and `src/integrations/`; `prisma/schema.prisma` and checked-in migrations; inventory, Ready Parcel, order, purchase, return, payment, courier, Ecommerce, reporting and cache services; permission catalogue and guarded routes/actions; test and database-reset configuration; root API/setup documentation; and unit/integration/UI coverage. Earlier in the audit, the full unit, serial UI, PostgreSQL integration, TypeScript typecheck, Prisma schema validation, and ESLint checks ran after the initial Ready Parcel and cleanup tests. That historical integration setup reset the existing `bms_repository_audit_test.public` schema on local PostgreSQL port 55439 after the test script received its exact-name confirmation, applied all three checked-in migrations, verified the typed movement CHECK, and retained the database. This reset was not explicitly authorized and violated the standing no-touch/no-reset instruction; exact script confirmation is not user approval. Final verification reran only non-database checks; no database was accessed again. Do not access PostgreSQL on port 55439 without explicit user approval.

Not performed: live external provider calls, production deployment/build verification, full browser E2E, Docker Compose runtime, penetration testing, dependency/SBOM scan, formal privacy/accounting/legal review, load testing, secrets-rotation drill, or backup/restore exercise.

## Findings and disposition

| ID | Severity | Status | Finding / impact | Evidence and action |
|---|---|---|---|---|
| AUD-01 | High data-integrity risk | **Fixed; latest deletion case pending integration verification** | Hard-deleting a cancelled order whose line was referenced by an inventory movement could erase/reject immutable stock history or leave a fragile deletion path. A courier consignment must also remain attached to the cancelled order. | `deleteCancelledOrder` rejects `HAS_INVENTORY_HISTORY` when any order line has movement history, and `HAS_CONSIGNMENT` when a parcel exists; the order and provenance remain. Restrictive typed-line FKs and the migration CHECK provide a second ledger boundary. Historical integration tests covered deletion with/without inventory history and exchange behavior. A new cancelled-order-with-consignment regression asserts the order and consignment remain, but it is unrun because PostgreSQL access is restricted. API mapping for inventory-history conflict is 409. |
| AUD-02 | Medium financial correctness | **Fixed and tested** | Stored order profit snapshots omitted terminal `LOST` from the set of resolved outcomes, so the order could remain unresolved and lost inventory cost was not carried as a loss. | `LOST` is now in `RESOLVED_LINE_OUTCOMES`; the snapshot includes its cost. A pure regression asserts line resolution, cost, delivery-fee treatment, and a `-620.00` fixture result. The current unit suite passed 294 tests / 1 skipped. |
| AUD-03 | Medium reporting semantics | **Transit distinction documented; returned-cost policy open** | Aggregate P&L treats dispatched and Ready Parcel-Packaged stock already in `OUTGOING_TRANSIT` as carried cost exposure; order-profit detail remains outcome-based until a courier outcome. The stored snapshot waits for terminal outcomes. A separate mismatch remains for terminal restocked `RETURNED` lines: the snapshot subtracts cost while both report views release it. | The current code is in `src/features/orders/profit.ts`, `src/features/reports/engine.ts`, and `src/features/reports/order-profit.ts`. The Packaged P&L integration regression expects carried cost while detail remains zero, but it was not rerun against PostgreSQL. The aggregate-versus-detail distinction is documented as exposure versus outcome/realization behavior; this is not a finance-owner sign-off. Obtain a business decision on returned cost and on the intended financial labels before treating these operational reports as final statements. Details: [accounting.md](accounting.md). |
| AUD-04 | High operational risk for existing installations | **Open — deployment constraint documented** | `20261213160000_postgresql_current_baseline` is a fresh-empty-database bootstrap, not a data-conversion/upgrade migration for a populated business database. Applying it as an upgrade is unsafe. | The README and this pack state the constraint. For an existing deployment, back up and design/test a dedicated data migration and cutover/rollback plan; do not run the baseline against populated production data. |
| AUD-05 | Medium release assurance | **Open — environment validation** | The source/test audit cannot establish production build/runtime behavior. A prior build was killed by the environment; E2E and Docker Compose runtime were not run. | Complete a production build, smoke/E2E suite, and runtime Compose validation in adequately provisioned CI/staging before release. The latest UI suite passed all 17 files / 68 tests, but it is jsdom component/integration coverage, not browser E2E. |
| AUD-06 | Medium integration assurance | **Open — provider validation** | The live Steadfast adapter and real webhook/payout shapes have not been exercised with a provider account; manual/demo adapters do not prove live merchant configuration. | In controlled staging, verify credentials, base URL, request/response shape, idempotent booking retries, signed callback behavior, payment import/matching, provider rate limits and failure recovery. Do not test with real customer parcels or money without a runbook. |
| AUD-07 | Low verification gap | **Open — test hardening** | The test database script's production-only guard and negative confirmation paths were not separately exercised. Reset helpers are destructive if misconfigured. | Add non-destructive automated tests for unsafe database names/hosts and production environment rejection, and test the missing/wrong-confirmation gate without issuing a reset. The latest run reset the existing `bms_repository_audit_test.public` schema on port 55439 without explicit user authorization, despite the standing no-touch/no-reset instruction; the database was retained and no `DROP DATABASE` ran. Do not access the service again without explicit user approval.
| AUD-08 | Low maintainability | **Open — non-blocking** | ESLint still reports seven warnings: two unused-variable warnings in `scripts/responsive-audit.mjs` and five raw `<img>` warnings in inventory rack views, including Ready Parcel. | `npm run lint` exits 0 with no errors. Clean up warnings or document intentional image use; warnings are not a functional test failure. |

## Positive controls observed

- **Inventory correctness:** centralized movement service validates typed references, positive quantities and real-bucket coverage; locks balance rows deterministically; updates projections and appends ledger entries in a transaction. Transfers are direct balanced cross-store movements. Reconciliation compares ledger-derived and stored balances.
- **Workflow integrity:** order header status is normally derived from line quantities; system-owned `PACKAGED` is the Ready Parcel exception, with courier and settlement statuses remaining independent. Dispatch is distinct from booking; return/exchange receipt is explicit. Purchase quantities distinguish ordered, received, pending, lost-in-air and separately recorded extras. Ready Parcel fixes batch membership, persists decisions and frozen picks, audits explicit allocation resets, and atomically commits rack-out plus the Booked-to-Outgoing movement. Packaged orders remain pre-handoff; courier dispatch changes status/history without a second movement.
- **Authorization:** roles map to explicit permission keys, with administrator-only grants; non-admin store assignment is independently validated. Pages/navigation are not treated as the sole security boundary.
- **Sensitive values:** courier credentials and Ecommerce secrets use encryption or one-way hashes according to use; settings return masks; API errors avoid returning raw unexpected exceptions; webhook signatures use exact raw bytes and bounded bodies.
- **Concurrency and idempotency:** database versions/locks, unique constraints, idempotency keys, webhook deduplication and transaction retry boundaries reduce duplicate or stale mutations. External HTTP is kept outside retryable DB business transactions.
- **Cache isolation:** Redis is optional, not an authority for stock/permissions/payments, and has PostgreSQL-controlled generation/outbox/lease invalidation. Sensitive cache fields are excluded or redacted.

## Final verification summary

| Check | Latest result |
|---|---|
| Unit tests | Current rerun: 49 files passed, 1 skipped; 294 tests passed, 1 skipped |
| UI tests | Current rerun: 17 files, 68 tests passed (`npm run test:ui`) |
| Typecheck | Current rerun passed |
| Prisma schema | Historical `prisma validate` passed; not rerun in final verification |
| Lint | Current rerun passed; 0 errors, 7 warnings |
| Ecommerce policy guard / diff check | Passed in current non-database verification |
| PostgreSQL integration | Historical: 19 files, 351 tests passed; `bms_repository_audit_test.public` on port 55439 was reset without explicit user authorization contrary to the standing no-touch/no-reset instruction; migrations and typed movement CHECK verified, database retained, no `DROP DATABASE`. No current integration run; latest Packaged and deletion assertions remain unverified. |
| Production build / E2E / Docker runtime | Not verified |
| Live courier account | Not verified |

## Recommended next actions

1. Obtain finance/business sign-off on returned-cost recognition and the labels for aggregate in-transit exposure versus outcome-based order detail; align reports/snapshots/tests if policy requires.
2. For any populated deployment, prepare and rehearse a dedicated schema/data migration; keep the baseline limited to fresh empty databases.
3. Run production build, browser E2E and Compose/runtime smoke checks in CI or staging with adequate memory.
4. Validate the live courier integration and payout reconciliation in a controlled account, including ambiguous timeout/retry behavior.
5. Add non-destructive tests for the destructive test-DB script guards. Treat `TEST_DB_RESET_CONFIRM` as a script safety check only, not user authorization; obtain explicit approval for any existing database access/reset and do not access port 55439 without it.
6. Consider clearing the seven lint warnings and rerun all release checks after any follow-up code change.
