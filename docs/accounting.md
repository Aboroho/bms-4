# Accounting and financial semantics

## Scope and terminology

This repository provides operational profit summaries, courier payout reconciliation, order collection records, payment batches, expenses, and accounting batches. It is **not** a double-entry accounting system: there is no chart of accounts, debit/credit journal, tax/VAT posting ledger, bank reconciliation, or general receivables/payables subledger. Treat report and batch values as application business metrics, not statutory financial statements.

Currency is BDT. Monetary fields are PostgreSQL `DECIMAL(14,2)` / Prisma Decimal; `src/lib/money.ts` keeps arithmetic in decimal form with half-up rounding. API clients receive decimal strings and must not use binary floating point.

## The money model: records, not cached columns

`Order` no longer stores a collected total, a profit snapshot, or a payment-association amount. Customer money is kept as explicit records:

| Record | Meaning | Key invariants |
|---|---|---|
| `OrderCollectable` | The authoritative amount the customer owes: gross − line discounts − order discount + customer delivery charge. | One row per order (`orderId @unique`). Recomputed whenever pricing changes. |
| `OrderCollection` | Money actually received, from any source. | `source` is `MANUAL`, `ONLINE` or `COURIER`; `paymentMethod` is `CASH`, `BKASH`, `NAGAD`, `BANK_TRANSFER` or `OTHER`; `@@unique([orderId, source, sourceKey])` makes provider repeats idempotent. |
| `OrderCharge` | Money retained by a courier or applied by the business. | `chargeType` is `COURIER_DELIVERY`, `COURIER_COD`, `COURIER_OTHER`, `COURIER_RETURN`, `MANUAL` or `SYSTEM`; `@@unique([orderId, chargeType, sourceKey])`. |
| `Refund` | Money handed back to the customer. | Separate record; it never edits a collection or a charge. |

Every financial figure is derived from these rows by `src/features/financials/domain/order-financials.ts`:

```text
Total collected   = Σ OrderCollection.amount
Total charges     = Σ OrderCharge.amount
Net received      = Total collected − Total charges
Product cost      = Σ (OrderLine.productCostSnapshot × quantity) for
                    lines in { DELIVERED, EXCHANGED, EXCHANGE_PROCESSING }
Original exchange cost = Σ exchange-link original cost snapshots (not CANCELLED)
Profit/Loss       = Net received − Σ Refund − Product cost + Original exchange cost
Outstanding       = max(collectable − Total collected, 0)
```

An order is **resolved** only when every line has a final outcome (Delivered, Exchanged, Exchange processing, Return processing, Returned, Cancelled, Damaged, Lost) and every cost-bearing line — and every live exchange link — has its cost snapshot. A missing snapshot makes the order unresolved; it is never costed at zero. Over-collection is not a negative outstanding amount: it is corrected with a refund record.

Order detail, order lists, customer profiles, reports, payment reconciliation, payment batches and accounting batches all call this single module, so a figure cannot disagree with another screen.

## Settlement status is derived

`Order.settlementStatus` answers "has the customer's money arrived?" and is recomputed after every money mutation from the collection records, never from a caller's guess:

```text
SETTLED   = collected ≥ collectable, or an active courier payment association exists
IN_PAYMENT = some money collected, but not enough
UNSETTLED = nothing collected yet
NOT_APPLICABLE = no collectable amount (for example an exchange shell)
```

`IN_STORE` orders are created settled at the counter and may not carry a delivery charge.

## Courier money is evidenced, never guessed

`syncCourierConsignmentFinancials` records what the provider actually reported for one consignment:

- one `COURIER` collection keyed by `courierCollectionKey(providerId, paymentId, consignmentId)`;
- one charge per reported `COURIER_DELIVERY`, `COURIER_COD`, `COURIER_OTHER` or `COURIER_RETURN` amount, each with its own key.

A resync replaces those rows: a zero or omitted provider amount deletes the corresponding record instead of storing a zero. Because the keys are deterministic, repeated syncs never double-count and concurrent syncs converge on the same rows.

Excluding an order from a courier payment (`setPaymentOrderIncluded(false)`) changes only `OrderPaymentAssociation.isIncluded`; it does not delete the order's collection or charge records. The payout's unallocated amount is therefore a reconciliation figure, not a change to order revenue.

## Product cost and purchase cost

`StockItem.currentCost` is the current manually maintained unit cost — the stock item is the sellable unit, so a regular product's single item and each of a variant product's items carry their own. Only `set-stock-item-cost.ts` writes it, and it needs `costs.edit`; reading it needs `costs.view`. Purchase/receipt rows keep their historical purchase-time unit cost and never rewrite the catalogue cost. Each order line snapshots a per-unit cost at sale time, which stays stable when the product cost changes later. Reports use that snapshot; inventory valuation reports use the item's current cost — these are different questions and can legitimately differ after a cost edit.

## Payment batches

