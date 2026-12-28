# Permission matrix

<!--
  The catalogue code is the single source of truth. The tables at the bottom of
  this file are generated from src/lib/permissions/catalogue.ts — regenerate
  them with `node --import tsx scripts/generate-permission-matrix.ts` after any
  catalogue change.
-->

The BMS permission system is a **two-scope catalogue**. Every key declares its
scope, risk level, data access mode and prerequisite dependencies, and the
authorize engine enforces all of it on every read and write. `RolePermission`
rows store only **direct administrator selections**; the dependency and security
behaviour lives in code (`src/lib/permissions/catalogue.ts` and
`src/lib/permissions/dependencies.ts`), never in the database.

## Direct versus effective permissions

A role's permissions are stored as **direct selections** — what an administrator
explicitly ticked. What a holder of that role can actually do is the **effective
set**: the direct selections plus every prerequisite the catalogue requires
automatically, transitively.

- **Nothing derived is persisted.** Automatic `allOf` prerequisites are computed
  by `expandGrants()` every time an effective set is built (session loading,
  authorization, assignment validation, the Role Editor). A catalogue change can
  therefore never leave a stale grant behind.
- **An automatically included prerequisite works at runtime.** Session loading
  expands each role into its effective set, so a prerequisite granted only
  because something else needed it passes an independent
  `can()` / `canInStore()` check exactly like a direct selection.
- **Dependency sources are tracked, not a boolean.** Each automatic grant records
  the direct selections that require it, which is what lets the Role Editor show
  *why* a box is on and decide when it can be released.
- **Release rules.** Deselecting a permission recalculates the closure; a
  dependency is released only when no remaining direct permission needs it *and*
  it was not independently selected. When several permissions require the same
  prerequisite, it stays until every one of them is removed. A permission the
  administrator selected himself is never mistaken for an automatic one and
  survives the removal of its dependants.

## Store-target authorization

Permission checks are always made against the store the operation actually
touches, never against the caller's currently-selected (active) store:

- **Creation** operations check `canInStore(user, targetStoreId, permission)`
  for the store named in the request (`storeAction` with
  `targetStoreFromInput`, plus the same check inside the command).
- **Resource** operations (post, reverse, delete, receive, ...) load the
  record and derive its owning store(s) from the database server-side
  (`resourceStoreAction`), never from client input. Transfers require the
  permission in **both** source and destination stores independently;
  reversal re-verifies both original stores.
- Mere membership (`hasStoreAccess`) is not a permission and never
  substitutes for one. Switching the active store grants nothing; the
  selection is only a UI default and is re-validated against the caller's
  active assignments on every request, so a stale or manipulated `bms_store`
  cookie cannot widen access. Inactive or deleted stores are never usable.
- GLOBAL permissions never satisfy a store-scoped check and STORE
  permissions never satisfy a global one; only super administrators cross
  scopes. Order creation additionally requires the order-creation scope
  (`orders.create` stores, a subset of `inventory.stock.view` stores — see
  `docs/stock-visibility.md`).

## `anyOf` dependencies

An `anyOf` group is an alternative, never a checklist. The Role Editor asks the
administrator to pick **one** eligible prerequisite, shows every alternative with
its description, and records the pick in `RoleDependencyChoice`, keyed by the
permission that needed it. The chosen alternative is an automatic dependency of
that permission — it is not written into `RolePermission` as an independent
grant. If an alternative is already directly selected it is used as-is without
duplicating the grant, and when the dependant is removed the choice is released
unless something else still requires it.

## Cross-scope dependencies

The catalogue contains dependencies that cross the Global/Store boundary — for
example `inventory.cost.view` (STORE) requires `costs.view` (GLOBAL). A role
**never** adds a permission from the other scope to itself:

- prerequisites in the role's own scope are included automatically;
- cross-scope prerequisites are displayed as **external requirements**;
- they are validated against the user's combined Global and Store permissions
  when roles are assigned, and again when authorization is evaluated;
- no other role is ever modified to satisfy one.

## How the engine enforces keys

- `can(user, key)` / `canInStore(user, storeId, key)` — the effective set plus
  the declared prerequisite closure, evaluated per check
  (`evaluateDependencies` in `src/lib/auth/authorize.ts`).
