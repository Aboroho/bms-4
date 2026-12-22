# Stock visibility, store assignments, Stock page and order-picker availability — implementation report

Branch `arena/fd86352e-bms-4`, based on `d854279912744deb2262d7de74180abfe15a7699`.
Companion document: [`stock-visibility.md`](stock-visibility.md) (feature documentation, 9 items).

---

## A. What changed

| Area | Change |
|---|---|
| Schema | Two new join models, `UserOrderStore` (order-creation stores) and `UserStockViewStore` (stock-visibility stores), plus the matching `User.orderStores` / `User.stockViewStores` and `Store.userOrderStores` / `Store.userStockViewStores` relations. The legacy `UserStore` model is untouched. |
| Migration | `20261221130000_user_order_and_stock_view_store_assignments` — additive only: two tables, two unique indexes, two foreign keys, and a one-time `INSERT … SELECT` backfill from `UserStore`. |
| Session / scope resolution | `SessionUser` gains optional `orderStoreIds` / `stockViewStoreIds` (administrators load `[]` = all stores, the existing convention). New `src/lib/auth/store-scopes.ts` resolves `orderStoreIds`, `stockViewStoreIds` and the deduplicated `visibleStoreIds`, plus `canOrderFrom` / `requireOrderStore`. |
| Permission | `inventory.stock.view` ("View Stock", Inventory group, `adminOnly: false`) added to `PermissionKey` + `PERMISSIONS`; picked up by `prisma/seed.ts`, `scripts/seed-production.ts` and the role/permission screens because both iterate `PERMISSIONS`. |
| Admin UI + persistence | The user dialog now has two clearly separated multi-selectors ("Order creation stores" / "Stock visibility stores"); `createUser` writes both in the same transaction, `updateUser` rewrites only the assignment whose key is present. The users list shows both assignments per row. |
| Stock read model | `src/features/stock/application/queries/stock-visibility.ts`: `getStockVisibilityPage` (base + variant aggregates, four buckets in both scopes, attribute axes in configured order, retail price/price range, pagination/search/category/brand filters), `getStockStoreBreakdown`, `productStockItemIds`. Two balance queries per page plus one store-name lookup. |
| Stock page | `/stock` — read-only: compact base rows, expansion into variants, attribute filters, quick-view matrix, store-breakdown dialog/sheet. No adjustment, transfer, balance, purchase, cost or ledger control exists anywhere on it. |
| Picker (server) | `pickerStockScopes` + `orderPickerStockScopesAction` return `{ store, visible }` per stock item; the selected store must be in the order-creation assignment. The old `pickerAvailability` action is retained for `/api/v1` (`orders/picker-availability`). |
| Picker (client) | `use-order-line-selection` / `use-order-product-picker` now consume both figures; `StockHint` renders `selected (visible)` with `· transfer possible` / `· pre-order`; `StockScopeNote` states the consequence beside the variant; desktop and mobile bodies pass the visible figure through. |
| Order creation | `createOrder` authorizes the store against the order-creation scope and compares the requested quantity against `AVAILABLE` for the selected store and for the combined visible scope, both read inside the existing transaction, then applies the whole-order status/label rules in section C. |
| System label | `STORE_TRANSFER_REQUESTED_LABEL` + `removeStoreTransferRequestedLabel` (narrow, idempotent, identity-based) exposed as `removeStoreTransferRequestedLabelAction`; the generic manual removal still refuses every system label. |
| Navigation | A **Stock** entry (icon `PackageSearch`) directly above **Inventory** in the same group, gated by `inventory.stock.view`. The Inventory entry, route and permission are unchanged. |
| Docs | New `docs/stock-visibility.md` (9 documentation items), `docs/permission-matrix.md` (permission catalogue row), `docs/order-workflow.md` (opening-status and label rules), plus a server-action table in `stock-visibility.md` §9. |

---

## B. Models, migration, backfill, legacy preservation

**Migration:** `prisma/migrations/20261221130000_user_order_and_stock_view_store_assignments/migration.sql`

