# Inventory workflow

## Quantity model

Inventory is tracked by sellable `StockItem`, store, and bucket. `NULL` is a balancing side used when stock enters/leaves the modeled business; it has no balance row. All real counted buckets are store-scoped.

| Bucket | Meaning | Sellable? |
|---|---|---:|
| `NULL` | No balance / balancing side | No |
| `IN_AIR` | Ordered from supplier, not yet received | No |
| `LOST_IN_AIR` | Purchase remainder closed as not received/lost | No |
| `AVAILABLE` | Sellable units physically available at the store | **Yes** |
| `BOOKED` | Units reserved by Pending/Confirmed/Ready-to-dispatch orders that have not been racked out by Ready Parcel | No additional sale capacity |
| `INCOMING_TRANSIT` | Return/exchange units expected at a receiving store | No |
| `OUTGOING_TRANSIT` | Units that left store/rack custody for courier handoff or delivery | No |
| `DAMAGED` | Non-saleable damaged units | No |
| `COMPLETE` | Units that completed sale/handover | No |
| `LOST` | Units written off/lost after dispatch or adjustment | No |

The code defines `available` as the stored `AVAILABLE` quantity only. Derived `onHand = available + booked`. Incoming/outgoing, damaged, complete, lost, and in-air quantities do not contribute to order availability.

## Movement patterns

Movement direction is represented by source and destination bucket; quantity is always a positive integer.

| Business event | Movement |
|---|---|
| Purchase order placed | `NULL → IN_AIR` at the purchase's store |
| Purchase receipt | `IN_AIR → AVAILABLE` at the purchase's store |
| Purchase remainder closed | `IN_AIR → LOST_IN_AIR` |
| Order reservation | `AVAILABLE → BOOKED` |
| Cancel/hold/pre-order release | `BOOKED → AVAILABLE` |
| Order dispatch (ordinary handoff) | `BOOKED → OUTGOING_TRANSIT` |
| Ready Parcel batch confirmation | `BOOKED → OUTGOING_TRANSIT` plus atomic rack-out; courier handoff remains pending |
| Delivery | `OUTGOING_TRANSIT → COMPLETE` |
| Return/exchange processing | `COMPLETE → INCOMING_TRANSIT` (or `OUTGOING_TRANSIT → INCOMING_TRANSIT` for a courier return before delivery) |
| Accepted sellable return/exchange goods | `INCOMING_TRANSIT → AVAILABLE` |
| Damaged/lost return disposition | `INCOMING_TRANSIT → DAMAGED` or `INCOMING_TRANSIT → LOST` |
| Counter sale | `AVAILABLE → COMPLETE` immediately |
| Store transfer | One direct `AVAILABLE` source-store → `AVAILABLE` destination-store movement |
| Typical adjustment | `NULL ↔ AVAILABLE`, `AVAILABLE → DAMAGED`, `DAMAGED → AVAILABLE`; exceptional workflow corrections are separately gated |

A transfer is a single self-balancing movement with the same bucket on both ends but different stores. It does not route through `NULL` and has no in-transit state.

## Single write path and integrity

`src/features/inventory/service.ts` is the stock mutation boundary. It:

1. checks integer-positive quantities, reference/document type, typed line refs, store scope, valid bucket pair, and the special transfer shape;
2. normalizes bucket stores (`NULL` has none; every real bucket requires a store);
3. locks balance rows in a stable order and simulates every movement in the batch;
4. rejects drawing more from any real source bucket than it holds (`NULL` is the balancing exception);
5. updates balance projections and appends ledger movements in the surrounding transaction; and
6. updates rack pending placement deltas in that transaction without changing rack stock directly.

Movement rows retain the document line FK, operation ID, idempotency key where supplied, actor snapshot, reason, and reversal pointer. A correction uses a compensating movement, not an edit to the original. `InventoryMovement_exact_typed_line_ref` in the PostgreSQL baseline protects the document-reference shape, and the migration verifier checks it.

The application treats this table as append-only. The schema's typed foreign keys use restrictive delete/update behavior so referenced lines cannot be removed/detached by normal relational cascades. This is not a promise that a database owner cannot bypass application policy with privileged SQL; production database access must be restricted and audited.

## Adjustments

Adjustments are documents with a reason kind and one or more source/destination bucket lines. Drafts can be edited/deleted before posting. Posting moves all lines and sets the header to POSTED atomically; posted correction follows a reversal/replacement path.

For non-admins, the creator cannot post/approve their own draft. A workflow-owned bucket (`BOOKED`, `OUTGOING_TRANSIT`, `COMPLETE`, `IN_AIR`, `LOST_IN_AIR`) cannot be reached through an ordinary adjustment. It needs an explicit Other correction (`reasonKind=OTHER`) plus the administrator-only `inventory.override` grant. Stock validation is repeated at posting because a draft can outlive its creator's view of balances.

## Transfers and reconciliation

A transfer requires two active, distinct stores accessible to the operator, positive quantities, unique item lines, and enough Available stock at the sending location. Posting and movements are one transaction. Reversal moves destination Available back to source Available and is refused if destination stock is no longer present.

Reconciliation reconstructs bucket positions from ledger movements and compares them with stored `InventoryBalance` rows. Any discrepancy should be investigated as an integrity incident; do not patch balances directly to make totals appear correct.

## Racks

`InventoryRack` and `RackStock` describe physical locations for On hand stock (Available + Booked). `RackPending` records rack-in/rack-out work created by inventory movement deltas. These are separate from the bucket ledger: rack operations re-arrange physical location, they do not create a second stock quantity or movement. Rack numbers are unique per store; rack CRUD and moves use dedicated permissions and version checks.

**Ready Parcel** replaces the former read-only rack-suggestions page with one persistent batch per store. It fixes order membership and sequence, saves the order/rack snapshots, freezes an allocation when selected, and records actor events as decisions change or the operator pauses/resumes. Unchecking or skipping does not silently recalculate a frozen pick: reset is explicit, guarded, and audited. Batch confirmation locks and revalidates every packaged order, allocation, rack balance and pending task before atomically applying rack-out, the `BOOKED → OUTGOING_TRANSIT` movement, and the order-only `PACKAGED` status. Skipped entries make no movement. Packaged means stock already left the rack and entered outgoing transit; courier handoff is still pending, and dispatch records it without a second movement.

## Operational tests

Integration coverage includes stock reservation/release, simultaneous sales/locking, purchases, transfers/adjustments, rack workflows, Ready Parcel freeze/reset/confirmation and reset-cleanup FKs, order dispatch/outcomes, and ledger reconciliation. The historical complete integration run passed 19 files / 351 tests before final Packaged/cache/report changes; those later assertions were not rerun. It reset the existing `bms_repository_audit_test.public` schema without explicit user approval, contrary to the standing no-touch/no-reset instruction; the database was retained and no `DROP DATABASE` ran. See [testing-report.md](testing-report.md); do not access port 55439 without explicit approval.