- `globalAction` / `storeAction` / `resourceStoreAction`
  (`src/lib/action-guard.ts`) wrap every server action: authenticate →
  **permission check (denial outranks validation)** → schema validation →
  authoritative target-store check on the parsed input → handler → denial audit.
  `resourceStoreAction` resolves the store that *owns the record* from the
  submitted identifier and re-checks the exact permissions there, so the globally
  selected store can neither widen nor wrongly deny access. An unpermitted caller
  probing with invalid payloads receives `FORBIDDEN`, never schema feedback.
- Report family visibility uses `REPORT_FAMILY_KEYS` — there is no
  `reports.view` key. `reports.export` gates export and declares an `anyOf`
  dependency on the report families; `reports.profit` likewise requires exactly
  one family.

## Exchange permissions

`exchanges.manage` no longer exists. Exchanges are four independent,
STORE-scoped, `RESOURCE_STORE` capabilities, each enforced against the store that
owns the record being touched rather than the globally selected store:

| Key | Allows | Requires (same resource store) |
| --- | --- | --- |
| `exchanges.view` | View exchange history, exchange relationships and pending goods receipts | `orders.view` |
| `exchanges.create` | Create an exchange and initiate its linked replacement order | `exchanges.view`, `orders.create` |
| `exchanges.cancel` | Cancel an exchange and restore eligible original quantities | `exchanges.view`, `orders.cancel` |
| `exchanges.receive` | Confirm physical receipt of the original exchanged goods | `exchanges.view` |
| `exchanges.goods_receipt_override` (ELEVATED) | Reverse an exchanged-goods receipt | `exchanges.receive` |

Holding `exchanges.create` never grants cancellation or receipt. Exchange
processing on a line only begins through the exchange creation workflow, and
`Exchanged` is only recorded through the exchange receipt workflow — neither is
available as a generic line-status action.

## Line-item outcome permissions

The grouped status permissions (`returns.process`, `returns.delivery_result`,
`returns.outcome`) no longer exist. Each line-item outcome is its own
STORE-scoped, `RESOURCE_STORE` permission, each requiring `orders.view` in the
same resource store, and each enforced identically for single-line and bulk
operations:

| Key | Allows |
| --- | --- |
| `orders.lines.mark_delivered` | Mark line quantities Delivered |
| `returns.lines.start_processing` | Move line quantities into Return processing |
| `returns.lines.mark_returned` | Mark received quantities Returned |
| `returns.lines.mark_damaged` | Mark quantities Damaged |
| `returns.lines.mark_lost` | Mark quantities Lost |

The existing order-level permissions (`orders.cancel`, `orders.confirm`,
`orders.hold`) are unchanged and never imply any line-level permission.

## Regenerating the client and reseeding

The permission architecture keeps `anyOf` dependency choices in their own
`RoleDependencyChoice` table, so both seeds need a Prisma Client generated from
the current `prisma/schema.prisma`. After pulling changes that touch the schema,
regenerate before seeding:

```bash
npm run db:generate   # regenerate Prisma Client from prisma/schema.prisma
npm run db:migrate    # apply pending migrations to the target database
npm run db:seed       # development seed (alias for db:seed:dev)
npm run db:seed:prod  # production bootstrap
```

If the generated client is older than the schema, the seed stops immediately
with a message naming the missing model delegate and these two commands, before
writing any rows. Previously it died part-way through with
`Cannot read properties of undefined (reading 'deleteMany')` after the catalogue
and some role templates had already been written.

## Migrating from the broad keys

The broad keys were replaced while preserving existing access. The mapping
below is retained for operators adopting the current catalogue on an existing
database:

| Old key | Replaced by |
| --- | --- |
| `exchanges.manage` | `exchanges.view` + `exchanges.create` + `exchanges.cancel` + `exchanges.receive` |
| `returns.delivery_result` | `orders.lines.mark_delivered` |
| `returns.process` | `returns.lines.start_processing` |
| `returns.outcome` | `returns.lines.mark_returned` + `returns.lines.mark_damaged` + `returns.lines.mark_lost` |

Exchange history, relationships and pending receipts used to be visible to
anyone who could open an order, so every role holding `orders.view` also received
`exchanges.view`. That is the only widening, and it is read-only. No new
operational capability was granted beyond the compatibility mapping, and the
obsolete `Permission` rows were deleted (cascading their `RolePermission` rows),
so the keys are gone from the catalogue, the role editor and runtime
authorization. `exchanges.goods_receipt_override` keeps its grant but now
requires `exchanges.receive`.

