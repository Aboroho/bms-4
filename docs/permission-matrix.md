# Permission matrix

## Authorization rules

- Permission keys are defined in `src/lib/permissions/index.ts`, stored through Role → RolePermission → Permission, and checked in pages/actions/services/API routes.
- A non-administrator normally needs every permission explicitly listed by the action. A small number of reads deliberately accept “any of” a documented set.
- Administrators bypass permission checks. Store assignment is separate: a non-admin still needs access to every store named in a mutation or selected for a store-scoped read.
- `adminOnly: true` keys cannot be granted to a non-administrator role. The administrator role itself is protected by the role administration service.
- Hiding a menu item is UX, not security. A mutation must remain guarded even if its button is absent.
- `orders.create` alone does not make order creation possible: it must be combined with at least one **order-creation store assignment** (`UserOrderStore`, resolved by `resolveStoreScopes`). With no assignment the Create Order navigation entry and the Orders/Overview buttons are hidden, `/orders/new` refuses with an explanatory message, and `createOrder` throws `ForbiddenError`. Legacy `UserStore` rows, `primaryStoreId` and the store-selection cookie are never consulted for this scope.
- Stock visibility (`inventory.stock.view`) and order creation (`orders.create` + `UserOrderStore`) are separate assignments; neither substitutes for the other, and `inventory.view` does not grant the Stock page.
- `orders.status_override` is a legacy persisted key accepted for compatibility; new grants use `orders.status.override`.

## Permission catalogue

`A` marks permissions declared administrator-only in the current catalogue. Other keys are configurable on non-admin roles, subject to service/business checks.

| Area | Permission keys (implementation meaning) |
|---|---|
| Catalogue | `products.view`, `products.create`, `products.edit`, `products.archive`, `products.restore`, `products.delete`, `costs.view`, `costs.edit`, `catalog_settings.manage`, `price_tags.print` |
| Inventory & locations | `inventory.view`, `inventory.stock.view` (read-only `/stock` page), `inventory.racks.view`, `inventory.racks.manage`, `inventory.racks.in`, `inventory.racks.out`, `inventory.racks.transfer`, `inventory.ready_parcel.view`, `inventory.ready_parcel.start`, `inventory.ready_parcel.update`, `inventory.ready_parcel.confirm`, `inventory.ready_parcel.discard`, `inventory.adjust`, `inventory.adjust.approve`, `inventory.adjust.reverse`, `inventory.override` **(A)**, `inventory.movements.view`, `inventory.cost.view`, `inventory.reconcile`, `transfers.view`, `transfers.create`, `transfers.reverse` **(A)** |
| Purchasing & suppliers | `purchases.view`, `purchases.create`, `purchases.edit`, `purchases.cancel`, `purchases.receive`, `purchases.complete`, `purchases.extra_received`, `suppliers.view`, `suppliers.manage` |
| Customers | `customers.view`, `customers.create`, `customers.edit`, `customers.archive`, `customers.restore`, `customers.delete` |
| Orders | `orders.view`, `orders.create`, `orders.edit`, `orders.edit_price`, `orders.confirm`, `orders.hold`, `orders.cancel`, `orders.delete`, `orders.courier`, `orders.mark_dispatched`, `orders.book_courier`, `orders.status.override`, `orders.status_override` (legacy), `orders.edit_after_dispatch` **(A)**, `orders.stock_override` **(A)**, `invoices.print` |
| Returns & exchanges | `returns.manage`, `returns.inspect`, `returns.process`, `returns.delivery_result`, `returns.outcome`, `exchanges.manage`, `exchanges.goods_receipt_override` **(A)**, `refunds.record`, `refunds.manage`, `refunds.override` **(A)** |
| Courier payments | `payments.view`, `payments.sync`, `payments.create`, `payments.match` |
| Payment batches | `payments.batches.view`, `payments.batches.create`, `payments.batches.manage` |
| Expenses | `expenses.view`, `expenses.create`, `expenses.edit`, `expenses.delete` |
| Accounting batches | `accounting_batches.view`, `accounting_batches.create`, `accounting_batches.finalize`, `accounting_batches.revert`, `accounting_batches.delete` |
| Reports & finance | `reports.view`, `reports.export`, `reports.profit`, `audit.accounting` |
| Administration | `users.manage`, `roles.manage`, `employees.manage`, `settings.manage`, `activity.view`, `pos.settings`, `courier.webhooks.raw` |
| Ecommerce | `ecommerce.view`, `ecommerce.playground` **(A)**, `ecommerce.manage` **(A)**, `ecommerce.keys.manage` **(A)**, `ecommerce.tracking.view`, `ecommerce.tracking.retry` **(A)** |

## High-impact action mapping

