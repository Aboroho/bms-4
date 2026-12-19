# Accounting and financial semantics

## Scope and terminology

This repository provides operational financial summaries, courier payout reconciliation, stored order-profit snapshots, and report exports. It is **not** a double-entry accounting system: no chart of accounts, debit/credit journal, tax/VAT posting ledger, bank reconciliation, or universal accounts-payable/receivable subledger is implemented. Treat report values as application business metrics, not statutory financial statements.

Currency is BDT. Monetary fields are generally PostgreSQL `DECIMAL(14,2)` / Prisma Decimal. `src/lib/money.ts` keeps arithmetic in decimal form with half-up rounding; API clients should treat serialized monetary values as decimal strings and avoid binary floating point.

## Order pricing and collections

```text
Gross amount             = sum(unit price × quantity)
Line discount total      = sum(line discounts)
Order discount amount    = discount applied after line discounts
Customer collectable     = gross − line discounts − order discount + customer delivery charge
Payable after advance    = max(customer collectable − amount already paid, 0)
```

The line and order totals are recalculated from persisted quantities/prices. Order lines retain the unit price, discount and cost snapshot used at the time. The customer's delivery charge belongs to the customer quote; it is not the courier's fee.

In-store sales are paid at the counter on creation and do not incur courier/customer-delivery treatment. Online orders may store an advance (`amountPaid`) and later courier collected amount. Collection cannot exceed customer collectable through the standard action; refund records are separate and normally capped to money collected.

## Purchase and inventory cost

`ProductVariant.cost` is the current manually maintained unit cost. Purchase/receipt rows store historical purchase-time unit costs; receiving does not rewrite the current catalogue cost. Purchase header `extraCharge` is kept separate and is not allocated into product cost or order profit under the current policy. Each order line snapshots a per-unit product cost at sale time, which remains stable when the product cost changes later.

Inventory balances and the movement ledger answer stock quantity/history, not accounting value by themselves. Current stock valuation reports use the current variant cost and selected buckets, whereas profit by order uses its stored order-line cost snapshot. These are different questions and can differ after cost edits.

## Courier payment batches

A `CourierPayment` is a payout batch, potentially covering many consignments/orders. It stores provider/payment ID, status/method/dates, amounts reported by the provider, delivery/COD/other/return deductions, verification state, and unallocated amount. It also stores the latest unmatched consignment-detail snapshot, replaced on each complete provider sync. `OrderPaymentAssociation` stores the system-calculated per-order amount due to the courier, any explicitly reported collection, per-consignment courier charges, and match provenance. One active payment association per order is enforced by `activeOrderId` uniqueness.

Automatic matching is limited to exact provider-plus-consignment-ID matches; duplicate or ambiguous IDs are rejected before writes. Unmatched rows are saved for review but never become local orders or enter order financial totals. Resync replaces the saved snapshot. The backward-compatible unallocation action now changes inclusion in payment totals without deleting the association or changing order settlement; its reason and actor are audited. Verification (provider-confirmed) and matching (money associated with orders) are separate facts. Manual allocation of batch-level deductions to orders is no longer supported.

Courier deductions must not be confused with the customer's delivery charge. Per-consignment courier delivery/COD/other/return charges remain separate from customer charges; `received from courier` is derived only when collection, delivery charge, and COD charge are all reported (collection less delivery and COD charges). The payout batch may also contain aggregate totals that are not apportioned manually to orders.

## Profit and revenue rules

Realized sales reports count only lines marked Delivered or Exchanged; pending, dispatched, returned, damaged, lost, or otherwise not kept units are not realized sales revenue. Order status is not used as a substitute for line-level quantities.

The stored `Order` profit snapshot (`src/features/orders/profit.ts`) resolves when all line outcomes are terminal/classifiable: Delivered, Returned, Exchanged, Damaged, or Lost. Its formula is:

```text
courier collected + paid so far
− customer delivery charge (online only when any line was delivered/exchanged)
− courier delivery/COD/other/return deductions
− resolved line-item cost
− refunded amount
```

The stored snapshot currently subtracts cost for **all** resolved line statuses, including `RETURNED`. By contrast, a sellable/received `RETURNED` line has released its cost in both `src/features/reports/order-profit.ts` and the aggregate report's `carriedCost()` (`src/features/reports/engine.ts`). Thus a fully returned order can have a different stored profit snapshot from the report views. `LOST` was missing from the stored snapshot's resolved outcomes and was fixed during this audit so a terminal lost order resolves and keeps its cost as a loss. The fix does not align the separate returned-cost policy.

### Recognition caveats across projections

The same outcome can have different interim treatment across the stored snapshot and report projections:

- **Returned:** the stored snapshot currently subtracts its product cost; order-profit detail and aggregate P&L exclude a restocked `RETURNED` line's cost.
- **Dispatched or Packaged:** aggregate P&L carries cost for `DISPATCHED` lines and for `READY_TO_DISPATCH` lines whose order is `PACKAGED`. Ready Parcel has already moved those units from `BOOKED` to `OUTGOING_TRANSIT` before the courier handoff, so P&L treats them as in-transit cost exposure while revenue remains zero. The order-profit detail stays outcome-based and reports neither revenue nor cost for `DISPATCHED` or `PACKAGED` quantities until a courier outcome; the stored snapshot also remains unresolved until terminal line outcomes.

Consequently aggregate P&L can show provisional transit cost/loss while order-profit detail shows zero until an outcome, and a returned order's stored snapshot can retain cost that both report views release. The Packaged-to-transit treatment was added to aggregate P&L and covered by an integration regression, but that regression has not been rerun since the final changes. The distinction is documented as aggregate transit exposure versus outcome-based detail; this is a code-level description, not finance/business sign-off. Confirm the recognition policy before treating these operational projections as final financial statements.

## Refunds and financial access

Refund method/reason, amount, actor, and override reason are stored separately. A standard refund is permitted only on an eligible order and cumulative refunds cannot exceed collected money. Above-collected refunds require the administrator-only `refunds.override` plus an explanation. `reports.profit`, `costs.view`, `payments.view`, `refunds.*`, and `audit.accounting` are distinct access concerns; API read models redact costs and finance details where applicable.

## Reports

The report engine includes order book/totals, realized sales by date/channel/product, discounts, stock levels/movements, purchase/cost summaries, courier delivery/charges, payments/reconciliation, returns and profit/loss. Date ranges use Dhaka business-day helpers. Exports can be synchronous or queued; queued content is user-owned and short-lived. Reports are derived from existing operational documents, not a replacement for formal accounting software.
