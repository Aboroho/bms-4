# Domain and database mapping

## Storage conventions

- PostgreSQL is the only configured database provider. Prisma Client is generated for the client engine and uses `@prisma/adapter-pg` at runtime.
- Primary keys are opaque strings (normally Prisma `cuid()` values); human-readable business document codes are separate and allocated through `DocumentSequence`.
- Money is generally `Decimal(14,2)` and quantities are integer units. Timestamps use millisecond `timestamptz` and are stored in UTC; business-facing dates/times use `Asia/Dhaka` helpers.
- JSON columns hold bounded auxiliary metadata/provider payloads/settings; they do not replace typed relations for inventory document references.
- Entity `version` fields support optimistic concurrency in workflows that can be edited concurrently.

## Principal model map

| Domain | Prisma models | Important relations / semantics |
|---|---|---|
| Identity & access | `User`, `Session`, `Account`, `Verification`, `Role`, `Permission`, `RolePermission`, `UserStore` | Better Auth owns identity/session records. A user has a role and store assignments; permissions are normalized role-to-permission rows. Store scope is separate from permission grants. |
| Locations & configuration | `Store`, `Employee`, `AppSetting`, `BarcodeSequence`, `DocumentSequence` | Store may be `STORE` or `WAREHOUSE`. Employee may optionally link to one user. Settings are key/JSON records; sequences allocate business codes/barcodes. |
| Catalogue | `Category`, `Brand`, `Attribute`, `AttributeValue`, `Product`, `ProductImage`, `ProductAttribute`, `ProductAttributeValue`, `ProductVariant`, `ProductVariantAttribute`, `StockItem` | Product vocabulary and variant matrix resolve to a shared sellable `StockItem`. A variant has at most one stock item; regular products use one stock item without a variant. Product/variant identifiers are copied onto document lines. |
| Inventory | `InventoryBalance`, `InventoryMovement`, `InventoryAdjustment`, `InventoryAdjustmentLine`, `Transfer`, `TransferLine`, `InventoryRack`, `RackStock`, `RackPending`, `ReadyParcelBatch`, `ReadyParcelBatchOrder`, `ReadyParcelBatchEvent` | `InventoryBalance` is the current bucket projection. `InventoryMovement` is the application-level append-only history. Adjustment and transfer documents own typed line rows. Racks/pending placement are a separate physical-location projection, not ledger buckets. Ready Parcel stores stable batch membership, frozen decisions/allocations, actor events, and immutable completion snapshots. |
| Purchasing | `Supplier`, `Purchase`, `PurchaseLine`, `PurchaseReceipt`, `PurchaseReceiptLine` | A purchase belongs to one store and has vendor/document snapshots. Receipt line points to its purchase line, stock item, and movements. Extra receipt quantities are separately flagged and do not enter the ordered-quantity identity. |
| Customers & orders | `Customer`, `CustomerAddress`, `Order`, `OrderLine`, `OrderStatusHistory`, `OrderDeliveryLog`, `OrderCollectable`, `OrderCollection`, `OrderCharge` | Order keeps customer/delivery snapshots plus optional customer FK. Each line holds one status and stock/cost/price snapshots. Partial status changes split a line. Status history can reference the affected line/quantity. The order-only `PACKAGED` status, batch reference, and actor/time fields bridge Ready Parcel confirmation and separate courier dispatch. Customer money lives in three record tables: `OrderCollectable` (one authoritative amount per order), `OrderCollection` (source `MANUAL`/`ONLINE`/`COURIER`, unique per order+source+sourceKey) and `OrderCharge` (courier/manual/system charge types, unique per order+chargeType+sourceKey). No collected total, profit snapshot or association amount is cached on `Order`. |
| Returns, exchanges, refunds | `ReturnEntry`, `ExchangeLink`, `Refund` | Return entry relates a quantity to an order line. Exchange link relates an original order/line to an optional replacement order. Refund is a money record, separate from physical receipt/disposition. |
| Courier, batches & accounting | `CourierAccount`, `CourierConsignment`, `CourierEvent`, `CourierStatusOverride`, `CourierPayment`, `OrderPaymentAssociation`, `Refund`, `PaymentBatch`, `PaymentBatchOrder`, `AccountingBatch`, `Expense` | Provider account credentials are encrypted by the application. A courier payment is a payout batch with a saved latest unmatched-detail snapshot; order associations retain exact matches, inclusion state and match provenance, while the money itself is written to `OrderCollection`/`OrderCharge` rows with deterministic keys. Unmatched rows are review-only, never local orders or order totals. A `PaymentBatch` is store-scoped with summed snapshot totals and `staleOrderCount`; each `PaymentBatchOrder` (one per order) holds the immutable JSON breakdown plus `snapshotAt`/`isStale`. An `AccountingBatch` is store+period scoped, closes payment batches and `Expense` rows, and stores its own finalized totals and reversal audit. |
| Ecommerce | `EcommerceSite`, `EcommerceSiteConfig`, `EcommerceSiteStore`, `EcommerceSiteProduct`, `EcommerceApiCredential`, `EcommerceCustomerAccount`, `EcommerceCustomerSession`, `EcommerceOrder`, `EcommerceIdempotencyRecord`, `EcommerceTrackingLog`, `EcommerceTrackingConfig`, `EcommerceTrackingEvent`, `EcommerceCart`, `EcommerceCoupon` | Site isolation is explicit. API credentials/customer sessions/cart tokens are stored hashed; secret config is encrypted. Ecommerce orders link to normal `Order` rows. Tracking/outbox rows support deduplicated retries. |
| Cross-cutting | `ActivityLog`, `Notification`, `IdempotencyKey`, `ReportExport`, `OrderCacheOutbox` | Activity is an audit feed; notifications carry store/permission visibility. Idempotency records prevent duplicate submissions. Export jobs are user-owned. Cache outbox persists order invalidations, including delete tombstones. |

