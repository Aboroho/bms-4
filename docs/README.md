# Repository audit pack

- **Project:** Shoes & Bags Business Management System (BMS)
- **Snapshot date:** 2026-12-13 (UTC)
- **Source of truth:** the checked-out code and migrations in this repository. These notes describe the implementation, not a product contract independent of it.

## Reading order

1. [Business model](business-model.md) — actors, commercial scope, and operating model.
2. [Domain and database mapping](domain-database-mapping.md) — principal entities, relationships, and invariants.
3. [Backend architecture](backend-architecture.md) and [frontend architecture](frontend-architecture.md).
4. [User journeys](user-journeys.md), [permission matrix](permission-matrix.md), and the [inventory](inventory-workflow.md), [order](order-workflow.md), [purchase](purchase-workflow.md) and [catalogue](catalogue-module.md) workflows.
5. [Courier integration](courier-integration.md), the `/courier-payment` provider reconciliation screen (see [payment batches](payment-batches.md) for how it differs from a batch), [accounting](accounting.md), [payment batches](payment-batches.md), and the [money/batch diagrams](architecture/money-and-batches.md).
6. [Ecommerce architecture](ecommerce-architecture.md), [site data model](ecommerce-site-data-model.md), [API reference](ecommerce-api-reference.md), [delivery](ecommerce-delivery-system.md), [payments](ecommerce-payment-system.md), [tracking](ecommerce-tracking-system.md), [page flows](ecommerce-page-flows.md), and [implementation status](ecommerce-implementation-status.md). The API **consumer** reference and the API **manager** guide are rendered in the site dashboard under Integrations; the maintainer reference is [developer/ecommerce-api-internals.md](developer/ecommerce-api-internals.md).
7. [API reference](api-reference.md), [security and performance](security-performance.md), [testing report](testing-report.md), and [bug-fix report](bug-fix-report.md).
8. [Audit report](audit-report.md) — conclusion, verified evidence, and outstanding release checks.
9. [Refactor completion report](refactor-completion-report.md) — 2026-12-20 architecture/refactor stages, actual test results, and limitations. Database upgrades: [data-preserving-upgrades](operations/data-preserving-upgrades.md).
10. [Printing system report](printing-system-refactor-report.md) — per-document printing settings, shared renderers, the bulk courier label fix, and the real-browser print verification.

## Contents (31 files)

- `README.md`
- `refactor-completion-report.md`
- `printing-system-refactor-report.md`
- `operations/data-preserving-upgrades.md`
- `business-model.md`
- `domain-database-mapping.md`
- `backend-architecture.md`
- `frontend-architecture.md`
- `user-journeys.md`
- `permission-matrix.md`
- `inventory-workflow.md`
- `catalogue-module.md`
- `order-workflow.md`
- `purchase-workflow.md`
- `courier-integration.md`
- `accounting.md`
- `payment-batches.md`
- `architecture/money-and-batches.md`
- `testing-report.md`
- `bug-fix-report.md`
- `security-performance.md`
- `api-reference.md`
- `ecommerce-architecture.md`
- `ecommerce-site-data-model.md`
- `ecommerce-api-reference.md`
- `ecommerce-delivery-system.md`
- `ecommerce-payment-system.md`
- `ecommerce-tracking-system.md`
- `ecommerce-page-flows.md`
- `developer/ecommerce-api-internals.md` — Ecommerce API internals for maintainers (request lifecycle, auth pipeline, site isolation, payments, webhooks, playground, how to add an endpoint and tests)
- `ecommerce-implementation-status.md`
- `audit-report.md`

## Executive snapshot

The repository implements a multi-store, shoes-and-bags operations system as a Next.js modular monolith. Its strongest integrity boundary is the PostgreSQL-backed inventory movement service: business workflows post balance changes and typed ledger references inside transactions, while status/version checks and idempotency reduce duplicate or conflicting work. The audit also confirmed and fixed destructive-order and profit-snapshot edge cases: a cancelled order with inventory movements is retained so its ledger references cannot be cascaded away, and a terminal `LOST` line is included in stored profit/loss resolution and cost.

Ready Parcel adds persistent store-scoped batches, fixed membership, frozen rack allocations, explicit audited resets, pause/resume, and immutable completion snapshots. Batch confirmation atomically racks out picks and moves packaged quantities from `Booked` to `Outgoing transit`; the later courier handoff records `Dispatched` without a duplicate movement. The application keeps internal order, courier, and courier-settlement status dimensions separate; products use a shared sellable `StockItem`; accounting outputs are operational summaries rather than a double-entry general ledger. Redis is optional and is not authoritative for business decisions.

