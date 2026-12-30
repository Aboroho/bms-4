# Money records, batches, and derived figures

Diagrams for the record-based money model introduced with payment batches, order collections/charges, and store-scoped accounting. Narrative detail lives in [../accounting.md](../accounting.md) and [../payment-batches.md](../payment-batches.md).

## 1. Records are authoritative; figures are derived

```mermaid
flowchart LR
    subgraph Records[Persisted money records]
        C[OrderCollectable<br/>orderId unique]
        COL[OrderCollection<br/>source MANUAL/ONLINE/COURIER<br/>unique order+source+sourceKey]
        CH[OrderCharge<br/>COURIER_* / MANUAL / SYSTEM<br/>unique order+chargeType+sourceKey]
        R[Refund]
        L[OrderLine<br/>productCostSnapshot]
        X[ExchangeLink<br/>original cost snapshots]
    end
    F{{computeOrderFinancials<br/>single implementation}}
    subgraph Derived[Derived, never stored on Order]
        NR[Net received]
        PC[Product cost]
        PL[Profit / loss]
        OUT[Outstanding]
        SET[Settlement status]
    end
    C --> F
    COL --> F
    CH --> F
    R --> F
    L --> F
    X --> F
    F --> NR
    F --> PC
    F --> PL
    F --> OUT
    F --> SET
    F --> Q[Order detail, lists, customers,<br/>reports, payment reconciliation]
```

## 2. Courier sync writes evidenced records, keyed for idempotency

```mermaid
sequenceDiagram
    participant P as Courier provider
    participant S as syncCourierConsignmentFinancials
    participant DB as OrderCollection / OrderCharge
    participant B as PaymentBatchOrder
    P->>S: payment + consignment row (cod_amount, delivery fee, status, raw payload)
    alt status is cancelled
        S->>DB: upsert COURIER collection amount 0<br/>key = courierCollectionKey(provider, payment, consignment)
    else cod_amount reported
        S->>DB: upsert COURIER collection = cod_amount (never booking COD / collectable / advance)
    else cod_amount missing
        S->>DB: delete only that collection (no money is invented)
    end
    alt provider reports a positive delivery fee
        S->>DB: upsert COURIER_DELIVERY (source COURIER)<br/>overrides a provisional MANUAL row on the same key
    else provider omits the delivery fee
        S->>DB: keep an existing provisional MANUAL row untouched
    end
    S->>DB: upsert COURIER_OTHER / COURIER_RETURN when reported
    S->>DB: recompute and upsert COURIER_COD (source SYSTEM)<br/>ROUND_HALF_UP((collected − delivery) × 1%)<br/>deleted when either input is unknown
    S->>B: markOrderSnapshotStale if the order is in a batch
    Note over S,DB: deterministic keys make repeats and concurrent syncs converge<br/>manual delivery charge has no duplicate row when the courier overrides it
```

## 3. Payment batch snapshot lifecycle

```mermaid
flowchart TD
    A[Select orders of one store] --> B{evaluatePaymentBatchEligibility}
    B -- eligible --> C[buildPaymentBatchSnapshot]
    B -- rejected --> R[Return the reasons to the operator]
    C --> D[PaymentBatch + PaymentBatchOrder<br/>totals + JSON breakdown + snapshotAt]
    D --> E{Order money changes?}
    E -- no --> F[Batch stays current<br/>can join an accounting batch]
    E -- yes --> G[markOrderSnapshotStale<br/>isStale + staleOrderCount]
    G --> H[resyncPaymentBatch]
    H --> C
    F --> I[Accounting batch source]
```

## 4. Accounting batch assembly and close

```mermaid
flowchart LR
    subgraph Store[One store, one accounting period]
        PB1[Payment batch A<br/>resolved, not stale]
        PB2[Payment batch B<br/>resolved, not stale]
        EX1[Expense<br/>NOT_ACCOUNTED]
        EX2[Expense<br/>NOT_ACCOUNTED]
    end
    PB1 --> SUM
    PB2 --> SUM
    EX1 --> SUM
    EX2 --> SUM
    SUM{{AccountingBatch<br/>P/L = Σ batch P/L − Σ expenses}} --> FIN{finalize}
    FIN -->|all sources still valid| AC[ACCOUNTED<br/>expenses flip to ACCOUNTED<br/>payment batches locked]
    FIN -->|any source degraded| ERR[Conflict: nothing changed]
    AC --> REOPEN{reopen with reason}
    REOPEN --> REL[Sources released:<br/>paymentBatch.accountingBatchId = null<br/>expense back to NOT_ACCOUNTED]
    REL --> SHELL[Historical shell<br/>deletable only]
```

## 5. Locking order

```mermaid
flowchart LR
    A[AccountingBatch row] --> B[PaymentBatch rows<br/>sorted by id]
    B --> C[Expense rows<br/>sorted by id]
    C --> D[Order rows<br/>sorted by id, during snapshot work]
```

Batch creation locks order rows in sorted order; accounting finalize/reopen/delete lock the accounting batch, then its payment batches, then its expenses. Payment-batch mutations take the same order from the child side: `requireOpenBatch` reads the current parent, locks it first (when attached), then locks the payment batch and verifies the relationship did not change; expense edit/delete likewise lock the parent accounting batch before the expense row. Every condition is re-read after the locks, so a concurrent resync, finalize, or delete either wins completely or fails with a conflict — never half-applied. Batch commands run through the bounded deadlock-retry transaction helper (`withTransaction`) as a secondary safeguard; consistent lock ordering is the primary defence.

Order financial mutations follow the same order from the order side. `lockOrderFinancialContext` (in `features/financials`) reads the order's payment-batch association without locking, locks the accounting parent (when attached) and the payment batch, locks the order row last, then re-reads the association under those locks: membership or parent changes that raced the lock acquisition abort the transaction with a conflict for the caller to retry, and a newly discovered parent is never locked while the order lock is already held. `recalculateOrderFinancials` takes this context before refreshing settlement and flagging snapshots stale, and the pure financial entry points (refund recording, collected-amount updates, manual courier charges, courier payment sync, courier webhooks with a delivery charge, and the order status/line/edit/dispatch workflows that refresh settlement) take it before their first order-row lock. Two paths deliberately keep a different sequence because they never touch batch rows: courier-payment inclusion toggling locks Order → CourierPayment only (courier payments are reconciliation records, not accounting sources), and the movement service locks stock balances in its own deterministic order without ever taking batch locks. When retries are exhausted, `withTransaction` surfaces a clear conflict error instead of a raw deadlock.
