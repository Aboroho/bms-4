# Order-list bulk actions, store-based order authorization and order-detail history — implementation report

Scope: the eight requested changes (bulk action bar and its eligibility rules, store-based order
authorization, stock visibility confirmation, line-item history, order-detail tabs, tab rename,
duplicate status removal, combined activity timeline), plus the tests, documentation and verification
below.

## A. What changed

### A1. The bulk action bar is visible, complete and honest about eligibility

**Root causes of "actions are not visible":**

| Cause | Fix |
|---|---|
| The bar's wrapper was `hidden … md:block`, so it never rendered below 768 px | Wrapper is now a plain `rounded-xl border bg-card` panel rendered at every width |
| `Change Status` was rendered only when `canChangeSelectedStatus`, `Send to Courier` only when `canBookCourier && bookableSelected > 0` | Both are always rendered; when they cannot run they are **disabled** with `title` and an adjacent `<li>` reason |
| `Send All to Courier` lived in its own `hidden … md:flex` box **above** the bar | Moved into the bar as a `sendAll` slot, so all three actions sit in the same action row |
| The bar's action row itself was gated behind `selected.length > 0` | The action row now always renders (Clear appears only with a selection) |

Reasons shown (spec 2.3):

- `All selected orders must support this status change.` — Change Status, no common permitted target and no override.
- `One or more selected orders are not eligible for courier booking.` — Send to Courier, any selected order not bookable.
- `Select orders on this page to use bulk actions.` — both, with an empty selection.
- `You do not have permission …` — when the permission itself is missing.

`Send All to Courier` remains **filter-driven**: `canSendAllVisibleConfirmed` requires `orders.courier`,
exactly one status = `CONFIRMED`, and no other filter — so it appears on the Confirmed filter regardless
of which rows are ticked, and nowhere else. Its confirmation dialog, 200-order bound, demo
consignment-ID collection and scope bullets are unchanged.

### A2. Backend: all-or-nothing, re-checked at execution time

| Command | Behaviour |
|---|---|
| `previewBulkStatus` | Unchanged: re-derives eligibility per order (store access, transitions, courier state, stock, line-quantity states) and returns `reachable` / `eligible` / `blocked`. |
| `bulkChangeStatus` | **New:** rejects the whole set with `DomainError('BULK_INELIGIBLE')` when `preview.blocked.length > 0`, naming up to five blocked orders with the same reasons the preview showed. Also pre-validates the cancellation/override reason so a missing reason can never stop the run halfway. Per-order writes still go through the existing `changeOrderStatus` service (no direct status writes). |
| `bulkBookCourier` → `bookConsignmentsBulk` | The existing prepare phase is now the eligibility gate: if any order fails preparation, the whole request is rejected with `BULK_COURIER_INELIGIBLE` **before any provider call**. Failures found *during* booking are still reported per order — the courier API is not transactional and the code does not claim it is. |
| `bulkBookAllConfirmed` (Send All) | Rebuilds the eligible Confirmed scope server-side and rejects any client id outside it with `BULK_COURIER_SCOPE` instead of silently narrowing the list. When no client list is supplied it books every matching candidate (bounded by the established limit). |

The UI mirrors this: the Change Status confirmation disables **Apply** while the preview reports any
blocked order, so a partly-eligible selection cannot be submitted from the browser either.

### A3. Order-creation store authorization (spec 4)

- `/orders/new` now resolves `resolveStoreScopes(user)` and lists **only** `orderStoreIds`. Legacy
  `user.storeIds`, `primaryStoreId` and the store cookie are not consulted for this scope; the cookie
  store is only used as the selector's default when it *is* an assigned store.
- With zero assignments the route renders a clear refusal ("No store assigned for order creation")
  with a link back to `/orders`, instead of an empty form.
- Create Order entries are hidden when there is no assignment: sidebar navigation
  (`visibleGroups(..., canCreateOrders)`), the Orders header button, the mobile FAB, the Overview
  "New order" button, the Overview quick link and the Overview FAB.
