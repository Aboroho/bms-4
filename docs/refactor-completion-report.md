# Refactor completion report — `arena/fd86352e-bms-4`

**Date:** 2026-12-20 UTC · **Branch:** `arena/fd86352e-bms-4` (branched from `d854279` of `arena/3d5a94ec-bms-4`) · **Prettier:** not introduced (per instruction).

## Outcome in one paragraph

The BMS-4 app was improved for architecture and maintainability without changing business behaviour: App Router pages now delegate to feature-owned query modules, the architecture checker enforces nine dependency rules with fixtures, eleven heavy files (frontend hooks/tabs/pickers and backend workflows/commands plus the 911-line API dispatcher) were decomposed with their transaction boundaries preserved, four behaviour-level test suites were added, and a real-browser E2E suite (40 tests, desktop + mobile) now runs end-to-end against a disposable embedded database. All business-policy pins are unchanged; every verified commit was pushed to the branch.

## Stage-by-stage results

| Stage | What was done | Evidence |
|---|---|---|
| 2 Baseline | `npm ci --ignore-scripts` + Prisma stub, typecheck, lint, unit/UI suites, architecture checker, ecommerce policy, build, `git diff --check` recorded before refactoring | Session log; baseline numbers carried into later comparisons |
| 3 App Router boundaries | Direct Prisma/valuation/movement reads moved out of `products/[id]`, `purchases/[id]` (InventoryBalance + receipt-correction availability), and `(dashboard)/layout.tsx` unread count (→ notifications feature); payment and other detail pages audited; notifications module routed through application commands/queries; server actions own authentication/validation | Pages keep auth, params, read-model loading, presentation; architecture checker green |
| 4 Checker hardening | `scripts/check-architecture.mjs` enforces R1–R9: no `@prisma-client`/`@lib/db` runtime imports from `src/app`, UI cannot import db/application/infrastructure, domain purity, approved public cross-feature interfaces, relative-import bypass ban, no feature→`src/app`, shared barrels hide server-only modules, circular deps. Paths normalized (not string matching) | 17 negative + 1 positive fixtures under `tests/fixtures/architecture`, `tests/unit/architecture-checker.test.ts`, canonical rules in `docs/architecture/dependency-rules.md` |
| 5 Decomposition | Frontend: `use-order-form.ts`, `order-detail-tabs.tsx`, `order-product-picker-views.tsx`, large product/purchase/payment pages. Backend: `ready-parcel.ts` (912), `receipt-corrections.ts` (963), `payment-sync.ts` (913) — **transaction boundaries preserved** (one `withTransaction` per operation, no nested transactions). Ecommerce: `event-tracking`/`payments` split; `steadfast.ts` (971) split into transport/normalize/booking/booking-ops/tracking-ops/payment-ops/misc-ops with provider code inside the integration boundary. `lib/api/v1/queries.ts` (911) → feature-organized dispatcher with `api-query-shared.ts` + `api-queries-*` | All files now ≤ ~600 lines (feature files 31–204); dispatcher switch/envelopes/permissions/errors byte-identical; unit+UI+arch green per commit |
| 6 Feature-structure review | `auth/server/store.actions.ts` reviewed: 18 lines, active-store cookie selection only; store-record CRUD lives in `admin` (`listStores`, admin commands) — coherent ownership, **no reorganization performed** | This report |
| 7 Regression tests | Four new behaviour suites: `purchase-corrective-reversals`, `payment-reconciliation-math` (missing ≠ 0, matching keys), `ready-parcel-single-writer` (single-writer/atomicity/reversals), `ecommerce-checkout-idempotency` (scoped idempotency key, request-hash conflicts, tracking retries) | Unit: **58 files / 378 tests pass (1 skip)** |
| 8 Browser E2E | Real Chromium (`@sparticuz/chromium`, npm-hosted) + Playwright: sign-in/out/guards, product create+edit round-trip, order form stages/validation/customer panel/list filters/picker, nine shell pages without error boundaries, no document-level horizontal overflow at 1280px and 390px. Orchestrator `scripts/e2e-browser.mjs` = fresh embedded PostgreSQL (port 5434) → migrations → seed → build → serve → both projects → teardown | `npm run test:e2e-browser` → **40/40 passed, exit 0**; jsdom suite kept (`npm run test:ui` 24/90) |
| 9 Database safety | No schema changes, no migrations added, no seeds/migrations/`db push` against any existing database; port 55439 untouched. Upgrade strategy documented | `docs/operations/data-preserving-upgrades.md` |
| 10 Docs | This report; testing report updated with actual 2026-12-20 results; backend architecture gained the API dispatcher layout and feature-responsibility table | `docs/refactor-completion-report.md`, `docs/testing-report.md`, `docs/backend-architecture.md` |