```sql
CREATE TABLE "UserOrderStore"     ( id, userId, storeId, createdAt, PK, UNIQUE(userId, storeId), FK cascade );
CREATE TABLE "UserStockViewStore" ( id, userId, storeId, createdAt, PK, UNIQUE(userId, storeId), FK cascade );

INSERT INTO "UserOrderStore"     … SELECT … FROM "UserStore" WHERE NOT EXISTS (…);
INSERT INTO "UserStockViewStore" … SELECT … FROM "UserStore" WHERE NOT EXISTS (…);
```

- **Additive only.** No `DROP`, no rewrite of migration history, no reset. Existing databases gain two tables.
- **Backfill** copies every current `UserStore` row into **both** new tables exactly once (`WHERE NOT EXISTS`), so nobody loses access on ship.
- **`UserStore` is never modified or deleted** — verified by test (`keeps the three assignments independent and never rewrites the legacy rows`) and by the backfill test, which re-runs the `INSERT` statements and asserts `UserStore` is unchanged.
- Cascade on user and store delete; unique on `(userId, storeId)`.
- Applied to `bms_dev`, `bms_integration_test`, `bms_e2e_test` with `_prisma_migrations` rows (checksum = sha256 of the file, re-synced after a comment-only edit required by `tests/unit/ecommerce-migration.test.ts`, which forbids `;` inside SQL line comments).
- **Legacy preserved:** `SessionUser.storeIds`, `getStoreContext()`, `canAccessStore()` and every inventory/purchases/transfers/returns flow read `UserStore` exactly as before. Nothing in this change reads the new tables for those modules.
- **Administrators:** no rows are written; `resolveStoreScopes` maps an administrator to every active store in both scopes (same `[]` = all stores convention `storeIds` already uses).

---

## C. Availability → status → label

Recalculated by `createOrder` **inside the existing transaction**, from `inventoryBalance` rows with `bucket = 'AVAILABLE'` only, for (1) the selected store and (2) `visibleStoreIds`. The comparison is against the **requested quantity**, not "non-zero somewhere".

| # | Situation | Selected store | Combined visible scope | Opening status (whole order) | `Store transfer requested` |
|---|---|---|---|---|---|
| 1 | All lines covered | ok | ok | existing default — `PENDING`, or `ON_HOLD` when `holdUntil` is set | no |
| 2 | Short here, another permitted store can cover it | short | ok | `ON_HOLD` | **yes** |
| 3 | Short here and nowhere the user may draw from | short | short | `PRE_ORDER` | no |
| 4 | Explicit **Pre-order**, any availability | — | — | `PRE_ORDER` | no |
| 5 | Explicit **On hold**, transfer-resolvable (row 2) | short | ok | `ON_HOLD` | **yes** |
| 6 | Explicit **On hold**, combined shortage (row 3) | short | short | `ON_HOLD` (existing explicit-hold rule wins) | no |
| 7 | Explicit **Pending**, transfer-resolvable | short | ok | `ON_HOLD` (server recalculates) | yes |
| 8 | Explicit **Pending**, combined shortage | short | short | `PRE_ORDER` (server recalculates) | no |
| 9 | `holdUntil` set + combined shortage | short | short | `PRE_ORDER` (availability outranks the hold date) | no |
| 10 | In-store sale | never combined | — | `DELIVERED` | never |
| 11 | Any mixed basket | — | — | one status for **every** line | per the row above |

- `PRE_ORDER_SHORTAGE` is still written whenever a line is short; the detail distinguishes *"another permitted store can cover them"* from a plain shortage. No historical-log format changed.
- **Reservation:** only `PENDING` reserves, at the **selected store only** (`AVAILABLE → BOOKED`). `ON_HOLD` and `PRE_ORDER` reserve nothing at any store; no transfer, movement or balance edit is ever created by the label.
- **In-store** availability stays store-local — the combined scope never makes a counter sale look fulfillable from another branch.
- Two behaviour notes that no pre-existing test covered, now documented: an explicit `ON_HOLD` + combined shortage stays `ON_HOLD` (row 6), and `holdUntil` + combined shortage becomes `PRE_ORDER` (row 9).

---

## D. Scope resolution and how unauthorized access is prevented

