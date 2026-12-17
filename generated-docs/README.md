# Repository audit pack

- **Project:** Shoes & Bags Business Management System (BMS)
- **Snapshot date:** 2026-12-13 (UTC)
- **Source of truth:** the checked-out code and migrations in this repository. These notes describe the implementation, not a product contract independent of it.

## Reading order

1. [Business model](business-model.md) — actors, commercial scope, and operating model.
2. [Domain and database mapping](domain-database-mapping.md) — principal entities, relationships, and invariants.
3. [Backend architecture](backend-architecture.md) and [frontend architecture](frontend-architecture.md).
4. [User journeys](user-journeys.md), [permission matrix](permission-matrix.md), and the [inventory](inventory-workflow.md), [order](order-workflow.md), and [purchase](purchase-workflow.md) workflows.
5. [Courier integration](courier-integration.md) and [accounting](accounting.md).
6. [API reference](api-reference.md), [security and performance](security-performance.md), [testing report](testing-report.md), and [bug-fix report](bug-fix-report.md).
7. [Audit report](audit-report.md) — conclusion, verified evidence, and outstanding release checks.

## Contents (17 files)

- `README.md`
- `business-model.md`
- `domain-database-mapping.md`
- `backend-architecture.md`
- `frontend-architecture.md`
- `user-journeys.md`
- `permission-matrix.md`
- `inventory-workflow.md`
- `order-workflow.md`
- `purchase-workflow.md`
- `courier-integration.md`
- `accounting.md`
- `testing-report.md`
- `bug-fix-report.md`
- `security-performance.md`
- `api-reference.md`
- `audit-report.md`

## Executive snapshot

The repository implements a multi-store, shoes-and-bags operations system as a Next.js modular monolith. Its strongest integrity boundary is the PostgreSQL-backed inventory movement service: business workflows post balance changes and typed ledger references inside transactions, while status/version checks and idempotency reduce duplicate or conflicting work. The audit also confirmed and fixed destructive-order and profit-snapshot edge cases: a cancelled order with inventory movements is retained so its ledger references cannot be cascaded away, and a terminal `LOST` line is included in stored profit/loss resolution and cost.

Ready Parcel adds persistent store-scoped batches, fixed membership, frozen rack allocations, explicit audited resets, pause/resume, and immutable completion snapshots. Batch confirmation atomically racks out picks and moves packaged quantities from `Booked` to `Outgoing transit`; the later courier handoff records `Dispatched` without a duplicate movement. The application keeps internal order, courier, and courier-settlement status dimensions separate; products use a shared sellable `StockItem`; accounting outputs are operational summaries rather than a double-entry general ledger. Redis is optional and is not authoritative for business decisions.

## Verification at this snapshot

- Unit suite: **44 files passed; 275 tests passed; 1 skipped**, including Ready Parcel policy, order-status, permission, and profit-snapshot regressions.
- PostgreSQL integration suite (historical, predates final review changes): **19 files / 351 tests passed**. The target was existing `bms_repository_audit_test` on local port 55439; its `public` schema was reset after the script's exact-name confirmation, despite the standing no-touch/no-reset instruction and without explicit user authorization. All three checked-in migrations applied, `InventoryMovement_exact_typed_line_ref` was verified, and the database itself was retained; no `DROP DATABASE` ran. This was an execution error, not authorization for further access. No integration tests were rerun in this final review pass.
- UI suite: the database-free UI sentinel URL remains in place. The latest serial full run passed **15 files / 64 tests**; existing Vite and React test warnings are non-failing.
- TypeScript typecheck: passed (`npm run typecheck`, exit 0) after the Ready Parcel integration cleanup fixture was added.
- ESLint: passed with **0 errors and 7 warnings** (two unused-variable warnings in `scripts/responsive-audit.mjs`, five `<img>` performance warnings in rack screens, including Ready Parcel).
- Prisma schema validation and migration deployment passed in the earlier audit run; neither was rerun in this final non-database pass. The three migrations were deployed after the existing test database schema reset described above.
- Production build and production-server E2E were not verified. A prior build attempt was terminated by the environment (SIGKILL). Docker CLI/runtime validation is unavailable in this sandbox.

The test-database production-only guard in `scripts/test-db.mjs` was not independently exercised. The latest integration run reset an existing database schema on port 55439 without explicit user authorization; do not make further database connections or changes on that service without the user's explicit approval. A script confirmation is only a guard, not permission. See [testing-report.md](testing-report.md) for the full execution note and remaining release work.

After the historical integration run, final review expanded Packaged courier/label/status handling, bulk handoff and override guards, overview/API and duplicate-phone counts, inventory/report behavior, packaged P&L transit-cost treatment, and the order-detail cache/timeline. It added a cancelled-order-with-consignment deletion regression. Those PostgreSQL assertions were not rerun under the standing database restriction, so the recorded 351-test result predates them. The unit suite, serial UI suite, typecheck, lint, policy guard, and diff check were rerun without database access; see [testing-report.md](testing-report.md).

## Important operating constraint

`prisma/migrations/20261213160000_postgresql_current_baseline/migration.sql` is a bootstrap for a **new, empty PostgreSQL database**, not a data conversion or safe upgrade path for an existing business database. Back up existing data and design a dedicated migration plan before upgrading a populated deployment. Never point destructive test/reset helpers at production.
