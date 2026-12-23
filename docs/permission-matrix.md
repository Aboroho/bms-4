# Permission matrix

<!--
  GENERATED from src/lib/permissions/catalogue.ts — regenerate with
  `npx tsx /tmp/gen-matrix.ts` equivalent, or keep the tables in sync by hand
  when the catalogue changes. The catalogue code is the single source of truth.
-->

The BMS permission system is a **two-scope, 145-key catalogue** (47 GLOBAL /
98 STORE). Every key declares its scope, risk level, data access mode and
prerequisite dependencies; the authorize engine enforces all of it on every
read and write. Role rows store only neutral metadata (key, label, group,
scope, risk) — the dependency and security behaviour lives in code
(`src/lib/permissions/catalogue.ts`), never in the database.

## How the engine enforces keys

- `can(user, key)` / `canInStore(user, storeId, key)` — presence plus the
  declared prerequisite closure, evaluated per check (`evaluateDependencies`).
- `globalAction` / `storeAction` (`src/lib/action-guard.ts`) wrap every server
  action: authenticate → **permission check (denial outranks validation)** →
  schema validation → authoritative target-store check on the parsed input →
  handler → denial audit. An unpermitted caller probing with invalid payloads
  receives `FORBIDDEN`, never schema feedback.
- Report family visibility uses `REPORT_FAMILY_KEYS` — there is no
  `reports.view` key. `reports.export` gates export; `reports.profit`,
  `costs.view` and `inventory.movements.view` gate the profit/cost/movement
  report families respectively.

## Risk levels

| Risk | Meaning |
| --- | --- |
| STANDARD | Day-to-day operations. |
| ELEVATED | Destructive or security-sensitive. Only assignable in the admin role editor by a super administrator, and kept off the shipped templates. |
| SYSTEM | `roles.elevated.manage` only. Grants the ability to assign ELEVATED keys — never assigned through the role editor; administrators hold it inherently. |

## Access modes

| Mode | Data the permission governs |
| --- | --- |
| GLOBAL | Business-global records (catalogue, parties, settings). |
| ACTIVE_STORE | Records of the store selected in the header. |
| ASSIGNED_STORES | Summed across every assigned store (stock, movements, costs, reports, transfer viewing). |
| RESOURCE_STORE | The store that owns the target record (orders, returns, courier mutations). |
| CROSS_STORE | Both sides of a transfer. |
| GLOBAL_ENTITY_WITH_STORE_DATA | A globally visible entity whose rows carry store-owned data (customers, suppliers, activity). |

## Dependency scopes

A prerequisite must hold `GLOBAL` (once), `SAME_STORE` (the store the
operation targets), `ACTIVE_STORE`, `RESOURCE_STORE` (the store owning the
record), or `ANY_AUTHORIZED_STORE`, exactly as the dependency declares.


## Accounting Batches (STORE)

| Key | Label | Risk | Access mode | Dependencies |
| --- | --- | --- | --- | --- |
| `accounting_batches.view` | View accounting batches | STANDARD | ACTIVE_STORE | — |
| `accounting_batches.create` | Create accounting batches | STANDARD | ACTIVE_STORE | all of: accounting_batches.view (same store) |
| `accounting_batches.finalize` | Finalize accounting batches | STANDARD | ACTIVE_STORE | all of: accounting_batches.view (same store) |
| `accounting_batches.revert` | Revert accounted batches | ELEVATED | ACTIVE_STORE | all of: accounting_batches.view (same store) |
| `accounting_batches.delete` | Delete accounting batches | STANDARD | ACTIVE_STORE | all of: accounting_batches.view (same store) |

## Administration (GLOBAL)

| Key | Label | Risk | Access mode | Dependencies |
| --- | --- | --- | --- | --- |
| `users.view` | View users | STANDARD | GLOBAL | — |
| `users.manage` | Manage users | STANDARD | GLOBAL | — |
| `roles.view` | View roles | STANDARD | GLOBAL | — |
| `roles.manage` | Manage roles | STANDARD | GLOBAL | — |
| `roles.elevated.manage` | Manage elevated permissions | SYSTEM | GLOBAL | — |
| `employees.view` | View employees | STANDARD | GLOBAL | — |
| `employees.manage` | Manage employees | STANDARD | GLOBAL | — |
| `stores.manage` | Manage stores | ELEVATED | GLOBAL | — |
| `business.settings.view` | View business settings | STANDARD | GLOBAL | — |
| `business.settings.manage` | Manage business settings | STANDARD | GLOBAL | — |
| `stores.operation.override` | Override target store for one operation | ELEVATED | GLOBAL | — |
| `activity.view` | View activity history | STANDARD | GLOBAL_ENTITY_WITH_STORE_DATA | — |