## Risk levels

| Risk | Meaning |
| --- | --- |
| STANDARD | Day-to-day operations. |
| ELEVATED | Destructive or security-sensitive. Only assignable in the admin role editor by a super administrator or a holder of `roles.elevated.manage`, and kept off the shipped templates. Grantability is judged on the **effective** set, so an automatically included elevated prerequisite needs the same authority as a directly selected one. |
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

<!-- BEGIN GENERATED: catalogue tables -->

**170 keys** (56 GLOBAL / 114 STORE).

ELEVATED: `products.delete`, `products.export`, `products.import`, `customers.delete`, `suppliers.delete`, `stores.manage`, `stores.operation.override`, `media.delete`, `media.permanent_delete`, `media.settings.manage`, `ecommerce.playground`, `ecommerce.manage`, `ecommerce.keys.manage`, `ecommerce.tracking.retry`, `ecommerce.attribution.correct`, `orders.delete`, `orders.status.override`, `orders.edit_after_dispatch`, `orders.stock_override`, `orders.change_code`, `exchanges.goods_receipt_override`, `refunds.override`, `inventory.override`, `transfers.reverse`, `courier.settings.manage`, `courier.webhooks.raw.view`, `courier.webhooks.retry`, `meta.settings.manage`, `communications.identity.manage`, `store.payments.manage`, `accounting_batches.revert`, `reports.profit`.

SYSTEM: `roles.elevated.manage`.

### Catalogue (GLOBAL)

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
| `products.export` | Export products | ELEVATED | GLOBAL | — |
| `products.import` | Import products | ELEVATED | GLOBAL | — |
| `catalog.categories.manage` | Manage categories | STANDARD | GLOBAL | — |
| `catalog.brands.manage` | Manage brands | STANDARD | GLOBAL | — |
| `catalog.attributes.manage` | Manage attributes | STANDARD | GLOBAL | — |
| `costs.view` | View costs and valuation | STANDARD | GLOBAL | — |
| `costs.edit` | Edit current cost | STANDARD | GLOBAL | — |

### Customers (GLOBAL)

| Key | Label | Risk | Access mode | Dependencies |
| --- | --- | --- | --- | --- |
| `customers.lookup` | Look up customers | STANDARD | GLOBAL | — |
| `customers.view` | View customers | STANDARD | GLOBAL_ENTITY_WITH_STORE_DATA | — |
| `customers.create` | Create customers | STANDARD | GLOBAL | — |
| `customers.edit` | Edit customers | STANDARD | GLOBAL | — |
| `customers.archive` | Archive customers | STANDARD | GLOBAL | — |
| `customers.restore` | Restore customers | STANDARD | GLOBAL | — |
| `customers.delete` | Delete customers | ELEVATED | GLOBAL | — |

### Suppliers (GLOBAL)

| Key | Label | Risk | Access mode | Dependencies |
| --- | --- | --- | --- | --- |
| `suppliers.view` | View suppliers | STANDARD | GLOBAL_ENTITY_WITH_STORE_DATA | — |
| `suppliers.create` | Create suppliers | STANDARD | GLOBAL | all of: `suppliers.view` (global role) |
| `suppliers.edit` | Edit suppliers | STANDARD | GLOBAL | all of: `suppliers.view` (global role) |
| `suppliers.archive` | Archive suppliers | STANDARD | GLOBAL | all of: `suppliers.view` (global role) |
| `suppliers.delete` | Delete suppliers | ELEVATED | GLOBAL | all of: `suppliers.view` (global role) |

### Administration (GLOBAL)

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

### Media (GLOBAL)

| Key | Label | Risk | Access mode | Dependencies |
| --- | --- | --- | --- | --- |
| `media.read` | Browse media library | STANDARD | GLOBAL | — |
| `media.write` | Upload media | STANDARD | GLOBAL | all of: `media.read` (global role) |
| `media.edit` | Organize media | STANDARD | GLOBAL | all of: `media.read` (global role) |
| `media.delete` | Move media to recycle bin | ELEVATED | GLOBAL | all of: `media.read` (global role) |
| `media.restore` | Restore media | STANDARD | GLOBAL | all of: `media.read` (global role) |
| `media.permanent_delete` | Permanently delete media | ELEVATED | GLOBAL | all of: `media.read` (global role) |
| `media.settings.manage` | Manage media settings | ELEVATED | GLOBAL | all of: `media.read` (global role) |