## Inventory movement reference mapping

Every movement names `referenceType` and `referenceId`, plus exactly one business-document line reference for its origin:

| `referenceType` | Required typed movement column | Referenced line model |
|---|---|---|
| `ORDER` | `orderLineId` | `OrderLine` |
| `PURCHASE` | `purchaseLineId` (and `receiptLineId` when the movement is receipt-specific) | `PurchaseLine`, optionally exact `PurchaseReceiptLine` |
| `ADJUSTMENT` | `adjustmentLineId` | `InventoryAdjustmentLine` |
| `TRANSFER` | `transferLineId` | `TransferLine` |

`InventoryMovement` stores positive quantity, source/destination buckets and stores, movement type, operation/idempotency identifiers, actor snapshot, reason, reversal pointer (`reversesMovementId`), and resulting source/destination quantities. The database baseline includes `InventoryMovement_exact_typed_line_ref`, a CHECK constraint enforcing the typed-reference shape. Typed line foreign keys use `ON DELETE NO ACTION` / `ON UPDATE NO ACTION`, preventing a line with movement history from being removed or detached by ordinary FK cascades.

**Policy decision:** inventory history is retained. Service-level hard deletion of a cancelled order is denied if any of its lines have movements (`HAS_INVENTORY_HISTORY`). It does not delete the movement or weaken the FK; it leaves the order cancelled. Reversals add a new movement that points to the original rather than rewriting it.

## Derived state and snapshots

- **Balances:** `InventoryBalance` rows are written with movement rows in a transaction through `src/features/inventory/service.ts`. `NULL` is a balancing side with no balance row; every real bucket is store-scoped.
- **Order status:** `Order.status` is usually derived from line quantities, with `PACKAGED` as an explicit Ready Parcel preparation state that is not yet courier-dispatched. `Order.courierStatus` and `Order.settlementStatus` are separate dimensions; settlement is re-derived from the order's collection records after every money mutation.
- **Order money:** `OrderCollectable.amount`, every `OrderCollection` and every `OrderCharge` are records; totals, product cost, refunds, profit/loss and outstanding amounts are computed by `src/features/financials/domain/order-financials.ts`. Payment-batch snapshots copy those computed figures plus their JSON evidence, and staleness is flagged rather than rewritten. Expenses and both batch families carry `accountingStatus`/`accountingBatchId` as their own state.
- **Purchase status:** Pending/Partially received follow ordered, received, and lost quantities; Complete and Cancelled are explicit manual/document outcomes.
- **Historical document values:** Order line title/SKU/variant/price/cost snapshots and purchase/receipt/transfer line snapshots preserve what the document referred to at creation time.
- **Racks:** `RackStock` and `RackPending` track physical arrangement/task flow separately from bucket balances. Ready Parcel freezes rack allocations against order snapshots and applies rack-out plus the inventory movement atomically at batch confirmation.
- **Redis cache:** order-detail aggregate cache is optional and non-authoritative. PostgreSQL plus `OrderCacheOutbox` generations remain the validity boundary.

## Migration and bootstrap warning

`prisma/migrations/20261213160000_postgresql_current_baseline/migration.sql` is the current complete-schema baseline for a **new empty** PostgreSQL database. It is not an in-place data migration from a prior MySQL/legacy schema and must not be applied over a populated application schema as an assumed upgrade. The later `20261213180000_order_detail_cache_outbox` migration adds durable cache invalidation state/triggers; `20261213190000_ready_parcel_batch` adds the Ready Parcel lifecycle and packaged-order handoff fields. Use the checked-in migration tooling; `prisma db push` was not a working test setup path in this environment.

`npm run db:migrate` deploys migrations and verifies the database-only inventory CHECK. `scripts/test-db.mjs` requires a named `test` database, refuses non-local targets unless explicitly allowed, and requires exact `TEST_DB_RESET_CONFIRM` to reset an existing test database's `public` schema. That exact-name guard is not a substitute for explicit user authorization. The historical integration run reset an existing schema without such authorization, contrary to the standing no-touch/no-reset instruction; it predates the final Packaged/cache/report assertions and no integration suite was rerun in final review. See [testing-report.md](testing-report.md). Its production refusal guard was inspected in this audit but not separately run.