- `createOrder` already enforces `orders.create` **and** `scopes.orderStoreIds.includes(input.storeId)`
  (`You are not assigned to that store for order creation.`) — verified, unchanged.

### A4. Stock visibility (spec 5)

No change was required: the Stock page and the picker already read
`stock-visibility ∪ order-creation` through `resolveStoreScopes`, use the established
`order scope (visible scope)` notation with the selected order-creation store first, refuse
`inventory.view` as a substitute, and leave `/inventory` untouched. Re-verified (see E).

### A5–A8. Order detail

- **Line-item history** (`LineOutcomesPanel`): each allocation's *Status transition history* is
  collapsed by default behind its own `aria-expanded` / `aria-controls` toggle; expanding one line
  never opens another. Ordering is newest first by `createdAt` with `id` as a stable tiebreak —
  applied in `historyForAllocation` (server), never on a formatted string.
- **Tabs**: the phone-only `<Select>` picker and the `hidden sm:flex` strip were replaced by a single
  strip that is horizontally scrollable at every width (`overflow-x-auto` wrapper + `max-w-none` list
  so the strip can exceed the viewport). The selected tab is scrolled into view inside the strip with
  `scrollTo` on the container, so the page never gains a horizontal scrollbar.
- **Rename**: `line-items` → **Overview and Items** (panel value unchanged).
- **Duplicate status**: the right-hand `Line status` cell was removed from the line-item data grid
  (`sm:grid-cols-4` → `sm:grid-cols-3`); the header `StatusBadge` — the status presentation users see
  first — is kept, so every line still shows its status exactly once.
- **Activity timeline**: a new `OrderActivityTimeline` card on Overview and Items, newest first,
  built in `loadOrderDetailPage` from the persisted `OrderStatusHistory` rows only:
  - `scope = 'ORDER'` → previous → new with actor/reason;
  - `scope = 'COURIER'` → courier status updates with the provider as source, suffixed `· Webhook`
    when a `CourierEvent`-linked delivery log was written in the same transaction, otherwise `· API`.
  Rows with no previous status show only the new status; the current order status is never emitted as
  an event; `LINE` and `ATTENTION` scopes (quantity outcomes) are excluded; no payloads are exposed;
  two queries total (the already-loaded history plus one delivery-log lookup) — no N+1.

## B. Authorization and data model

No schema change. The work reads existing persisted sources:

- `OrderStatusHistory` (`scope` ∈ `ORDER` / `COURIER` / `LINE` / `ATTENTION`, `fromStatus`,
  `toStatus`, `reason`, `actorName`, `isSystem`, `createdAt`) — already loaded by the cached order
  aggregate (`orderBy: [{createdAt: 'desc'}, {id: 'desc'}]`, `take: 250`).
- `OrderDeliveryLog.courierEventId` → `CourierEvent` (unique on `provider + providerEventId`, so
  webhook retries are one event) — one extra query per order detail render, no per-row queries.
- `UserOrderStore` / `UserStockViewStore` via `resolveStoreScopes` (unchanged).

Courier source labeling relies on `setCourierStatusFromProvider` writing the status-history row and
its paired delivery log inside one transaction, so both carry the same `DEFAULT now()` timestamp;
matching on `event = 'COURIER_' + toStatus` **and** `createdAt` is therefore exact, and
`courierEventId != null` distinguishes a webhook from an API/poll sync.

## C. Scope resolution and how unauthorized access is prevented

| Surface | Guard |
|---|---|
| Bulk status change | `guardedAction(permissions: ['orders.view'])` + `requirePermission(permissionForTransition(target))` / override permission + per-order `canAccessStore` in `previewBulkStatus` + full re-validation in `bulkChangeStatus`. |
| Bulk courier booking | `guardedAction(permissions: ['orders.courier'])` + `requireCourierPermission` + per-order prepare (permission, store, confirmed, no existing parcel). |
| Send All | Same courier permission; scope rebuilt from the caller's stores, the Confirmed filter and the active list filters; out-of-scope ids rejected. |
| Order creation | `requirePermission('orders.create')` **and** `requireOrderStore` inside `createOrder`. |
| Order detail | `requirePermission('orders.view')` + `canAccessStore` against PostgreSQL **before** the cached projection. |