A **payment batch** (`PaymentBatch`) is a store-scoped, deliberately selected group of orders submitted for accounting. See [payment-batches.md](payment-batches.md) for the full workflow. The essentials:

- Membership is explicit; there is no "add everything" action.
- Each member order gets one `PaymentBatchOrder` row with the financial totals and an immutable JSON `breakdown` (collections, charges, refunds, line costs, exchange costs, courier metrics, totals) plus `snapshotAt`.
- Snapshot totals are copied from `computeOrderFinancials` at snapshot time; the batch header sums them.
- A later money change to any member order calls `markOrderSnapshotStale`, which sets `isStale`/`staleReason` and the batch's `staleOrderCount`. The snapshot is never silently rewritten; someone must re-sync the batch, which replaces every snapshot atomically and clears the flags.
- Eligibility, snapshot construction, courier metrics and blocker messages live in the pure module `src/features/payment-batches/domain/payment-batch.ts`.

Courier payments and the old in-store payment records are **not** accounting sources. They remain reconciliation instruments; the order collection records are what the accounting numbers are built from. A courier payment shows the provider's own view per consignment (collected COD amount, delivery charge, derived COD charge and net received). That net received is **not** order profit/loss and never enters a payment batch or accounting batch directly; the order-level collections and charges do.

## Expenses

`Expense` is a store-scoped outgoing record (`ADVERTISEMENT`, `SALARY`, `PACKAGING_MATERIALS`, `RENT`, `OTHER`) with an amount, notes, optional salary user, and `accountingStatus` (`NOT_ACCOUNTED` / `ACCOUNTED`). A salary expense requires a salary user; any other type forbids one. Once an expense is accounted, editing and deleting it is refused.

## Accounting batches

An **accounting batch** (`AccountingBatch`) closes one accounting period for one store:

```text
sources        = payment batches (resolved, no stale snapshots, non-empty,
                 not already in another accounting batch)
               + expenses (NOT_ACCOUNTED, not already in another accounting batch)
                 of the same store
Accounting P/L = Σ payment batch profit/loss − Σ expense amounts
```

Rules enforced in the service and repeated inside the finalizing transaction:

- Every source must belong to the batch's store; a cross-store association is refused before anything is written.
- A payment batch with no orders, an unresolved order, or a stale snapshot cannot enter a batch, and cannot be finalized if it degrades after being added.
- Finalizing marks the accounting batch `ACCOUNTED`, stamps `finalizedAt`/actor, flips its expenses to `ACCOUNTED`, and stores `totalPaymentBatchProfitLoss`, `totalExpenses` and `profitLossAmount`.
- A closed parent **locks** its payment batches: re-sync, order removal, rename, delete and expense edit/delete are refused while it is accounted.
- Reopening requires a reason and `confirmed: true`. It records `lastRevertedAt`, `lastRevertedBy`, `lastRevertedByName` and `lastReversalReason`, releases every source (`accountingBatchId = null`; expenses back to `NOT_ACCOUNTED`) and leaves a historical shell that can only be deleted. The released sources are re-batched if they are to be closed again.
- Deleting an open batch releases its sources and removes the header. An accounted batch can never be deleted.

Both batch families take row locks in a stable order (`AccountingBatch`, then its `PaymentBatch` rows, then its `Expense` rows) and re-verify every condition inside the transaction, so concurrent resync/finalize/delete attempts fail with a conflict instead of leaving partial state.

## Store-scoped access

Every payment batch, expense and accounting batch has a required `storeId`. Reads filter by the user's accessible stores; mutations re-check `canAccessStore`. An order whose store differs from the batch's store is rejected with the reason it was rejected. A batch outside a user's stores is reported as not found rather than revealing its existence.

## Historical inconsistency removed by this design

Earlier releases cached a profit snapshot on the order and a per-association amount, and a fully returned order could resolve differently in the stored snapshot and in report projections. The record-based model removes the divergence by construction: there is one cost policy (`DELIVERED`, `EXCHANGED`, `EXCHANGE_PROCESSING` carry cost; `RETURNED`, `DAMAGED`, `LOST` and `CANCELLED` do not), and every consumer reads the same module. Payment-batch snapshots preserve the historical figures they were built from, so a later policy or record change never rewrites accounted numbers.

## Migration and release notes

`prisma/migrations/20261219090000_payment_batches_collections_store_scope/migration.sql` creates the collection/charge/collectable tables, the batch tables and store columns, and backfills existing data:

- an order's historical paid amount becomes a `MANUAL` collection (`{legacy:true}` metadata), and its old courier-collected association value becomes a `COURIER` collection;
- association delivery/COD/other/return values become courier charges;
- accounting batches and expenses receive a store derived from their own expense or matched order, then the user's store, then the oldest store;
- exchanges created before this release have no cost backfill and stay unresolved (reported as such) rather than being costed at zero.

The migration is written for a fresh database baseline plus populated deployments; back up a live database before applying it, as with every migration in this repository.