```
resolveStoreScopes(user)  →  { orderStoreIds, stockViewStoreIds, visibleStoreIds }
   ├─ administrator        →  every ACTIVE store in all three lists (no rows required)
   ├─ orderStoreIds        ← session orderStoreIds (loaded from UserOrderStore), filtered to active stores
   ├─ stockViewStoreIds    ← session stockViewStoreIds (loaded from UserStockViewStore), filtered to active
   └─ visibleStoreIds      ← deduplicated union of the two  (a store in both is counted once)
```

Memoised per request with React `cache()`, so one server action resolves the scopes once.

Prevention, per access path:

| Path | Guard |
|---|---|
| `/stock` page | `requirePermission('inventory.stock.view')` before any data is read — identical mechanism to `/inventory`'s `requirePermission('inventory.view')`. |
| Stock server actions | `requirePermission('inventory.stock.view')` inside the action; the store union is resolved from the session, never from the payload. |
| Store breakdown | Only `visibleStoreIds` are queried; a store outside the union simply has no row. |
| Picker scopes | `pickerStockScopes` throws `ForbiddenError` when the requested store is not in `orderStoreIds`. |
| Order creation | `requireOrderStore(storeId, user)` throws `ForbiddenError('You are not assigned to that store for order creation.')` before anything is written. |
| Label commands | `orders.labels.manage` + `canAccessStore(order.storeId)`; the narrow removal additionally requires `source === 'SYSTEM'` and matches by identity. |
| Admin assignment writes | `resolveAssignmentStores(actor, ids, label)` rejects unknown/inactive stores and stores outside a non-admin actor's own access. |
| Client store ids | Never trusted: every read re-derives `visibleStoreIds` server-side. |

Admin bypass is unchanged (`requirePermission` returns early for administrators); no authz path was weakened.

---

## E. Commands run, results, and what was **not** run

**Executed:**

| Command | Result |
|---|---|
| `npx tsc --noEmit` | **0 errors** |
| `npx eslint src tests` | **0 errors**, 7 warnings — all pre-existing in files this task never touched (`accounting-batches/commands.ts` ×2, `inventory/**` `<img>` ×5) |
| `npx vitest run tests/unit` | **482 passed, 1 skipped** (67 files: 66 passed, 1 skipped) |
| `npx vitest run --config vitest.ui.config.mts` | **158 passed** (32 files) |
| integration suite (`vitest.integration.config.ts`) | **494 passed** (27 files), including the new `tests/integration/stock-visibility.test.ts` (25) |
| `NODE_OPTIONS=--max-old-space-size=3072 npx next build` | **SUCCESS** — `/stock` emitted (6.5 kB, dynamic) |
| Playwright desktop (1440×900) + mobile (390×844) against `next start -p 3002` | **21/21 checks passed** — page renders, four buckets, `75 (75)` notation, no unit cost, no on-hand, nav lists Stock, row expands, quick view opens, breakdown dialog opens with scope tags, `/inventory` unchanged, no page errors, no horizontal scroll on mobile, expansion and bottom sheet do not overflow |

**Not run (state plainly):**

- `prisma migrate deploy` / `prisma migrate dev` — the Prisma schema engine cannot be downloaded in this sandbox (`binaries.prisma.sh` unreachable). The migration was applied by executing its SQL directly and recording `_prisma_migrations` rows with the correct checksum instead.
- The Playwright **e2e** suite under `tests/e2e/` was not executed.
- `scripts/seed-production.ts` was not executed; it is covered only by reading the code (it iterates `PERMISSIONS`, so the new key is included).
- No negative browser session for an account **without** `inventory.stock.view` (no such seeded login exists in the dev database). The gate is covered by unit tests of the registry and navigation, and by code parity with `/inventory`.
- No load, performance or soak testing.
- Quick view and the store breakdown were exercised in the browser for a **0-dimension** product (the only shape seeded in `bms_dev`); the 1-D and 2-D matrix shapes are covered by automated UI tests, not by a browser run.

---

## F. Files by feature

**Schema / migration**
- `prisma/schema.prisma` (modified)
- `prisma/migrations/20261221130000_user_order_and_stock_view_store_assignments/migration.sql` (new)

**Scope resolution / session / permission**
- `src/lib/auth/store-scopes.ts` (new), `src/lib/auth/session.ts` (modified)
- `src/lib/permissions/index.ts` (modified)

