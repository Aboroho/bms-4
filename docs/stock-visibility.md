# Stock visibility, store assignments and the Stock page

This document covers the three store assignments, the `inventory.stock.view` permission,
the read-only `/stock` page, the two-scope stock notation, and the availability rules that
decide an order's opening status and its `Store transfer requested` label.

Companion documents: [`permission-matrix.md`](permission-matrix.md) for the permission
catalogue, [`api/internal-api.md`](api/internal-api.md) for the actions the page and the
order picker call, and [`inventory-workflow.md`](inventory-workflow.md) for the existing
inventory screens, which are unchanged.

## 1. Three store assignments

A user can now carry three independent store assignments. They are stored in three tables
and are never written to each other.

| Assignment | Table | Governs | Read by |
|---|---|---|---|
| Legacy | `UserStore` | inventory, purchases, transfers, returns, every existing store-scoped flow | `SessionUser.storeIds`, `getStoreContext()`, `canAccessStore()` |
| Order creation (A) | `UserOrderStore` | which stores an operator may place an order **from** | `resolveStoreScopes().orderStoreIds` |
| Stock visibility (B) | `UserStockViewStore` | which stores' balances an operator may **see** | `resolveStoreScopes().stockViewStoreIds` |

Rules:

- The legacy assignment is untouched. Nothing in this change reads it for order creation or
  for stock visibility, so inventory, purchasing and transfer behaviour is identical to
  before.
- The two new assignments are additive: migration `20261221130000_user_order_and_stock_view_store_assignments`
  creates both tables and backfills each of them from `UserStore` exactly once. Existing
  `UserStore` rows are never modified or deleted.
- A store may appear in both new assignments; each table keeps its own row, and the union
  used for display and for availability is deduplicated.
- Editing one assignment rewrites only that assignment. The user-management form submits the
  two keys separately, and the update command only replaces the assignment whose key is
  present in the payload.
- Both new tables cascade on user and store delete, and are unique on `(userId, storeId)`.

### Administrators

An administrator implicitly holds **all active stores** for both scopes. No assignment rows
are created for them, and none are required: `resolveStoreScopes()` returns empty arrays for
an administrator, and every consumer treats an empty list as "all active stores" — exactly
the existing convention for `SessionUser.storeIds`. Authorization is therefore not weakened:
a non-administrator without a row simply cannot use that store for either scope.

### Resolution

`src/lib/auth/store-scopes.ts` exposes `resolveStoreScopes(user)`, which is memoised per
request (React `cache()`) so a single server action or loader resolves the scopes once:

- `orderStoreIds` — administrator → all active store ids; otherwise the `UserOrderStore` rows.
- `stockViewStoreIds` — administrator → all active store ids; otherwise the `UserStockViewStore` rows.
- `visibleStoreIds` — the deduplicated union of both, which is what availability and the
  Stock page use.
- `canOrderFrom(storeId)` / `requireOrderStore(storeId)` — the order-creation check.

Store ids that are unknown or inactive are dropped at resolution time, so a stale assignment
can never widen access.

## 2. `inventory.stock.view` ("View Stock")

- Registered in `src/lib/permissions/index.ts` (`PermissionKey` union + `PERMISSIONS` array),
  group **Inventory**, `adminOnly: false`.
- Seeded by `prisma/seed.ts` and `scripts/seed-production.ts`, which both iterate `PERMISSIONS`.
- Grantable through the existing role/permission administration screens.
- The `/stock` page and every Stock server action check **only** this permission. They do not
  require `inventory.view`, `inventory.adjust`, `inventory.movements.view`, `inventory.cost.view`
  or any product-edit permission.
- Administrators pass because `requirePermission`/`requirePagePermission` bypass for
  administrators.
- The `/inventory` page, its actions and its permission requirements are unchanged.
- The order picker's stock figures do **not** require this permission: the picker resolves the
  operator's stock-visibility stores through the order-creation session, so placing an order
  still works for an operator who cannot open `/stock`.

## 3. The Stock page (`/stock`)

Read-only. It renders no adjustment, transfer, balance-edit, purchase, cost or movement
controls, and its server actions expose no mutation. Nothing on the page writes to
`inventoryBalance`, `inventoryMovement` or any ledger.

Navigation: a **Stock** entry sits directly above **Inventory** in the same group with the
same icon set, and is visible only with `inventory.stock.view`. The route is protected
server-side in `app/(dashboard)/stock/page.tsx`; the existing Inventory entry and its route
are untouched.

### Buckets

| Bucket | Meaning | Scope used |
|---|---|---|
| Available | sellable now | store-scoped |
| Booked | reserved by an open order, not sellable | store-scoped |
| In Air | goods in transit at the courier | **business-wide** (all stores) |
| Incoming transit | goods on their way to the store | store-scoped, and shown per store |