## Final battery (2026-12-20, commit `45f7898`+)

| Check | Result |
|---|---|
| `npm run typecheck` | exit 0 |
| `npm run lint` | 0 errors, 7 pre-existing warnings |
| `npm run test:unit` (incl. policy guard) | 58/59 files, 378 tests pass, 1 skip |
| `npm run test:ui` | 24 files, 90 tests pass |
| `node scripts/check-architecture.mjs` | pass — 668 files, 21 features |
| `node scripts/check-ecommerce-policy-unchanged.mjs` | pass — 5 pins |
| `npm run build` | pass (via E2E orchestrator) |
| `npm run test:e2e:browser` | **40/40 Playwright tests pass (desktop + mobile)** |
| `git diff --check` | clean |

## Business policies preserved

- Policy pins untouched: order-lines `b0cdc3bc…`, pricing `36ec9f1d…`, movement.service `e7f6d347…`, status-rules `9ff2b3b9…`, availability. The ecommerce policy guard runs in every unit pass.
- Checker rules were never weakened to make code pass; every rule violation found was fixed in the code.
- Protected logic was not split or edited beyond import-only refreshes; decompositions kept each command's transaction boundary (single transaction per operation, idempotency keys reserved inside the transaction, no partial commits).
- Discrepancies encountered were classified before any change; no established business policy was altered for refactoring convenience.

## Known limitations

1. **Integration suite not run this session** — standing rule requires a separately authorized disposable database; none was requested. Historical integration results remain in `docs/testing-report.md` with their incident note (port 55439) intact.
2. **Browser E2E depth** — the suite proves authentication, product create/edit, order form flows, shell rendering and viewport integrity. Full purchase-receiving, courier-reconciliation and returns/exchange **mutation** journeys are covered by the integration/unit layers, not yet scripted as browser tests.
3. **Embedded toolchain** — Chromium comes from npm (`@sparticuz/chromium`) because browser CDNs are unreachable here; migrations are applied as raw SQL because Prisma's schema-engine binary cannot be downloaded (CI stubs it for the same reason). Both are automated inside `scripts/e2e-browser.mjs`.
4. **Lint warnings** — the 7 pre-existing warnings (responsive-audit unused vars, `<img>` perf) were out of scope.
5. **Prettier** — intentionally not introduced.

## How to reproduce the verification

```bash
npm ci --ignore-scripts && node scripts/prisma-generate.mjs   # install
npm run typecheck && npm run lint                             # static
npm run test:unit && npm run test:ui                          # suites
node scripts/check-architecture.mjs                           # R1–R9
node scripts/check-ecommerce-policy-unchanged.mjs             # pins
npm run test:e2e:browser                                      # real browser, both viewports
```

## Record from the earlier phase of this branch (preserved)

The first phase of `arena/fd86352e-bms-4` (23 commits ending at `dcb40fb`) delivered the
layered restructure, feature barrels with cross-feature rerouting, the first decomposition
wave, docs salvage, and CI. Its path mappings are preserved here verbatim so commit
archaeology stays possible.

### 1. Layered restructure and service splits (early commits `f96a6e6`…`9140ef7`)