**Assignment persistence + admin UI**
- `src/features/admin/schemas/admin.schema.ts`, `application/commands.ts`, `application/queries.ts`, `ui/components/user-dialog.tsx`
- `src/app/(dashboard)/admin/users/page.tsx`

**Stock read model + page**
- `src/features/stock/shared.ts`, `application/queries/stock-visibility.ts`, `server/stock.actions.ts`, `server.ts` (new)
- `src/features/stock/ui/components/{stock-figure,stock-product-list,store-breakdown-dialog,quick-view-dialog}.tsx` (new)
- `src/app/(dashboard)/stock/page.tsx` (new)

**Navigation**
- `src/features/auth/ui/navigation.ts`, `src/components/layout/nav-icon.tsx`

**Order picker**
- `src/features/orders/application/queries/picker.ts`, `server/picker.actions.ts`
- `src/features/orders/ui/hooks/{use-order-line-selection,use-order-product-picker}.ts`
- `src/features/orders/ui/components/{order-picker-stock-hint,order-picker-desktop-body,order-picker-mobile-body}.tsx`

**Order creation + labels**
- `src/features/orders/application/commands/{create-order,order-labels}.ts`
- `src/features/orders/schemas/orders.schema.ts`, `server/actions.ts`
- `src/features/orders/ui/hooks/{use-order-form,use-order-submission}.ts`, `ui/components/order-form.tsx`

**Tests**
- `tests/integration/stock-visibility.test.ts` (new, 25 tests)
- `tests/ui/stock-product-list.test.tsx` (new, 8 tests)
- `tests/ui/stock-badge.test.tsx` (rewritten to the two-scope contract, 8 tests)
- `tests/unit/permissions.test.ts` (+2), `tests/helpers/factories.ts` (assignment rows in `createUserContext` / `resetDatabase`)
- `tests/ui/{order-form,order-product-picker-mobile}.test.tsx` (availability action → stock-scopes action)

**Documentation**
- `docs/stock-visibility.md` (new), `docs/permission-matrix.md`, `docs/order-workflow.md`

---

## G. Incomplete, assumptions and limitations

1. **Two assignment rows are mirrored for new test users** (`createUserContext` writes both from `storeIds`), which mirrors the migration's backfill but means tests must set the two scopes explicitly when they need them different — done via `scopedUser` in the new integration file.
2. **`resolveStoreScopes` reads the session object, not the tables.** A user whose assignments change picks them up on the next session load, exactly like the existing `storeIds`. Assignment changes are therefore not applied to an already-signed-in browser until re-authentication/refresh.
3. **The Stock page has no server-side pagination cache** (deliberate — no stale caching was required), so a large catalogue re-reads the two balance queries on every page turn.
4. **Attribute filtering and the quick-view matrix are client-side** over the page's loaded rows; they operate on the product already fetched, not on a second server query. Sparse combinations are reported as `Showing 0 of N variants` and matrix cells render `—`.
5. **The quick-view orientation rule** (lower cardinality becomes the columns) is implemented and unit-tested, but only a 0-dimension product was available for the browser pass.
6. **Explicit `ON_HOLD` + combined shortage stays `ON_HOLD`** (row 6) rather than being upgraded to `PRE_ORDER`; this preserves the existing "an explicit On hold wins" rule. If the intent was to force `PRE_ORDER` there, that is a one-line change in `create-order.ts`.
7. **`/stock` uses `requirePermission`**, the same helper `/inventory` uses; there is no separate `requirePagePermission` redirect for it. A denied direct URL therefore surfaces the standard forbidden error page rather than a silent redirect — consistent with the existing Inventory page.
8. **The e2e suite and the Prisma migrate CLI were not executed** (see E). The migration's SQL was executed manually against three databases and its checksum recorded; a future `prisma migrate deploy` in an environment with the engine available should see it as already applied.
9. **Courier-payment files from the previous task remain uncommitted** alongside this work (`steadfast-payment-ops.ts`, `payment-summary-panel.tsx`, `courier-payment-*` tests and report); they are unrelated to this change and were not modified by it.
10. Nothing in this report claims a check that was not executed; every number in E comes from a command run in this session.