## Catalogue (GLOBAL)

| Key | Label | Risk | Access mode | Dependencies |
| --- | --- | --- | --- | --- |
| `products.lookup` | Look up products | STANDARD | GLOBAL | — |
| `products.view` | View products | STANDARD | GLOBAL | — |
| `products.create` | Create products | STANDARD | GLOBAL | — |
| `products.content.edit` | Edit product content | STANDARD | GLOBAL | — |
| `products.pricing.edit` | Edit product pricing | STANDARD | GLOBAL | — |
| `products.media.manage` | Manage product media | STANDARD | GLOBAL | — |
| `products.stock_policy.manage` | Manage stock policy | STANDARD | GLOBAL | — |
| `products.archive` | Archive products | STANDARD | GLOBAL | — |
| `products.restore` | Restore archived products | STANDARD | GLOBAL | — |
| `products.delete` | Permanently delete products | ELEVATED | GLOBAL | — |
| `catalog.categories.manage` | Manage categories | STANDARD | GLOBAL | — |
| `catalog.brands.manage` | Manage brands | STANDARD | GLOBAL | — |
| `catalog.attributes.manage` | Manage attributes | STANDARD | GLOBAL | — |
| `costs.view` | View costs and valuation | STANDARD | GLOBAL | — |
| `costs.edit` | Edit current cost | STANDARD | GLOBAL | — |

## Courier (STORE)

| Key | Label | Risk | Access mode | Dependencies |
| --- | --- | --- | --- | --- |
| `courier.booking.create` | Book courier parcels | STANDARD | RESOURCE_STORE | all of: orders.view (same store) |
| `courier.booking.manual` | Manual courier booking | STANDARD | RESOURCE_STORE | all of: orders.view (same store) |
| `courier.booking.cancel` | Cancel courier bookings | STANDARD | RESOURCE_STORE | all of: orders.view (same store) |
| `courier.booking.resume` | Resume courier bookings | STANDARD | RESOURCE_STORE | all of: orders.view (same store) |
| `courier.status.sync` | Sync courier status | STANDARD | RESOURCE_STORE | all of: orders.view (same store) |
| `courier.settings.view` | View courier settings | STANDARD | ACTIVE_STORE | — |
| `courier.settings.manage` | Manage courier settings | ELEVATED | ACTIVE_STORE | all of: courier.settings.view (same store) |
| `courier.webhooks.view` | View courier webhooks | STANDARD | ACTIVE_STORE | — |
| `courier.webhooks.raw.view` | Reveal raw webhooks | ELEVATED | ACTIVE_STORE | all of: courier.webhooks.view (same store) |
| `courier.webhooks.retry` | Retry courier webhooks | ELEVATED | ACTIVE_STORE | all of: courier.webhooks.view (same store) |

## Customers (GLOBAL)

| Key | Label | Risk | Access mode | Dependencies |
| --- | --- | --- | --- | --- |
| `customers.lookup` | Look up customers | STANDARD | GLOBAL | — |
| `customers.view` | View customers | STANDARD | GLOBAL_ENTITY_WITH_STORE_DATA | — |
| `customers.create` | Create customers | STANDARD | GLOBAL | — |
| `customers.edit` | Edit customers | STANDARD | GLOBAL | — |
| `customers.archive` | Archive customers | STANDARD | GLOBAL | — |
| `customers.restore` | Restore customers | STANDARD | GLOBAL | — |
| `customers.delete` | Delete customers | ELEVATED | GLOBAL | — |

## Ecommerce (GLOBAL)

