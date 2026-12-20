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
    P->>S: payment + consignment amounts
    S->>DB: upsert COURIER collection<br/>key = courierCollectionKey(provider, payment, consignment)
    S->>DB: upsert one charge per reported type<br/>COURIER_DELIVERY / COD / OTHER / RETURN
    alt amount reported as zero or omitted
        S->>DB: delete that record (never store a zero)
    end
    S->>DB: mark PaymentBatchOrder stale if the order is in a batch
    Note over S,DB: deterministic keys make repeats and concurrent syncs converge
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

Batch creation locks order rows in sorted order; accounting finalize/reopen/delete lock the accounting batch, then its payment batches, then its expenses. Every condition is re-read after the locks, so a concurrent resync, finalize, or delete either wins completely or fails with a conflict — never half-applied.