| Operation | Required permission(s) / extra gate |
|---|---|
| Create product / edit catalogue | `products.create` / `products.edit`; store scope for stock operations as applicable. |
| See purchase costs / valuation | `costs.view`; purchase cost fields, the product detail's `currentCost` (on the stock item and on its variant projection) and purchase cost flows are redacted from reads without it. |
| Change a catalogue unit cost | `costs.edit`, separately granted from `costs.view`; writes `StockItem.currentCost` with a mandatory reason and posts no inventory movement. |
| Create or post stock correction | `inventory.adjust`; approval uses `inventory.adjust.approve`; reverse uses `inventory.adjust.reverse`. Non-admin creator cannot approve/post their own adjustment. Workflow-owned bucket corrections require `inventory.override` (admin-only) and reason kind `OTHER`. |
| Create/reverse store transfer | `transfers.create` / `transfers.reverse` plus access to both source and destination stores; reversal needs source coverage at destination. |
| Start/view Ready Parcel batches | `inventory.ready_parcel.start` / `inventory.ready_parcel.view`; selected-store scope is enforced independently. |
| Update Ready Parcel decisions and controls | `inventory.ready_parcel.update` for package/skip decisions, navigation, pause/resume, suggestion refresh/reset; reset releases a frozen pick only after it is unchecked or skipped. |
| Confirm/discard Ready Parcel batch | Confirmation requires both `inventory.ready_parcel.confirm` and `inventory.racks.out`; discard requires `inventory.ready_parcel.discard` and applies no stock movement. |
| Receive/complete/cancel purchase | `purchases.receive` / `purchases.complete` / `purchases.cancel`; purchase store is immutable and access is rechecked. |
| Create order / edit order | `orders.create` / `orders.edit`; post-dispatch edits also need admin-only `orders.edit_after_dispatch`. Price changes additionally use `orders.edit_price`. |
| Confirm / hold / cancel / physical dispatch | `orders.confirm`, `orders.hold`, `orders.cancel`, `orders.mark_dispatched` respectively. Each target is independently authorized. Stock override is administrator-only. |
| Book/cancel/sync courier | `orders.courier`; resuming an already-booked order uses `orders.book_courier`. Provider capability/configuration is checked separately. |
| Permanently delete a cancelled order | `orders.delete`, store access, and strict no-money/no-consignment/no-return-or-active-exchange/no-ledger-history gates. Exchange order deletion is administrator-only. |
| Start return / outcome | `returns.process` and/or `returns.outcome` as action-specific; physical inspection uses `returns.inspect`; workspace visibility uses `returns.manage`. |
| Exchange | `orders.create` + `exchanges.manage`; replacement-store access, source-store access, delivered line eligibility, quantity and version checks. |
| Refund | `refunds.record`; manage/edit/delete uses `refunds.manage`; cumulative refund above collected requires administrator-only `refunds.override` and reason. |
| Payment settlement corrections | Automatic matches are created during payment import/resync by exact provider plus consignment ID. `payments.match` authorizes removing a match (deactivating the association while keeping its history), and recording a provisional delivery charge when the courier reported none; recording a payment uses `payments.create`, and refreshing a single payment from the provider uses `payments.sync`. Courier money is only ever written from provider-reported values, with the provisional manual delivery charge as the single explicit exception until an authoritative courier value overrides it. |
| Create or re-sync a payment batch | `payments.batches.create` / `payments.batches.manage`; the store must be accessible and every selected order must pass server-side eligibility. A closed parent accounting batch locks the batch. |
| Record/edit/delete an expense | `expenses.create` / `expenses.edit` / `expenses.delete`; store access required; an accounted expense can no longer be edited or deleted. |
| Finalize, reopen or delete an accounting batch | `accounting_batches.finalize` / `accounting_batches.revert` / `accounting_batches.delete`; finalize and reopen also require `confirmed: true`, reopen requires a reason, and only an open batch may be deleted. |
| Report and export | `reports.view`; export needs `reports.export`; profit data additionally needs `reports.profit`; purchase costs additionally need `costs.view`; movement reports may need `inventory.movements.view`. |
| Courier booking/settings | Booking actions require `orders.courier`; saving provider accounts is restricted to administrator. Provider capability and configuration are also checked. |
| Courier webhook history | The screen requires `settings.manage`. Attempt metadata is visible there; revealing stored raw bodies, headers or provider payloads additionally requires `courier.webhooks.raw` (or administrator). Replaying a stored event needs `settings.manage` and is audited as its own attempt. |
| Internal v1 API | Better Auth user session plus the same feature permission/store checks as the web action. |
| Ecommerce API | Site API credential scopes and site policy; independent of internal employee roles. Admin maintenance/playground screens use Ecommerce permission keys. |

This matrix is a readable summary, not an exhaustive per-route schema. `API.md` describes operation-specific API permissions; source action declarations/services are authoritative when a gate changes.