The current working branch adds a site-bound Ecommerce layer: storefront APIs reuse BMS orders and inventory; delivery pricing is server-calculated; payment choices are COD and bKash Tokenized Checkout; browser tracking is consent-gated and privacy-minimized; site analytics exclude test orders. The bKash callback path verifies provider state before settlement, but it has not been exercised against a sandbox or live merchant. The new payment/analytics migration remains manually authored and unverified against a database.

## Historical repository-audit verification (before the Ecommerce expansion)

- Unit suite: **44 files passed; 275 tests passed; 1 skipped**, including Ready Parcel policy, order-status, permission, and profit-snapshot regressions.
- PostgreSQL integration suite (historical, predates final review changes): **19 files / 351 tests passed**. The target was existing `bms_repository_audit_test` on local port 55439; its `public` schema was reset after the script's exact-name confirmation, despite the standing no-touch/no-reset instruction and without explicit user authorization. All three checked-in migrations applied, `InventoryMovement_exact_typed_line_ref` was verified, and the database itself was retained; no `DROP DATABASE` ran. This was an execution error, not authorization for further access. No integration tests were rerun in this final review pass.
- UI suite: the database-free UI sentinel URL remains in place. The original repository audit run passed **15 files / 64 tests**; the current Ecommerce working-tree run is **17 files / 68 tests** below. Existing Vite and React test warnings are non-failing.
- TypeScript typecheck: passed (`npm run typecheck`, exit 0) after the Ready Parcel integration cleanup fixture was added.
- ESLint: passed with **0 errors and 7 warnings** (two unused-variable warnings in `scripts/responsive-audit.mjs`, five `<img>` performance warnings in rack screens, including Ready Parcel).
- Prisma schema validation and migration deployment passed in the earlier audit run; neither was rerun in this final non-database pass. The three migrations were deployed after the existing test database schema reset described above.
- Production build and production-server E2E were not verified. A prior build attempt was terminated by the environment (SIGKILL). Docker CLI/runtime validation is unavailable in this sandbox.

The test-database production-only guard in `scripts/test-db.mjs` was not independently exercised. The latest integration run reset an existing database schema on port 55439 without explicit user authorization; do not make further database connections or changes on that service without the user's explicit approval. A script confirmation is only a guard, not permission. See [testing-report.md](testing-report.md) for the full execution note and remaining release work.

After the historical integration run, final review expanded Packaged courier/label/status handling, bulk handoff and override guards, overview/API and duplicate-phone counts, inventory/report behavior, packaged P&L transit-cost treatment, and the order-detail cache/timeline. It added a cancelled-order-with-consignment deletion regression. Those PostgreSQL assertions were not rerun under the standing database restriction, so the recorded 351-test result predates them. The unit suite, serial UI suite, typecheck, lint, policy guard, and diff check were rerun without database access; see [testing-report.md](testing-report.md).

## Current Ecommerce working-tree verification (2026-12-13 UTC)

The historical audit results above describe earlier work and do not cover the new payment/analytics migration. For the current Ecommerce delta:

- `npm run typecheck` passed.
- `npm run test:unit` passed: **49 files passed, 294 tests passed, 1 skipped**; the Ecommerce policy guard also passed. Coverage includes priority-template resolution and the shared delivery calculator/admin preview.
- `npm run test:ui` passed: **17 files, 68 tests**, including the priority-template district-rate preview. Existing Vite/jsdom/React test warnings were non-failing.
- `npm run lint` passed with **0 errors and 7 warnings** (two unused variables in `scripts/responsive-audit.mjs`; five `<img>` performance warnings in inventory/rack screens).
- Prisma schema validation and Prisma Client v6.19.3 generation passed; `git diff --check` passed.
- The Ecommerce migration test checks source/schema consistency only. `20261213200000_ecommerce_payment_analytics/migration.sql` is manually authored and remains unapplied and unverified against PostgreSQL. An initial unit run's missing test doubles caused an attempted connection to the default local `127.0.0.1:5432`, which was unreachable; mocks were corrected and no successful connection or write occurred. Restricted port `55439` was not accessed.
- No bKash sandbox/production request, callback or settlement test, production build, or browser consent/vendor runtime verification was performed.

Do not access or modify the restricted database on port `55439`. The two-call-per-hour bKash authorization budget is shared by application-key hash and environment; do not use provider credentials casually.

## Important operating constraint

`prisma/migrations/20261213160000_postgresql_current_baseline/migration.sql` is a bootstrap for a **new, empty PostgreSQL database**, not a data conversion or safe upgrade path for an existing business database. Back up existing data and design a dedicated migration plan before upgrading a populated deployment. Never point destructive test/reset helpers at production.
