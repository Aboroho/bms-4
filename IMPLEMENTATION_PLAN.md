# Implementation plan

The repository was empty, so this is a greenfield build. The application is a single Next.js modular monolith backed by MySQL/MariaDB and Prisma. Business calculations and mutation invariants live in server-only feature services; pages and server actions are thin.

## Milestones

- [x] Inspect repository and establish a strict TypeScript/Next.js toolchain.
- [x] Foundation: Prisma schema, database setup, Better Auth sessions, explicit permissions/store access, activity log, responsive shell, environment and deployment docs.
- [x] Catalog and costing: product/variant management, inherited/manual current cost, immutable cost history, catalog settings.
- [x] Inventory and purchasing: balance/ledger, adjustments, transfers, supplier management, purchases and receipt batches.
- [x] Customers and order lifecycle: store-scoped customer matching, customer snapshots, exact money calculations, order creation/reservation/dispatch, idempotency and audit.
- [ ] Courier, returns, exchanges, refunds and payment reconciliation: provider boundary, webhook persistence, stock inspection and settlement records.
- [ ] Dashboard/reports, accessibility/performance pass, and tests for core financial/stock invariants.

The first four milestones are implemented in the application, but database deployment is not yet verified: the generated initial migration has not been applied to a live MySQL/MariaDB database. Existing deployments need a reviewed migration/backfill for non-null fields such as `PurchaseReceipt.requestHash` before upgrading.

## Engineering assumptions

- Use stable Next.js 15, Prisma 6 and MySQL/MariaDB-compatible models for a conservative production baseline.
- Better Auth provides email/password handling and database-backed sessions. Initial users are provisioned via the seed command; public sign-up is disabled by default.
- Business money is stored as `DECIMAL(12,2)` and calculated with decimal arithmetic. Business dates are interpreted in `Asia/Dhaka`.
- No database or secrets are assumed to exist in the development sandbox. The application must show a clear setup state instead of fabricating operational data when MySQL is not configured.
- Keep the first release a usable vertical slice; unconfigured courier credentials must produce an honest unavailable state, never a simulated success.
