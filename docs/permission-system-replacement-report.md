# Permission system replacement — completion report (spec §16)

Date: 2026-12-19 · Branch: `arena/fd86352e-bms-4` · Demo: `admin@bms.local` / `Admin@12345` · `staff@bms.local` / `Staff@12345`

## What shipped (spec §1–§16)

| Spec | Deliverable | Status |
| --- | --- | --- |
| §1–§3 | Two-scope catalogue: 145 keys (47 GLOBAL / 98 STORE), each with `scope`, `riskLevel` (STANDARD/ELEVATED/SYSTEM), `accessMode` and `dependencies` (`allOf`/`anyOf` with dependency scopes). `src/lib/permissions/catalogue.ts` is the single source of truth; `docs/permission-matrix.md` is generated from it. | ✅ |
| §4–§5 | Phase-2 schema: `UserStoreRole`, store-scoped `CourierAccount`/`CourierPayment`/`OrderPaymentAssociation`, legacy assignment tables (`UserStore`, `UserOrderStore`, `UserStockView`, `Role.isAdministrator`, `User.primaryStoreId`, `ProductVariant.cost`) deleted. Single baseline migration `prisma/migrations/20261219120000_init` + adoption script `docs/sql/permission-baseline-adoption.sql`. | ✅ |
| §6–§7 | Authorize engine (`can`/`canInStore`/`requirePermission` two-arg guards, `evaluateDependencies`, `resolveStoreScopes`) and the two-arg action guards `globalAction`/`storeAction` (`src/lib/action-guard.ts`). **Denial outranks validation**: permission is checked before schema parsing, so an unpermitted caller probing with invalid payloads receives `FORBIDDEN`, never validation feedback. | ✅ |
| §8 | Stock page aggregates `inventory.stock.view` stores; Inventory page aggregates `inventory.view` stores (separate sets; business-wide buckets are never multiplied). Product detail `current (aggregate)` shows `x (y)` in the order picker (`order-picker-stock-hint.tsx`), per-store On hand + business-wide total on the Inventory tab. | ✅ |
| §9 | Nav visibility per store-scoped keys (`visibleGroups`); order-creation entry requires an order store. | ✅ |
| §10 | Admin role/user management (`src/features/admin/**`): SYSTEM and ELEVATED gates, `assertRolePrerequisites`, `SELF_LOCKOUT`/`LAST_ADMINISTRATOR`/`ROLE_SCOPE_IMMUTABLE`/`SYSTEM_ROLE_LOCKED`/`VERSION_CONFLICT`. | ✅ |
| §11 | Report gates: `REPORT_FAMILY_KEYS` (no `reports.view` key), `canRunReport`/`runReport`/`scopeReportFilters` in `report-engine.ts`. | ✅ |
| §12 | `docs/permission-matrix.md` (regenerated), `docs/permission-adoption-procedure.md` (deploy-vs-direct-SQL paths, `_prisma_migrations` registration, production `mustChangePassword` rotation). | ✅ |
| §13 | Migration reset + seeds: fresh databases run the baseline; existing databases adopt via `docs/sql/permission-baseline-adoption.sql`. `prisma/seed.ts` / `scripts/seed-production.ts` ship the SYSTEM role templates, prune non-catalogue keys, and set `mustChangePassword` false (dev) / true (production). | ✅ |
| §14 | Test suites: `tests/integration/permission-invariants.test.ts` (order-creation invariants incl. forged body and forged `bms_store` cookie; per-store isolation; API denial logging with `PERMISSION_DENIED` activity rows), the e2e infra permission probe, and the factory forging helpers (`globalPermissions`/`storePermissions` verbatim). | ✅ |
| §15 | Build green; migration-reading unit tests pinned to the baseline. | ✅ |
| §16 | This report. | ✅ |

## Verification (2026-12-19)

| Suite | Result |
| --- | --- |
| `tsc --noEmit` | clean |
| Unit (`npx vitest run tests/unit`) | **485 passed** / 1 skipped |
| UI (`vitest.ui.config.mts`) | **167 passed** |
| Integration (`vitest.integration.config.ts`) | **513 passed** (28 files, incl. the 8 new §14 invariant tests) |
| HTTP smoke (`scripts/e2e.mjs`) | **187 passed** / 1 skipped / 0 failed |
| Browser e2e (`npm run test:e2e:browser`, disposable DB + production build + dev courier phase) | Production phase **82 passed / 1 failed / 1 skipped**; courier phase **1/1 passed**. The single failure — `orders/creation.spec.ts` "double-submitting the create form" on mobile — was a load-induced stall (the run's mid-suite 170 s Postgres checkpoint); the test passes in isolation in ~6 s on three consecutive runs and passed on desktop in the same suite run. |
| Demo verification (`.tmp-verify/demo-check.mjs`, live preview) | **15/15** |
| Live preview smoke | 187 passed / 0 failed |

## Fixes landed in the e2e phase (this report's scope)

- **Action-guard ordering** (`src/lib/action-guard.ts`): permission check moved before schema validation (both guards), with an authoritative re-check on the parsed target store; raw input is only fail-closed sniffed for the early denial. Pinned by the e2e infra probe and the new §14 suite.
- **Trusted origins** (`src/lib/auth/index.ts`): loopback dev/test origins (3003, 3100) added — CSRF-safe (a remote page cannot forge a loopback Origin); the HTTP smoke's auth posts were being rejected by Better Auth's origin check.
- **Invoice print documents**: money now renders through `formatMoney` (`৳3,040.00`) in the normal and thermal documents (unit price, discounts, line totals, all totals rows) instead of bare decimals.
- **Tap targets**: bulk-bar action buttons bumped to `min-h-11` (44 px) on touch viewports per the responsive contract.
- **Stale e2e contracts realigned**: `/payments` → `/courier-payment` rename, order-list card disclosure (`data-order-card-disclosure`) instead of table-row expand, sentence-case tab labels, order-detail section tabs on every viewport (the phone picker was deliberately replaced by a scrollable tab strip — `order-detail-tabs-shell.tsx`), search placeholder "Order no, phone or name", invoice/timeline source checks pointed at their component files, `createShippingOrder` timeout tolerant of dev-server first compiles.
- **E2E fixtures modernized**: scope-split roles (`Role.scope` + companion global role), `UserStoreRole` assignments, no `ProductVariant.cost`, per-store `CourierAccount` conflicts.

## Notes and standing caveats

- The generated `docs/permission-matrix.md` must be regenerated (or hand-synced) when `catalogue.ts` changes.
- Pre-existing open items from the courier-payment task remain open (same-store validation in `setPaymentOrderIncluded`/`unallocatePayment`; hiding multi-store provider payment totals when the user cannot see every included store).
- `prisma migrate deploy`/`status` run through the JS schema engine and the `@prisma/adapter-pg` driver adapter; `scripts/prisma-pg-catalog.ts` shims the adapter's missing catalog-type mapping (`name` and friends) so migrate commands work — see `docs/permission-adoption-procedure.md` for the exact working surface and the direct-SQL fallback.