### Ecommerce (GLOBAL)

| Key | Label | Risk | Access mode | Dependencies |
| --- | --- | --- | --- | --- |
| `ecommerce.view` | View ecommerce sites | STANDARD | GLOBAL | — |
| `ecommerce.playground` | Use the API playground | ELEVATED | GLOBAL | all of: `ecommerce.view` (global role) |
| `ecommerce.manage` | Manage storefronts | ELEVATED | GLOBAL | all of: `ecommerce.view` (global role) |
| `ecommerce.keys.manage` | Manage API credentials | ELEVATED | GLOBAL | all of: `ecommerce.view` (global role) |
| `ecommerce.tracking.view` | View tracking logs | STANDARD | GLOBAL | all of: `ecommerce.view` (global role) |
| `ecommerce.tracking.retry` | Retry tracking deliveries | ELEVATED | GLOBAL | all of: `ecommerce.view` (global role) |
| `ecommerce.analytics.view` | View ecommerce analytics | STANDARD | GLOBAL | all of: `ecommerce.view` (global role) |
| `ecommerce.attribution.correct` | Correct site attribution | ELEVATED | GLOBAL | all of: `ecommerce.view` (global role) |

### Orders (STORE)

| Key | Label | Risk | Access mode | Dependencies |
| --- | --- | --- | --- | --- |
| `orders.view` | View orders | STANDARD | ACTIVE_STORE | — |
| `orders.create` | Create orders | STANDARD | ACTIVE_STORE | all of: `products.lookup` (global role), `customers.lookup` (global role), `inventory.stock.view` (same store) |
| `orders.create.in_store` | Create in-store orders | STANDARD | ACTIVE_STORE | all of: `orders.create` (same store) |
| `orders.create.facebook` | Create Facebook orders | STANDARD | ACTIVE_STORE | all of: `orders.create` (same store) |
| `orders.create.website` | Create website orders | STANDARD | ACTIVE_STORE | all of: `orders.create` (same store) |
| `orders.create.other` | Create other-channel orders | STANDARD | ACTIVE_STORE | all of: `orders.create` (same store) |
| `orders.edit` | Edit orders | STANDARD | RESOURCE_STORE | all of: `orders.view` (same store) |
| `orders.edit_price` | Override prices | STANDARD | RESOURCE_STORE | any of: `orders.create` (same store), `orders.edit` (same store) |
| `orders.labels.manage` | Manage order labels | STANDARD | RESOURCE_STORE | all of: `orders.view` (same store) |
| `orders.confirm` | Confirm orders | STANDARD | RESOURCE_STORE | all of: `orders.view` (same store) |
| `orders.hold` | Hold orders | STANDARD | RESOURCE_STORE | all of: `orders.view` (same store) |
| `orders.cancel` | Cancel orders | STANDARD | RESOURCE_STORE | all of: `orders.view` (same store) |
| `orders.delete` | Delete cancelled orders | ELEVATED | RESOURCE_STORE | all of: `orders.view` (same store) |
| `orders.mark_dispatched` | Mark dispatched | STANDARD | RESOURCE_STORE | all of: `orders.view` (same store) |
| `orders.status.override` | Override order status | ELEVATED | RESOURCE_STORE | all of: `orders.view` (same store) |
| `orders.edit_after_dispatch` | Edit after dispatch | ELEVATED | RESOURCE_STORE | all of: `orders.view` (same store), `orders.edit` (same store) |
| `orders.stock_override` | Confirm despite shortage | ELEVATED | RESOURCE_STORE | all of: `orders.view` (same store), `orders.confirm` (same store) |
| `orders.change_code` | Change order code | ELEVATED | RESOURCE_STORE | all of: `orders.view` (same store) |
| `invoices.print` | Print invoices | STANDARD | RESOURCE_STORE | all of: `orders.view` (same store) |

### Returns (STORE)

