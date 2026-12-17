# Purchase workflow

## Document ownership and quantity identity

A purchase belongs to exactly one store. That store is selected at creation, is not changed later, and owns all `In air`/`Lost in air` quantities and receipts. A purchase line snapshots stock identity/title/SKU/variant and purchase-time unit cost.

For each ordered line:

```text
Pending = orderedQuantity − receivedQuantity − lostQuantity
orderedQuantity = receivedQuantity + Pending + lostQuantity
```

`extraReceivedQuantity` is deliberately outside this equation and has its own receipt action/record.

## Create and receive

1. A user with `purchases.create` selects an active accessible store, products, quantities, and vendor details.
2. Duplicate stock items in one request are rejected. The service reserves an idempotency key and creates a document/code and lines in a transaction.
3. Ordered quantities are posted from the balancing `NULL` side into `IN_AIR` for the purchase store.
4. A user with `purchases.receive` records a receipt. The service locks the purchase row, validates the current status/store/version-relevant quantities, and rejects duplicate lines or zero/negative/non-integer quantities.
5. Receipt amount cannot exceed current Pending. The exact receipt line and its corresponding ledger movement are linked. Stock moves `IN_AIR → AVAILABLE` at the purchase store.
6. Repeating a keyed request cannot create a second receipt movement. Receipt costs remain historical document facts.

Status `PENDING` / `PARTIALLY_RECEIVED` is derived from line progress. A fully accounted-for line set does not silently run the close action; the buyer explicitly completes the purchase.

## Extra received quantities

Goods received beyond the ordered Pending quantity are not accepted as an over-receipt in the ordinary receive endpoint. A distinct `purchases.extra_received` action records the extra quantity with a separate receipt line/flag, audit reason, and stock movement. Corrections are similarly auditable. Extra quantities do not inflate `orderedQuantity` or obscure the identity above.

## Costs

`PurchaseLine.unitCost` and `PurchaseReceiptLine.unitCost/lineTotal` are historical purchase values. A missing line cost can fall back to the variant's current cost at purchase creation. Receiving never rewrites the current variant cost. Editing current catalogue cost is a separate operation protected by `costs.view`/cost-related guards. Header `extraCharge` stays on the purchase and does not allocate into item unit cost or order profit under current business rules.

Users lacking `costs.view` cannot inspect protected purchase cost fields; the service also ignores unauthorized line cost overrides when receiving.

## Complete, cancel, and correction

- **Complete** requires `purchases.complete`, store access, and an open purchase. Each remaining Pending quantity moves `IN_AIR → LOST_IN_AIR` and increments `lostQuantity`; if no Pending remains, it closes without another stock movement. Repeating Complete is idempotent/no-op after completion.
- **Cancel** requires `purchases.cancel` and a reason. It reverses the purchase's recorded movements through compensating entries and marks the purchase cancelled; stock coverage and reversal history are checked transactionally.
- **Receipt edit/delete/correction** keeps original movement history. Active receipt lines may be adjusted or soft-deleted only while the purchase is open; deltas are new movements or compensating reversals, and actor/reason/receipt snapshots remain available. A receipt line with movements is not physically removed.
- Purchase-level and receipt-level versions/row locks serialize stock-changing operations. The service re-reads after lock; stale or invalid operations fail instead of silently overwriting newer quantities.

## Key permissions

`purchases.view`, `.create`, `.edit`, `.cancel`, `.receive`, `.complete`, and `.extra_received` are separate grants. Supplier directory access is separately controlled by `suppliers.view`/`suppliers.manage`; a purchase can retain vendor snapshots even if no supplier link exists. Cost visibility is separate from workflow permissions.

## Verification

`tests/integration/purchases.test.ts` exercises purchase creation/receipts/completion/cancel and costs; unit tests cover purchase cost rules. The historical full integration run passed 19 files / 351 tests before the final Packaged/cache/report changes. Its existing PostgreSQL test schema was reset without explicit user authorization, contrary to the standing no-touch/no-reset instruction; the database was retained and no `DROP DATABASE` ran. No integration suite was rerun in final review. See [testing-report.md](testing-report.md), and do not access port 55439 without explicit approval.