`ON_HAND` is never displayed, transit directions are never merged (incoming stays separate
from in-air), and no unit cost, price, movement or ledger history appears anywhere on the
page. Only the retail price (`discountPrice ?? sellingPrice ?? productPrice`) is shown.

### Notation: `order scope (visible scope)`

Every quantity on the page is written `50 (80)`:

- **order scope** — the sum over the operator's **order-creation** stores only.
- **visible scope** — the deduplicated union of order-creation **and** stock-visibility
  stores. A store in both assignments is counted **once**.
- An operator with no order-creation stores sees `0 (n)` — the first number is genuinely
  zero while the visible figure still counts.
- **In Air** is business-wide, so it shows the same actual number in both positions and is
  never multiplied. It is also listed outside the per-store breakdown rows.

### Store-wise breakdown

A distinct action opens a dialog (desktop) or a bottom sheet (mobile) listing only the
stores in the authorized union, each tagged `order-creation`, `stock-visibility` or `both`
(never duplicated). In-air appears as a single business-wide row, not per store. The
breakdown is read-only.

### Attributes and quick view

- Expanding a product row reveals its variants with the attribute labels preserved. Real
  attribute dimensions can be multi-selected: values **OR** within one attribute and
  **AND** across attributes, matched by stable attribute/value ids (never labels), in the
  configured attribute order. Sparse combinations simply match nothing; clear-one and
  clear-all controls are provided; non-matching variants are hidden and quick-view data
  stays consistent with the filtered set.
- The quick-view matrix is offered only when the product has **two or fewer** attribute
  dimensions. With two dimensions, the lower-cardinality attribute becomes the columns and
  the other the rows; each cell is `order scope (visible scope)` with the four buckets, and
  missing combinations render empty rather than being invented. One dimension renders a
  single table; zero dimensions renders nothing. It opens as a dialog on desktop and a
  horizontally scrollable sheet on mobile, read-only.

## 4. Stock totals vs picker totals

The two screens intentionally answer different questions:

| | Stock page | Order picker |
|---|---|---|
| First number | sum over **order-creation** stores | the **currently selected** store's Available |
| Parenthetical | deduplicated union of both assignments | the same deduplicated union |
| Buckets | four (Available, Booked, In Air, Incoming transit) | Available only |
| Example | `50 (80)` | `5 (50)` |

So `5 (50)` in the picker means "5 at the store this order ships from, 50 across every store
you may use". Booked, incoming transit and in-air never add to either picker figure, and the
picker recalculates whenever the selected store changes. The server resolves both scopes
independently for every call; the client never supplies store ids it was not authorized for.

Shortage messages sit directly beside the variant and never imply that in-air or incoming
transit can fulfil anything.

## 5. Availability → status → label

`createOrder` recalculates everything **inside the existing transaction**, from
`inventoryBalance` rows for `AVAILABLE` only. It never trusts a client store id or a
client-provided figure.

| Situation | Selected store short? | Combined visible scope short? | Opening status | `Store transfer requested` |
|---|---|---|---|---|
| All lines covered | no | no | existing default (`PENDING`, or `ON_HOLD` from a Hold-until date) | no |
| Short here, another permitted store can cover it | yes | no | `ON_HOLD` | **yes** |
| Short here and nowhere the user may draw from | yes | yes | `PRE_ORDER` | no |
| Explicit **Pre-order**, any availability | — | — | `PRE_ORDER` | no |
| Explicit **On hold**, transfer-resolvable shortage | yes | no | `ON_HOLD` | **yes** |
| Explicit **On hold**, combined shortage | yes | yes | `ON_HOLD` (existing explicit-hold rule) | no |
| Explicit **Pending**, transfer-resolvable shortage | yes | no | `ON_HOLD` (server recalculates) | yes |
| Explicit **Pending**, combined shortage | yes | yes | `PRE_ORDER` (server recalculates) | no |
| In-store sale | never combined | — | `DELIVERED` | never |

Additional rules:

- The same opening status is applied to every line of the order — there is never a mixed
  basket.
- The visible-scope comparison requires the **requested quantity** to fit in the combined
  scope; stock sitting elsewhere in an unrelated line does not make a line "covered".
- `PRE_ORDER_SHORTAGE` is still written for any short line, with a reason that distinguishes
  "another permitted store can cover them" from a plain shortage. No historical log format
  changes.
- The client's "Start as" control shows the same default the server will apply, but the
  server is authoritative and recalculates regardless of what was sent.

## 6. `Store transfer requested`

- A **system** label created through `upsertSystemOrderLabel` in the same transaction as the
  order, so it either exists with the order or not at all. It is idempotent — repeating the
  creation never produces a duplicate (the unique key is `(orderId, normalisedText)`).