| Key | Label | Risk | Access mode | Dependencies |
| --- | --- | --- | --- | --- |
| `returns.view` | View returns | STANDARD | ACTIVE_STORE | — |
| `returns.inspect` | Inspect returns | STANDARD | RESOURCE_STORE | all of: `returns.view` (same store) |
| `refunds.record` | Record refunds | STANDARD | RESOURCE_STORE | all of: `orders.view` (same store) |
| `refunds.manage` | Manage refunds | STANDARD | RESOURCE_STORE | all of: `orders.view` (same store) |
| `refunds.override` | Refund above collected | ELEVATED | RESOURCE_STORE | all of: `refunds.record` (same store) |

### Line outcomes (STORE)

| Key | Label | Risk | Access mode | Dependencies |
| --- | --- | --- | --- | --- |
| `orders.lines.mark_delivered` | Mark line quantities delivered | STANDARD | RESOURCE_STORE | all of: `orders.view` (same store) |
| `returns.lines.start_processing` | Start return processing on line quantities | STANDARD | RESOURCE_STORE | all of: `orders.view` (same store) |
| `returns.lines.mark_returned` | Mark quantities returned | STANDARD | RESOURCE_STORE | all of: `orders.view` (same store) |
| `returns.lines.mark_damaged` | Mark quantities damaged | STANDARD | RESOURCE_STORE | all of: `orders.view` (same store) |
| `returns.lines.mark_lost` | Mark quantities lost | STANDARD | RESOURCE_STORE | all of: `orders.view` (same store) |

### Exchanges (STORE)

