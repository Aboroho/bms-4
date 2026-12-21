# Business model

## Purpose

The product is an internal business-management system for a shoes and bags retailer or distributor operating one or more stores and warehouses. It coordinates stock, purchases, counter and online orders, courier delivery, returns/exchanges, courier payout matching, operational reports, staff permissions, and optional Ecommerce storefronts.

It is not a general-purpose accounting package, marketplace, warehouse-management suite, or courier aggregation service. In particular, the repository has operational profit and settlement reports, but no independent chart-of-accounts, double-entry journal, tax/VAT ledger, bank reconciliation, or payment-gateway capture/refund subsystem.

## Participants and locations

- **Administrators** configure the business, roles, staff, stores, and integrations. Administrator roles bypass application permission checks; store access remains an explicit concept for other users.
- **Staff users** receive a role with granular permissions and access to one or more stores. Their primary store is a default, not an expansion of their assigned scope.
- **Stores / warehouses** hold separately scoped inventory. Each purchase has one owning store, transfers move stock directly between two stores, and orders sell/reserve from their selected store.
- **Suppliers** are business-wide directory records. Purchase documents retain vendor-name/contact snapshots so later directory edits do not rewrite the document.
- **Customers** are business-wide profiles associated optionally with orders. Order delivery/customer details are also copied onto the order as a snapshot. Phone numbers normalize to Bangladesh national form but are deliberately not unique: shared family numbers are allowed and profiles are not auto-merged.
- **Courier providers** are external delivery networks. The app records a booking/consignment, tracks provider status, and reconciles batch remittances; the courier's status does not itself declare which order quantities the customer kept.

## Products and inventory identity

A product can be a regular, single-SKU item or a variant product (for example size/color combinations). Every sellable SKU has one `StockItem`, the common identity used in inventory balances, purchases, order lines, transfers, and movement rows. Variant labels, current product data, and prices can change, so commercial documents store snapshots of the identifying and price/cost information needed to explain the original transaction.

The system distinguishes **sellable Available stock** from **Booked**, **in-transit**, **damaged**, **complete/sold**, **lost**, and purchase in-air quantities. “On hand” is derived as `Available + Booked`. Rack locations are an additional physical-location projection for on-hand units, not a new accounting bucket.

## Commercial cycle

1. Catalogue staff maintain product/variant details, selling price, and a manually maintained current unit cost.
2. Purchasing staff create a purchase in a selected store. Ordered quantity enters that store's `In air` bucket. Receipts move received quantities to `Available`; incomplete orders can be completed by recording the remainder as `Lost in air`.
3. Sales staff create an order for a store and channel. If a non-counter order cannot be fully covered by Available stock, the whole order becomes a pre-order (unless intentionally parked On hold); normal orders reserve stock immediately. In-store sales hand the product to the customer and settle at the counter.
4. The store books the parcel with a courier. Booking and physical dispatch are separate actions. A store may use the persistent Ready Parcel workflow to prepare and rack out a batch of booked orders before handoff; Packaged records that inventory movement, while later dispatch records only the courier handoff. Courier updates are tracked independently from internal order outcomes and settlement.
5. Staff record delivered/returned/exchanged/damaged/lost quantity outcomes. Received sellable returns may return to Available; damaged/lost dispositions remain visible in the ledger.
6. Courier payment batches are recorded/synced and matched against orders; provider-reported collections and charges are written as explicit order money records, and unmatched references stay review-only. Refunds are separate records ordinarily limited to money collected.
7. Finished orders are grouped into a store-scoped **payment batch** whose snapshots freeze their profit/loss evidence. Payment batches and **expenses** are then closed into a monthly **accounting batch** for one store, producing the period's accounting profit/loss.
8. Reports summarize order-book value, realized sales, stock, courier performance/charges, and operational profit/loss using the same money records and cost snapshots.

## Sales channels and money

Supported order channels are Facebook, in-store, other, and website. Amounts use BDT and PostgreSQL `DECIMAL(14,2)` values with decimal arithmetic and half-up money rounding. The customer-facing collectable is based on item prices, line discounts, order discount, and customer delivery charge. That delivery charge is distinct from the delivery/COD/return deductions a courier later retains from a payout.

An order line snapshots its product-cost input at sale time, so a later change to the sellable item's current cost (`StockItem.currentCost`) does not retroactively rewrite historic order cost. Purchase receipt cost is also historical and does not update catalogue cost automatically. Collected money, courier charges and refunds are separate records with their own audit trails; outstanding amount and settlement status are derived from them, and payment/accounting batches snapshot the derived figures rather than the live ones.

## Optional storefronts

The Ecommerce feature supports multiple site-bound storefront configurations on a shared catalogue. A site's public stock is the sum of Available stock in its associated active stores; a single configured order-creation store controls where checkout orders are created. Ecommerce requests cannot choose an arbitrary store in the order body. The site credential defines the site; checkout recalculates prices and shipping on the server and calls the existing BMS order transaction.

## Business constraints that matter

- Inventory is auditable, not a free-form quantity field: every business stock change goes through a movement with source, destination, quantity, actor/reason, operation, and typed document-line reference.
- Corrections are compensating movements where the workflow requires reversal; the history is not silently rewritten.
- Order header status is derived from quantity-level line statuses, except for the explicit Ready Parcel `PACKAGED` preparation state before courier handoff. Courier and settlement statuses remain independent.
- The status “Complete” on purchases is an explicit close action; “Pending” and “Partially received” are derived from line quantities.
- A cancelled order that has posted inventory movements cannot be permanently deleted. Keep it cancelled, preserving its ledger reference and audit evidence.
- Deactivation/archive is preferred to deleting business vocabulary or staff records with history.

See [domain-database-mapping.md](domain-database-mapping.md), [inventory-workflow.md](inventory-workflow.md), [order-workflow.md](order-workflow.md), and [accounting.md](accounting.md) for implementation-level detail.