- It is only created when another permitted store can actually fulfil the shortage. It never
  creates a transfer, a movement, or any balance change; it is a note, not a workflow.
- It renders through the existing order-label UI with no new presentation.
- It can be removed by a user with `orders.labels.manage` through the **narrow** command
  `removeStoreTransferRequestedLabel` (`orders.server` → `orders/server/actions.ts`), which:
  - validates the order and the caller's access to its store;
  - identifies the label by its identity (`STORE_TRANSFER_REQUESTED_LABEL` + `source: 'SYSTEM'`),
    never by whatever text happens to be displayed;
  - permits removal of **only** that label, so the generic manual-label removal still refuses
    every system label and every other system label stays protected;
  - is idempotent (`{ removed: false }` when it is not there) and records activity through
    the existing audit conventions;
  - changes **no status** and creates **no transfer or movement**.

## 7. On hold reserves nothing

An order that opens `ON_HOLD` — whether from a Hold-until date or from a transfer-resolvable
shortage — moves **no** inventory: no `AVAILABLE → BOOKED` reservation happens for it, at any
store. The same is true for `PRE_ORDER`. Only a `PENDING` order reserves, and it reserves at
the **selected store only**; other stores are never touched, and no transfer or ledger entry
is created on the operator's behalf. When the label is later removed, still nothing moves.

## 8. Where the logic lives

| Concern | Module |
|---|---|
| Scope resolution and authorization | `src/lib/auth/store-scopes.ts`, `src/lib/auth/session.ts` |
| Assignment persistence and validation | `src/features/admin/application/commands.ts`, `src/features/admin/schemas/admin.schema.ts` |
| Stock read model | `src/features/stock/application/queries/stock-visibility.ts` |
| Stock page actions | `src/features/stock/server/stock.actions.ts` |
| Stock page UI | `src/app/(dashboard)/stock/page.tsx`, `src/features/stock/ui/components/*` |
| Picker scopes (server) | `src/features/orders/application/queries/picker.ts`, `src/features/orders/server/picker.actions.ts` |
| Picker scopes (client) | `src/features/orders/ui/hooks/use-order-line-selection.ts`, `use-order-product-picker.ts` |
| Availability → status → label | `src/features/orders/application/commands/create-order.ts` |
| System-label commands | `src/features/orders/application/commands/order-labels.ts`, `orders/server/actions.ts` |
| Permission definition | `src/lib/permissions/index.ts` |

Client-supplied store ids are never trusted: every Stock and picker action resolves the
scopes from the session on the server and intersects any requested stores with them.

## 9. Server actions and read queries

All of these resolve the caller's scopes on the server from the session; none accepts store
ids from the client as a source of truth.

| Action / query | Module | Permission | Input | Output |
|---|---|---|---|---|
| `getStockVisibilityPage` | `stock/application/queries/stock-visibility.ts` | `inventory.stock.view` | `{q, categoryId, brandId, page, pageSize}` | `{rows, total, page, pageCount, scopes, scopeLabels}` — base products with variant aggregates, four-bucket figures in both scopes, attribute metadata, retail price range and configured ordering |
| `getStockStoreBreakdown` | same | `inventory.stock.view` | `{stockItemId}` or `{productId}` | `{stockItemId, productId, scope, rows[{storeId, storeName, scopeTag, buckets}], inAirBusinessWide}` or `null` |
| `productStockItemIds` | same | `inventory.stock.view` | `productId` | the product's stock-item ids (breakdown lookup) |
| `listOrderPickerProducts` / `orderPickerProduct` | `orders/application/queries/picker.ts` | `products.view` **and** `orders.create` | search/filter/page | picker axes and variants (unchanged) |
| `pickerStockScopes` → `orderPickerStockScopesAction` | `orders/server/picker.actions.ts` | `products.view` **and** `orders.create` | `{stockItemIds, storeId}` | `Record<stockItemId, {available, visibleScope}>`; the store must be in the order-creation assignment, ids are capped at 200 |
| `pickerAvailability` → `orderPickerAvailabilityAction` | same | `products.view` **and** `orders.create` | `{stockItemIds, storeId}` | `Record<stockItemId, number>` — retained for `/api/v1` (`orders/picker-availability`) and existing callers |
| `removeStoreTransferRequestedLabelAction` | `orders/server/actions.ts` | `orders.labels.manage` | `{orderId}` | `{removed}` — idempotent, removes only the `Store transfer requested` system label |
| `listUsers` (read model) | `features/admin/application/queries.ts` | `users.manage` | — | rows now include `orderStores` / `stockViewStores` |

The Stock page performs two balance queries per request (store-scoped buckets over the
visible union, plus one unfiltered `IN_AIR` query) and one store-name lookup, so it does not
load the full catalogue, issue per-variant queries, or cache between requests.
