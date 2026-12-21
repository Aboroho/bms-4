# Payment batches

A payment batch is the bridge between order money and accounting. It groups a deliberate selection of orders from **one store**, freezes their financial evidence as an immutable snapshot, and hands a stable profit/loss figure to an accounting batch.

## Courier payment vs payment batch

Two different instruments, deliberately kept apart:

| | Courier payment (`/courier-payment`) | Payment batch (`/payment-batches`) |
|---|---|---|
| Question answered | What did the courier report and pay for these consignments? | What is each order's full money story at a point in time? |
| Scope | one provider payment, one consignment per row | explicitly selected orders of one store |
| Money | `cod_amount`, provider charges, derived COD charge and net received | every collection, charge, refund, product cost and P/L |
| Mutability | resync/upsert per consignment; manual delivery charge is provisional | immutable snapshot; evidence changes make it stale |
| Accounting | never a source | the source accounting batches close |

The courier payment route is `/courier-payment`; it lists and reconciles provider payments, and its detail page shows only: order, customer, payment status, order status, courier collected, courier delivery charge, courier COD charge, net received and Remove. It shows no order P/L and no pre-collected money. A payment batch is the place to see the order-level snapshot and profit/loss.

## Why the batch exists

Order money changes after delivery: a courier reports a slightly different collected amount, a refund is recorded, a missing cost snapshot is filled in. If accounting simply read live order figures, a figure could change after someone had reported it. A payment batch therefore stores what was true when it was closed, and requires an explicit re-sync to adopt a change.

## Lifecycle

```mermaid
stateDiagram-v2
    [*] --> Open: createPaymentBatch(store, orderIds)
    Open --> Stale: an order's money records change
    Stale --> Open: resyncPaymentBatch replaces every snapshot
    Open --> InAccounting: attached to an accounting batch
    InAccounting --> Open: accounting batch reopened (sources released)
    InAccounting --> Locked: accounting batch finalized
    Open --> [*]: deletePaymentBatch (releases orders)
```

- **Open** — snapshots are current, the batch can be re-synced, renamed, have orders added or removed, or be deleted.
- **Stale** — at least one member order's records changed. The header shows `staleOrderCount`; the batch cannot enter or close an accounting batch until it is re-synced.
- **Locked** — the parent accounting batch is `ACCOUNTED`. Every mutation is refused; the snapshot is historical evidence.

## Eligible orders

An order may join a batch when all of the following hold (`evaluatePaymentBatchEligibility`):

1. It belongs to the batch's store and is not already in another payment batch.
2. It has at least one line and every line's status is terminal or in return/exchange processing: `DELIVERED`, `EXCHANGED`, `EXCHANGE_PROCESSING`, `RETURN_PROCESSING`, `RETURNED`, `CANCELLED`.
3. Every cost-bearing line has a product cost snapshot.
4. Its profit/loss is resolved (all of the above plus live exchange links carrying their original cost).

Every rejection reason is returned verbatim to the UI, and the same function runs again inside the creating transaction — the browser's preselection is never trusted.

## Snapshot contents

Each `PaymentBatchOrder` records:

| Field | Source |
|---|---|
| `totalCollected`, `totalCharges`, `netReceived`, `totalRefunds`, `productCost`, `originalExchangedCost`, `profitLoss`, `resolved` | `computeOrderFinancials` at snapshot time |
| `breakdown` (JSON, version 1) | the collections, charges, refunds, line costs, exchange costs, courier metrics (COD due, collected, delivery, COD, other, return, received), totals and unresolved reasons that produced the figures |
| `snapshotAt` | the instant the evidence was captured |
| `isStale`, `staleReason` | set later by `markOrderSnapshotStale` |

The header stores the summed totals, `isResolved`, `staleOrderCount`, `lastSyncedAt`/actor, and optionally the accounting batch and a title.

Because the breakdown is sufficient to re-derive every figure, an auditor never needs the live order to explain an accounted number.

## Operations

| Action | Permission | Notes |
|---|---|---|
| View batches, candidates and orders | `payments.batches.view` | Store-scoped; foreign batches are not found. |
| Create from selected orders | `payments.batches.create` | Idempotency key required; locks order rows in sorted order to avoid deadlocks. |
| Re-sync | `payments.batches.manage` | Recalculates every member order, replaces the snapshot, clears staleness, records an activity entry with the optional reason. |
| Add orders | `payments.batches.manage` | Same-store eligible orders only; each addition gets a fresh snapshot, the totals/resolution/staleness are recalculated and an open parent accounting summary is refreshed. |
| Remove an order | `payments.batches.manage` | Reason required (≥ 5 characters); totals recalculated; the order becomes eligible again. |
| Rename | `payments.batches.manage` | Title only; the reference (`PBT-…`) is allocated through `DocumentSequence`. |
| Delete | `payments.batches.manage` | Detaches from an open accounting batch first; refused while the parent is accounted. |

Re-sync never adds or removes membership. Membership changes are separate, explicit actions: **Add orders** and **Remove order**. Both run inside a transaction that locks the batch row, re-checks the accounting relationship (`requireOpenBatch`), re-evaluates eligibility with the same `evaluatePaymentBatchEligibility` policy used at creation, and records an activity entry with actor and order references. The accounting relationship is the only editability authority: no accounting batch or a `NOT_ACCOUNTED` parent is editable; an `ACCOUNTED` parent locks every mutation.

A removed order can be added back later. Re-adding never restores the deleted snapshot — the snapshot is rebuilt from the order's current records, so nothing stale survives. The `PaymentBatchOrder.orderId` unique constraint still guarantees one batch membership per order, and a concurrent second addition fails with a clear conflict instead of double-counting.

## Accounting view

`getPaymentBatch` returns the batch plus `orderCount`, `locked`, `blockers` and per-order `breakdown`/`snapshotAt`/`isStale`/`staleReason`. `blockers` explains why the batch cannot close:

- "The payment batch has no orders."
- "One or more orders have an unresolved profit/loss."
- "N order snapshot(s) are stale; re-sync the payment batch first."

`listPaymentBatchCandidatesForAccounting` lists unattached batches for a store with the same blocker text, so the UI can grey a batch out with a reason instead of failing at submit time.

## Routes and screens

- `/payment-batches` — list with totals, staleness and accounting state; create workspace with the eligible/rejected order list.
- `/payment-batches/[id]` — snapshot table, courier metrics, per-order breakdown, add-orders picker, re-sync/remove/rename/delete, blockers, accounting link. The picker and the remove buttons disappear when the parent accounting batch is accounted, and the page explains the lock.
- `/accounting-batches` and `/accounting-batches/[id]` — pick unattached payment batches and unaccounted expenses for one store and one month, finalize, reopen with a reason, or delete an open batch.

See [accounting.md](accounting.md) for the accounting arithmetic and [architecture/money-and-batches.md](architecture/money-and-batches.md) for the data-flow diagrams.