Monolithic feature `service.ts` files were split into layered use-case modules
(`domain/`, `application/{commands,queries,workflows}/`, `infrastructure/`) per feature —
catalogue, inventory, purchases, orders, returns, courier, payments, ecommerce, reports —
driving architecture rules R4/R7/R8 to zero. Exported-name → group mappings live in
`scripts/refactor/splits/*.manifest.json`.

### 2. Feature barrels + cross-feature rerouting (`b76f36f`)

- `src/features/*/server.ts` and `src/features/*/shared.ts` — 39 generated barrels
  (21 features), regenerated idempotently by `node scripts/refactor/barrels.mjs --generate`.
- 191 files / 376 import statements rerouted from deep paths to barrel paths
  (`--reroute`, audited for client-side server-barrel imports first).

### 3. Frontend decomposition

| Original (lines) | Output files (lines) | Commit |
| --- | --- | --- |
| `orders/ui/components/order-form.tsx` (1428) | `ui/forms/order-form-schema.ts` (91), `ui/hooks/use-order-form.ts` (833), `ui/components/order-form.tsx` (671) | `7d6508a` |
| `app/(dashboard)/orders/[id]/page.tsx` (1405) | `application/queries/order-detail-page.ts` loader (622), slim page | `820da1e` |
| `orders/ui/components/order-product-picker.tsx` (1070) | `ui/hooks/use-order-product-picker.ts` (340), `ui/components/order-product-picker-views.tsx` (812), shell `order-product-picker.tsx` (53) | `6202247` |
| `ecommerce/ui/components/admin.tsx` (1014) | `admin-shared.tsx` (92), `site-list.tsx` (96), `site-nav.tsx` (22), `site-settings-forms.tsx` (348), `credentials-panel.tsx` (61), `playground.tsx` (171), `tracking.tsx` (192), `api-docs.tsx` (87); 15 importers updated | `1e809fb`, `f6a866e` |
| `inventory/ui/components/ready-parcel-workspace.tsx` (978) | `ready-parcel-workspace.tsx` (337), `batch-workspace.tsx` (275), `ready-parcel-shared.tsx` (345) | `fae6882` |
| `inventory/ui/components/inventory-table.tsx` (865) | `inventory-table.tsx` (334), `inventory-indicators.tsx` (353), `mobile-product-card.tsx` (185); search page + costs test updated | `4381df2` |
| `catalogue/ui/components/variant-matrix.tsx` (725) | `ui/hooks/use-variant-matrix.ts` (293), `variant-matrix.tsx` (530) | `302b384` |
| `app/(dashboard)/orders/[id]/page.tsx` post-loader (888) | `orders/ui/components/order-detail-tabs.tsx` (708, five tab panels + timeline helpers), page (261) | `e93a2c2`, `1626c18` |

Patterns used: schema/state/view layering, api-object component splits
(`ReturnType<typeof useX>` contracts), multi-component file cuts with per-chunk import
distribution, and loader extraction for the detail page. Source-reading unit tests now read
`readOrderDetailPage()` (page + loader + tabs).

### 4. Documentation

- `generated-docs/` (25-file repository audit pack) → `docs/`, links intact — `docs/README.md`
  is the pack index.
- `API.md` (ROMS integration guide, 335 lines) → `docs/api/internal-api.md`.
- No repository references pointed at either old path (verified by grep before the move).

### 5. CI (`.github/workflows/ci.yml`, `8c558ab`)

Single Node 22 job on push/PR/dispatch: `npm ci --ignore-scripts` → explicit Prisma client
generation with the sandbox-proven schema-engine stub → typecheck → lint → unit → UI →
architecture check → ecommerce policy guard → build. The install+generate+check sequence was
executed locally before the workflow was committed.

## Constraints honored

- Protected logic untouched: order-lines, pricing, movement.service, status-rules, and
  availability pins were only import-refreshed where required; policy guard still passes 5/5.
- Architecture rule R1 (client value imports of `@/features/*/server` must fail) unchanged;
  type-only imports remain allowed.
- Prettier not introduced; lint baseline held at 0 errors / 7 warnings throughout.
- Every verified commit was pushed to `arena/fd86352e-bms-4` immediately.