Error messages name orders the caller could already see in the preview and never expose an order
outside their store scope.

## D. Decisions worth flagging

1. **All-or-nothing over partial success.** The previous contract applied eligible orders and
   reported the rest. The new spec forbids partial execution, so the whole set is rejected. Three
   existing integration assertions that encoded the old contract were rewritten to assert the
   stronger behaviour (rejection + nothing written); their coverage — blocked-order reasons, the
   untouched blocked order, stock balances — was preserved, not weakened.
2. **Which status cell was removed.** The line item had a header badge and a `Line status` grid cell.
   The grid cell (the right-most cell of the data row) was removed and the header badge kept; the
   grid became three columns. `responsive.test.ts` now asserts the status appears exactly once.
3. **Webhook vs API source.** Derived from the paired delivery log's `courierEventId` rather than a
   new column, to avoid a migration and a cache-generation bump for a cosmetic label.
4. **The 200-order Send All bound** and its demo-consignment dialog are unchanged — they are the
   established convention for that action, and the dialog already discloses the cap.

## E. Commands run, results, and what was **not** run

| Command | Result |
|---|---|
| `npx tsc --noEmit` | **0 errors** |
| `npx eslint --format json src tests` | **0 errors, 7 warnings** (all pre-existing) |
| `npx vitest run tests/unit` | **483 passed / 1 skipped** (67 files) |
| `npx vitest run --config vitest.ui.config.mts` | **167 passed** (34 files) |
| `DATABASE_URL=…bms_integration_test… npx vitest run --config vitest.integration.config.ts` | **499 passed** (27 files) |
| `DATABASE_URL=…bms_dev… BETTER_AUTH_SECRET=… NODE_OPTIONS=--max-old-space-size=3072 npx next build` | **SUCCESS** (`ƒ /stock 6.5 kB`, whole route table produced) |
| Playwright smoke (throwaway script, production build served on `0.0.0.0:3003`; removed after the run) | **19/19 checks passed** |

Playwright covered: bar visible with a selection on desktop **and** at 390 px; disabled reasons
rendered; Send All present only on the Confirmed filter and sharing the bar's action row; no
page-level horizontal scroll on the list or the detail page (desktop and mobile); all seven tabs
present with no phone picker; the strip actually overflowing (`scrollWidth 1016` vs
`clientWidth 358`) and the active tab scrolled into view (`scrollLeft 658`); `Line status` gone;
Activity timeline present; line history collapsed by default and expanding on click.

**Not run / not possible:**

- No test covers a *real* third-party courier API rejection mid-batch; that path is exercised only by
  the existing unit/integration fixtures for the demo provider. The code reports those failures per
  order and does not claim atomicity (spec 8 explicitly allows this).
- No automated accessibility audit (axe) or screen-reader pass was run; the toggles use
  `aria-expanded`/`aria-controls`, the strip uses native `role="tab"` semantics, and every status is
  rendered as text, but this was verified by assertion rather than by an audit tool.
- The Playwright run used a single seeded order in `bms_dev`; it did not sweep every order-detail
  state (cancelled exchange, exchange chain, financial summary hidden).
- `next build` was run twice against `bms_dev` after the earlier preview servers were killed to free
  memory (the sandbox has ~3.9 GB RAM); the first two attempts were OOM-killed during the
  lint/type-check phase and are not counted as passes.

## F. Files by feature

**Order list / bulk actions**

- `src/app/(dashboard)/orders/page.tsx` — bar wrapper always visible; `sendAll` slot; `canCreate`
  now also requires an order-creation store assignment.
- `src/features/orders/ui/components/order-bulk-bar.tsx` — always-rendered action row, disabled
  reasons, `sendAll` prop, Apply disabled while the preview reports blocked orders.