| Key | Label | Risk | Access mode | Dependencies |
| --- | --- | --- | --- | --- |
| `ecommerce.view` | View ecommerce sites | STANDARD | GLOBAL | — |
| `ecommerce.playground` | Use the API playground | ELEVATED | GLOBAL | all of: ecommerce.view (global) |
| `ecommerce.manage` | Manage storefronts | ELEVATED | GLOBAL | all of: ecommerce.view (global) |
| `ecommerce.keys.manage` | Manage API credentials | ELEVATED | GLOBAL | all of: ecommerce.view (global) |
| `ecommerce.tracking.view` | View tracking logs | STANDARD | GLOBAL | all of: ecommerce.view (global) |
| `ecommerce.tracking.retry` | Retry tracking deliveries | ELEVATED | GLOBAL | all of: ecommerce.view (global) |
| `ecommerce.analytics.view` | View ecommerce analytics | STANDARD | GLOBAL | all of: ecommerce.view (global) |
| `ecommerce.attribution.correct` | Correct site attribution | ELEVATED | GLOBAL | all of: ecommerce.view (global) |

## Expenses (STORE)

| Key | Label | Risk | Access mode | Dependencies |
| --- | --- | --- | --- | --- |
| `expenses.view` | View expenses | STANDARD | ACTIVE_STORE | — |
| `expenses.create` | Create expenses | STANDARD | ACTIVE_STORE | all of: expenses.view (same store) |
| `expenses.edit` | Edit expenses | STANDARD | ACTIVE_STORE | all of: expenses.view (same store) |
| `expenses.delete` | Delete expenses | STANDARD | ACTIVE_STORE | all of: expenses.view (same store) |

## Insight (STORE)

| Key | Label | Risk | Access mode | Dependencies |
| --- | --- | --- | --- | --- |
| `reports.sales.view` | View sales reports | STANDARD | ASSIGNED_STORES | — |
| `reports.dispatch.view` | View dispatch reports | STANDARD | ASSIGNED_STORES | — |
| `reports.returns.view` | View return reports | STANDARD | ASSIGNED_STORES | — |
| `reports.purchases.view` | View purchase reports | STANDARD | ASSIGNED_STORES | — |
| `reports.inventory.view` | View inventory reports | STANDARD | ASSIGNED_STORES | — |
| `reports.courier.view` | View courier reports | STANDARD | ASSIGNED_STORES | — |
| `reports.payments.view` | View payment reports | STANDARD | ASSIGNED_STORES | — |
| `reports.financials.view` | View financial reports | STANDARD | ASSIGNED_STORES | — |
| `reports.export` | Export reports | STANDARD | ASSIGNED_STORES | any of: reports.sales.view (same store), reports.dispatch.view (same store), reports.returns.view (same store), reports.purchases.view (same store), reports.inventory.view (same store), reports.courier.view (same store), reports.payments.view (same store), reports.financials.view (same store) |
| `reports.profit` | View profit figures | ELEVATED | ASSIGNED_STORES | any of: reports.sales.view (same store), reports.dispatch.view (same store), reports.returns.view (same store), reports.purchases.view (same store), reports.inventory.view (same store), reports.courier.view (same store), reports.payments.view (same store), reports.financials.view (same store) |
| `audit.accounting` | View accounting audit | STANDARD | ASSIGNED_STORES | — |

## Inventory (STORE)

| Key | Label | Risk | Access mode | Dependencies |
| --- | --- | --- | --- | --- |
| `inventory.stock.view` | View Stock page | STANDARD | ASSIGNED_STORES | — |
| `inventory.view` | View inventory | STANDARD | ASSIGNED_STORES | — |
| `inventory.racks.view` | View racks | STANDARD | ACTIVE_STORE | — |
| `inventory.racks.manage` | Manage racks | STANDARD | ACTIVE_STORE | all of: inventory.racks.view (same store) |
| `inventory.racks.in` | Rack stock in | STANDARD | ACTIVE_STORE | — |
| `inventory.racks.out` | Rack stock out | STANDARD | ACTIVE_STORE | — |
| `inventory.racks.transfer` | Move stock between racks | STANDARD | ACTIVE_STORE | — |
| `inventory.adjust` | Create adjustments | STANDARD | ACTIVE_STORE | all of: inventory.view (same store) |
| `inventory.adjust.approve` | Approve adjustments | STANDARD | ACTIVE_STORE | all of: inventory.view (same store) |
| `inventory.adjust.reverse` | Reverse adjustments | STANDARD | ACTIVE_STORE | all of: inventory.view (same store) |
| `inventory.override` | Override negative stock | ELEVATED | ACTIVE_STORE | all of: inventory.adjust (same store) |
| `inventory.movements.view` | View movements | STANDARD | ASSIGNED_STORES | all of: inventory.view (same store) |
| `inventory.cost.view` | View inventory cost | STANDARD | ASSIGNED_STORES | all of: inventory.view (same store), costs.view (global) |
| `inventory.reconcile` | Reconcile inventory | STANDARD | ACTIVE_STORE | all of: inventory.view (same store), inventory.movements.view (same store) |
| `inventory.ready_parcel.view` | View Ready Parcel | STANDARD | ACTIVE_STORE | — |
| `inventory.ready_parcel.start` | Start Ready Parcel | STANDARD | ACTIVE_STORE | all of: inventory.ready_parcel.view (same store) |
| `inventory.ready_parcel.update` | Update Ready Parcel | STANDARD | ACTIVE_STORE | all of: inventory.ready_parcel.view (same store) |
| `inventory.ready_parcel.confirm` | Confirm Ready Parcel | STANDARD | ACTIVE_STORE | all of: inventory.ready_parcel.view (same store), inventory.racks.out (same store) |
| `inventory.ready_parcel.discard` | Discard Ready Parcel | STANDARD | ACTIVE_STORE | all of: inventory.ready_parcel.view (same store) |
| `transfers.view` | View transfers | STANDARD | ASSIGNED_STORES | — |
| `transfers.create` | Create transfers | STANDARD | CROSS_STORE | — |
| `transfers.reverse` | Reverse transfers | ELEVATED | CROSS_STORE | all of: transfers.view (same store) |