| Key | Label | Risk | Access mode | Dependencies |
| --- | --- | --- | --- | --- |
| `exchanges.view` | View exchanges | STANDARD | RESOURCE_STORE | all of: `orders.view` (record's store) |
| `exchanges.create` | Create exchanges | STANDARD | RESOURCE_STORE | all of: `exchanges.view` (record's store), `orders.create` (same store) |
| `exchanges.cancel` | Cancel exchanges | STANDARD | RESOURCE_STORE | all of: `exchanges.view` (record's store), `orders.cancel` (record's store) |
| `exchanges.receive` | Receive exchange goods | STANDARD | RESOURCE_STORE | all of: `exchanges.view` (record's store) |
| `exchanges.goods_receipt_override` | Reverse goods receipt | ELEVATED | RESOURCE_STORE | all of: `exchanges.receive` (record's store) |

### Inventory (STORE)

| Key | Label | Risk | Access mode | Dependencies |
| --- | --- | --- | --- | --- |
| `inventory.stock.view` | View Stock page | STANDARD | ASSIGNED_STORES | — |
| `inventory.view` | View inventory | STANDARD | ASSIGNED_STORES | — |
| `inventory.racks.view` | View racks | STANDARD | ACTIVE_STORE | — |
| `inventory.racks.manage` | Manage racks | STANDARD | ACTIVE_STORE | all of: `inventory.racks.view` (same store) |
| `inventory.racks.in` | Rack stock in | STANDARD | ACTIVE_STORE | — |
| `inventory.racks.out` | Rack stock out | STANDARD | ACTIVE_STORE | — |
| `inventory.racks.transfer` | Move stock between racks | STANDARD | ACTIVE_STORE | — |
| `inventory.adjust` | Create adjustments | STANDARD | ACTIVE_STORE | all of: `inventory.view` (same store) |
| `inventory.adjust.approve` | Approve adjustments | STANDARD | ACTIVE_STORE | all of: `inventory.view` (same store) |
| `inventory.adjust.reverse` | Reverse adjustments | STANDARD | ACTIVE_STORE | all of: `inventory.view` (same store) |
| `inventory.override` | Override negative stock | ELEVATED | ACTIVE_STORE | all of: `inventory.adjust` (same store) |
| `inventory.movements.view` | View movements | STANDARD | ASSIGNED_STORES | all of: `inventory.view` (same store) |
| `inventory.cost.view` | View inventory cost | STANDARD | ASSIGNED_STORES | all of: `inventory.view` (same store), `costs.view` (global role) |
| `inventory.reconcile` | Reconcile inventory | STANDARD | ACTIVE_STORE | all of: `inventory.view` (same store), `inventory.movements.view` (same store) |
| `inventory.ready_parcel.view` | View Ready Parcel | STANDARD | ACTIVE_STORE | — |
| `inventory.ready_parcel.start` | Start Ready Parcel | STANDARD | ACTIVE_STORE | all of: `inventory.ready_parcel.view` (same store) |
| `inventory.ready_parcel.update` | Update Ready Parcel | STANDARD | ACTIVE_STORE | all of: `inventory.ready_parcel.view` (same store) |
| `inventory.ready_parcel.confirm` | Confirm Ready Parcel | STANDARD | ACTIVE_STORE | all of: `inventory.ready_parcel.view` (same store), `inventory.racks.out` (same store) |
| `inventory.ready_parcel.discard` | Discard Ready Parcel | STANDARD | ACTIVE_STORE | all of: `inventory.ready_parcel.view` (same store) |
| `transfers.view` | View transfers | STANDARD | ASSIGNED_STORES | — |
| `transfers.create` | Create transfers | STANDARD | CROSS_STORE | — |
| `transfers.reverse` | Reverse transfers | ELEVATED | CROSS_STORE | all of: `transfers.view` (same store) |

### Purchasing (STORE)

| Key | Label | Risk | Access mode | Dependencies |
| --- | --- | --- | --- | --- |
| `purchases.view` | View purchases | STANDARD | ACTIVE_STORE | — |
| `purchases.create` | Create purchases | STANDARD | ACTIVE_STORE | all of: `products.lookup` (global role) |
| `purchases.edit` | Edit purchases | STANDARD | ACTIVE_STORE | all of: `purchases.view` (same store) |
| `purchases.cancel` | Cancel purchases | STANDARD | ACTIVE_STORE | all of: `purchases.view` (same store) |
| `purchases.receive` | Receive purchases | STANDARD | ACTIVE_STORE | all of: `purchases.view` (same store) |
| `purchases.complete` | Complete purchases | STANDARD | ACTIVE_STORE | all of: `purchases.view` (same store) |
| `purchases.extra_received` | Record extra received | STANDARD | ACTIVE_STORE | all of: `purchases.view` (same store) |

### Courier (STORE)

| Key | Label | Risk | Access mode | Dependencies |
| --- | --- | --- | --- | --- |
| `courier.booking.create` | Book courier parcels | STANDARD | RESOURCE_STORE | all of: `orders.view` (same store) |
| `courier.booking.manual` | Manual courier booking | STANDARD | RESOURCE_STORE | all of: `orders.view` (same store) |
| `courier.booking.cancel` | Cancel courier bookings | STANDARD | RESOURCE_STORE | all of: `orders.view` (same store) |
| `courier.booking.resume` | Resume courier bookings | STANDARD | RESOURCE_STORE | all of: `orders.view` (same store) |
| `courier.status.sync` | Sync courier status | STANDARD | RESOURCE_STORE | all of: `orders.view` (same store) |
| `courier.settings.view` | View courier settings | STANDARD | ACTIVE_STORE | — |
| `courier.settings.manage` | Manage courier settings | ELEVATED | ACTIVE_STORE | all of: `courier.settings.view` (same store) |
| `courier.webhooks.view` | View courier webhooks | STANDARD | ACTIVE_STORE | — |
| `courier.webhooks.raw.view` | Reveal raw webhooks | ELEVATED | ACTIVE_STORE | all of: `courier.webhooks.view` (same store) |
| `courier.webhooks.retry` | Retry courier webhooks | ELEVATED | ACTIVE_STORE | all of: `courier.webhooks.view` (same store) |

### Printing (STORE)

| Key | Label | Risk | Access mode | Dependencies |
| --- | --- | --- | --- | --- |
| `printing.settings.view` | View printing settings | STANDARD | ACTIVE_STORE | — |
| `printing.settings.manage` | Manage printing settings | STANDARD | ACTIVE_STORE | all of: `printing.settings.view` (same store) |
| `price_tags.print` | Print price tags | STANDARD | ACTIVE_STORE | — |

### Communications (STORE)

| Key | Label | Risk | Access mode | Dependencies |
| --- | --- | --- | --- | --- |
| `meta.settings.view` | View Meta messaging settings | STANDARD | ACTIVE_STORE | — |
| `meta.settings.manage` | Manage Meta messaging settings | ELEVATED | ACTIVE_STORE | all of: `meta.settings.view` (same store) |
| `communications.history.view` | View communication history | STANDARD | ASSIGNED_STORES | — |
| `communications.identity.manage` | Link communication identities | ELEVATED | RESOURCE_STORE | all of: `communications.history.view` (same store) |
| `communications.send` | Send conversation messages | STANDARD | RESOURCE_STORE | all of: `communications.history.view` (same store) |

### Store settings (STORE)

| Key | Label | Risk | Access mode | Dependencies |
| --- | --- | --- | --- | --- |
| `store.settings.view` | View store settings | STANDARD | ACTIVE_STORE | — |
| `store.settings.manage` | Manage store settings | STANDARD | ACTIVE_STORE | all of: `store.settings.view` (same store) |
| `store.delivery.manage` | Manage delivery charges | STANDARD | ACTIVE_STORE | all of: `store.settings.view` (same store) |
| `store.payments.manage` | Manage store payment methods | ELEVATED | ACTIVE_STORE | all of: `store.settings.view` (same store) |

### Payments (STORE)

| Key | Label | Risk | Access mode | Dependencies |
| --- | --- | --- | --- | --- |
| `payments.view` | View payments | STANDARD | ACTIVE_STORE | — |
| `payments.record` | Record payments | STANDARD | ACTIVE_STORE | all of: `payments.view` (same store) |
| `payments.import` | Import payments | STANDARD | ACTIVE_STORE | all of: `payments.view` (same store) |
| `payments.verify` | Verify payments | STANDARD | ACTIVE_STORE | all of: `payments.view` (same store) |
| `payments.sync` | Sync payments | STANDARD | ACTIVE_STORE | all of: `payments.view` (same store) |
| `payments.match` | Match payments to orders | STANDARD | CROSS_STORE | all of: `payments.view` (same store), `orders.view` (record's store) |

### Payment Batches (STORE)

| Key | Label | Risk | Access mode | Dependencies |
| --- | --- | --- | --- | --- |
| `payments.batches.view` | View payment batches | STANDARD | ACTIVE_STORE | — |
| `payments.batches.create` | Create payment batches | STANDARD | ACTIVE_STORE | all of: `payments.batches.view` (same store) |
| `payments.batches.manage` | Manage payment batches | STANDARD | ACTIVE_STORE | all of: `payments.batches.view` (same store) |

### Expenses (STORE)

| Key | Label | Risk | Access mode | Dependencies |
| --- | --- | --- | --- | --- |
| `expenses.view` | View expenses | STANDARD | ACTIVE_STORE | — |
| `expenses.create` | Create expenses | STANDARD | ACTIVE_STORE | all of: `expenses.view` (same store) |
| `expenses.edit` | Edit expenses | STANDARD | ACTIVE_STORE | all of: `expenses.view` (same store) |
| `expenses.delete` | Delete expenses | STANDARD | ACTIVE_STORE | all of: `expenses.view` (same store) |

### Accounting Batches (STORE)

| Key | Label | Risk | Access mode | Dependencies |
| --- | --- | --- | --- | --- |
| `accounting_batches.view` | View accounting batches | STANDARD | ACTIVE_STORE | — |
| `accounting_batches.create` | Create accounting batches | STANDARD | ACTIVE_STORE | all of: `accounting_batches.view` (same store) |
| `accounting_batches.finalize` | Finalize accounting batches | STANDARD | ACTIVE_STORE | all of: `accounting_batches.view` (same store) |
| `accounting_batches.revert` | Revert accounted batches | ELEVATED | ACTIVE_STORE | all of: `accounting_batches.view` (same store) |
| `accounting_batches.delete` | Delete accounting batches | STANDARD | ACTIVE_STORE | all of: `accounting_batches.view` (same store) |

### Insight (STORE)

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
| `reports.export` | Export reports | STANDARD | ASSIGNED_STORES | any of: `reports.sales.view` (same store), `reports.dispatch.view` (same store), `reports.returns.view` (same store), `reports.purchases.view` (same store), `reports.inventory.view` (same store), `reports.courier.view` (same store), `reports.payments.view` (same store), `reports.financials.view` (same store) |
| `reports.profit` | View profit figures | ELEVATED | ASSIGNED_STORES | any of: `reports.sales.view` (same store), `reports.dispatch.view` (same store), `reports.returns.view` (same store), `reports.purchases.view` (same store), `reports.inventory.view` (same store), `reports.courier.view` (same store), `reports.payments.view` (same store), `reports.financials.view` (same store) |
| `audit.accounting` | View accounting audit | STANDARD | ASSIGNED_STORES | — |

<!-- END GENERATED: catalogue tables -->