- `src/features/orders/ui/components/send-all-to-courier.tsx` — unchanged (rendered inside the bar).
- `src/features/orders/application/commands/order-bulk.ts` — all-or-nothing `bulkChangeStatus`,
  reason pre-validation, `bulkBookAllConfirmed` scope rejection.
- `src/features/courier/application/commands/book-consignment.ts` — prepare-phase rejection before
  any provider call.

**Store authorization**

- `src/app/(dashboard)/orders/new/page.tsx` — assignment-only store list, refusal screen, safe
  default store.
- `src/features/auth/ui/navigation.ts` — `NavItem.requiresOrderStore` + `visibleGroups` gate.
- `src/app/(dashboard)/layout.tsx` — resolves scopes and passes `canCreateOrders`.
- `src/app/(dashboard)/overview/page.tsx` — New order button, quick link and FAB gated.

**Order detail**

- `src/features/orders/ui/components/order-detail-tabs.tsx` — label → *Overview and Items*.
- `src/features/orders/ui/components/order-detail-tabs-shell.tsx` — single scrollable strip,
  active tab scrolled into view.
- `src/features/orders/ui/components/order-detail-line-items-tab.tsx` — duplicate status cell
  removed; timeline card mounted.
- `src/features/orders/ui/components/order-activity-timeline.tsx` — **new** combined timeline.
- `src/features/orders/ui/components/line-outcomes-panel.tsx` — per-allocation history toggle.
- `src/features/orders/application/queries/order-detail-page.ts` — newest-first line history;
  `activityTimeline` builder + one delivery-log query.
- `src/features/orders/ui/components/order-detail-tab-props.ts`,
  `src/app/(dashboard)/orders/[id]/page.tsx` — `activityTimeline` plumbing.

**Tests**

- `tests/ui/order-bulk-bar.test.tsx` (+4: disabled-with-reason, mixed courier selection, no common
  target, Send All slot).
- `tests/ui/order-activity-timeline.test.tsx` — **new** (3: combined newest-first, no invented
  previous status, empty state).
- `tests/ui/order-detail-tabs-shell.test.tsx` — **new** (1: one scrollable strip, no picker).
- `tests/ui/line-outcomes-panel.test.tsx` (+1: collapsed by default, independent, newest first).
- `tests/unit/permissions.test.ts` (+1: Create Order nav hidden without an assignment).
- `tests/unit/responsive.test.ts` — tab label, scrollable strip assertions, single line status.
- `tests/integration/orders.test.ts` (+5 guardrails; 3 rewritten for all-or-nothing).
- `tests/integration/returns.test.ts` (1 rewritten for all-or-nothing).

**Documentation**

- `docs/order-workflow.md` — three new sections (bulk actions, Overview and Items, order-creation
  store scope).
- `docs/permission-matrix.md` — two new authorization rules.
- `docs/order-bulk-store-auth-and-detail-ux-report.md` — this report.

## G. Incomplete, assumptions and limitations

- **No schema migration** was added, so courier source labels are derived (B) rather than stored. If
  a future change stops writing the paired delivery log inside the same transaction, the `· Webhook`
  suffix would fall back to `· API` — the timeline itself would be unaffected.
- The combined timeline is capped by the order aggregate's existing `take: 250` history rows, the
  same bound the Related activity tab already has. Very long-lived orders would truncate the oldest
  entries.
- `resolveStoreScopes` keeps its `?? user.storeIds` fallback for synthetic actors (the Ecommerce API
  credential and fixtures), which only ever carry the general scope. Session users always carry both
  new assignment lists, so the fallback never widens a real user's access.
- Administrators resolve to *all active stores* in both scopes (the established `[]` = all
  convention), so the admin rows seeded by the previous task are not what grants their access.
- The `Line status` removal (D2) is a judgement call between two identical-looking right-hand badges;
  if the other one was intended, the change is a two-line swap.
- Branch: `arena/fd86352e-bms-4`. This report reflects the working tree at the time of the final
  verification in section E.