## Orders (STORE)

| Key | Label | Risk | Access mode | Dependencies |
| --- | --- | --- | --- | --- |
| `orders.view` | View orders | STANDARD | ACTIVE_STORE | — |
| `orders.create` | Create orders | STANDARD | ACTIVE_STORE | all of: products.lookup (global), customers.lookup (global), inventory.stock.view (same store) |
| `orders.edit` | Edit orders | STANDARD | RESOURCE_STORE | all of: orders.view (same store) |
| `orders.edit_price` | Override prices | STANDARD | RESOURCE_STORE | any of: orders.create (same store), orders.edit (same store) |
| `orders.labels.manage` | Manage order labels | STANDARD | RESOURCE_STORE | all of: orders.view (same store) |
| `orders.confirm` | Confirm orders | STANDARD | RESOURCE_STORE | all of: orders.view (same store) |
| `orders.hold` | Hold orders | STANDARD | RESOURCE_STORE | all of: orders.view (same store) |
| `orders.cancel` | Cancel orders | STANDARD | RESOURCE_STORE | all of: orders.view (same store) |
| `orders.delete` | Delete cancelled orders | ELEVATED | RESOURCE_STORE | all of: orders.view (same store) |
| `orders.mark_dispatched` | Mark dispatched | STANDARD | RESOURCE_STORE | all of: orders.view (same store) |
| `orders.status.override` | Override order status | ELEVATED | RESOURCE_STORE | all of: orders.view (same store) |
| `orders.edit_after_dispatch` | Edit after dispatch | ELEVATED | RESOURCE_STORE | all of: orders.view (same store), orders.edit (same store) |
| `orders.stock_override` | Confirm despite shortage | ELEVATED | RESOURCE_STORE | all of: orders.view (same store), orders.confirm (same store) |
| `invoices.print` | Print invoices | STANDARD | RESOURCE_STORE | all of: orders.view (same store) |

## Payment Batches (STORE)

| Key | Label | Risk | Access mode | Dependencies |
| --- | --- | --- | --- | --- |
| `payments.batches.view` | View payment batches | STANDARD | ACTIVE_STORE | — |
| `payments.batches.create` | Create payment batches | STANDARD | ACTIVE_STORE | all of: payments.batches.view (same store) |
| `payments.batches.manage` | Manage payment batches | STANDARD | ACTIVE_STORE | all of: payments.batches.view (same store) |

## Payments (STORE)

| Key | Label | Risk | Access mode | Dependencies |
| --- | --- | --- | --- | --- |
| `payments.view` | View payments | STANDARD | ACTIVE_STORE | — |
| `payments.record` | Record payments | STANDARD | ACTIVE_STORE | all of: payments.view (same store) |
| `payments.import` | Import payments | STANDARD | ACTIVE_STORE | all of: payments.view (same store) |
| `payments.verify` | Verify payments | STANDARD | ACTIVE_STORE | all of: payments.view (same store) |
| `payments.sync` | Sync payments | STANDARD | ACTIVE_STORE | all of: payments.view (same store) |
| `payments.match` | Match payments to orders | STANDARD | CROSS_STORE | all of: payments.view (same store), orders.view (resource store) |

## Printing (STORE)

| Key | Label | Risk | Access mode | Dependencies |
| --- | --- | --- | --- | --- |
| `printing.settings.view` | View printing settings | STANDARD | ACTIVE_STORE | — |
| `printing.settings.manage` | Manage printing settings | STANDARD | ACTIVE_STORE | all of: printing.settings.view (same store) |
| `price_tags.print` | Print price tags | STANDARD | ACTIVE_STORE | — |

## Purchasing (STORE)

| Key | Label | Risk | Access mode | Dependencies |
| --- | --- | --- | --- | --- |
| `purchases.view` | View purchases | STANDARD | ACTIVE_STORE | — |
| `purchases.create` | Create purchases | STANDARD | ACTIVE_STORE | all of: products.lookup (global) |
| `purchases.edit` | Edit purchases | STANDARD | ACTIVE_STORE | all of: purchases.view (same store) |
| `purchases.cancel` | Cancel purchases | STANDARD | ACTIVE_STORE | all of: purchases.view (same store) |
| `purchases.receive` | Receive purchases | STANDARD | ACTIVE_STORE | all of: purchases.view (same store) |
| `purchases.complete` | Complete purchases | STANDARD | ACTIVE_STORE | all of: purchases.view (same store) |
| `purchases.extra_received` | Record extra received | STANDARD | ACTIVE_STORE | all of: purchases.view (same store) |

## Returns (STORE)

| Key | Label | Risk | Access mode | Dependencies |
| --- | --- | --- | --- | --- |
| `returns.view` | View returns | STANDARD | ACTIVE_STORE | — |
| `returns.inspect` | Inspect returns | STANDARD | RESOURCE_STORE | all of: returns.view (same store) |
| `returns.process` | Start return processing | STANDARD | RESOURCE_STORE | all of: returns.view (same store) |
| `returns.delivery_result` | Record delivery outcomes | STANDARD | RESOURCE_STORE | all of: returns.view (same store) |
| `returns.outcome` | Record return outcomes | STANDARD | RESOURCE_STORE | all of: returns.view (same store) |
| `exchanges.manage` | Manage exchanges | STANDARD | RESOURCE_STORE | all of: returns.view (same store), orders.create (same store) |
| `exchanges.goods_receipt_override` | Reverse goods receipt | ELEVATED | RESOURCE_STORE | all of: exchanges.manage (same store) |
| `refunds.record` | Record refunds | STANDARD | RESOURCE_STORE | all of: orders.view (same store) |
| `refunds.manage` | Manage refunds | STANDARD | RESOURCE_STORE | all of: orders.view (same store) |
| `refunds.override` | Refund above collected | ELEVATED | RESOURCE_STORE | all of: refunds.record (same store) |

## Store settings (STORE)

| Key | Label | Risk | Access mode | Dependencies |
| --- | --- | --- | --- | --- |
| `store.settings.view` | View store settings | STANDARD | ACTIVE_STORE | — |
| `store.settings.manage` | Manage store settings | STANDARD | ACTIVE_STORE | all of: store.settings.view (same store) |
| `store.delivery.manage` | Manage delivery charges | STANDARD | ACTIVE_STORE | all of: store.settings.view (same store) |

## Suppliers (GLOBAL)

| Key | Label | Risk | Access mode | Dependencies |
| --- | --- | --- | --- | --- |
| `suppliers.view` | View suppliers | STANDARD | GLOBAL_ENTITY_WITH_STORE_DATA | — |
| `suppliers.create` | Create suppliers | STANDARD | GLOBAL | all of: suppliers.view (global) |
| `suppliers.edit` | Edit suppliers | STANDARD | GLOBAL | all of: suppliers.view (global) |
| `suppliers.archive` | Archive suppliers | STANDARD | GLOBAL | all of: suppliers.view (global) |
| `suppliers.delete` | Delete suppliers | ELEVATED | GLOBAL | all of: suppliers.view (global) |

## Report families (8 keys)

`reports.sales.view`, `reports.dispatch.view`, `reports.returns.view`, `reports.purchases.view`, `reports.inventory.view`, `reports.courier.view`, `reports.payments.view`, `reports.financials.view`

## Counts

- **145 keys**: 47 GLOBAL / 98 STORE.
- **Risk**: 121 STANDARD / 23 ELEVATED / 1 SYSTEM.
