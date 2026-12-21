# Courier Payment & Payment Batch — completion report

Branch `arena/fd86352e-bms-4`, commit `d90fd69`. No schema change, no migration, no data reset.

## 1. Bulk payment sync removed

The payment list no longer asks a courier for its whole payment list.

| Removed | What it was |
|---|---|
| `SyncPaymentsDialog` (`payment-sync-dialogs.tsx`) | list-level “Sync Payments” button, provider picker, progress/result dialog |
| `syncCourierPaymentsAction` + `syncPaymentsSchema` | the list-level server action and its input schema |
| `syncCourierPayments()` (`payment-sync.ts`) | the provider-wide fetch → validate → single-transaction apply loop |
| `'payments/sync-provider'` (`src/lib/api/v1/actions.ts`) | internal API alias for that action |
| `fetchCourierPaymentReport()` (`courier-provider-queries.ts`) | dead app-level query that read the provider statement list |
| `canSync` gating on `/courier-payment` | the permission check that only existed for that button |

Kept on purpose: `listCourierPaymentSummaries()` in `src/integrations/courier/service.ts` and the adapter capability `payments: ['listPayments', 'fetchPayment']`. That is a provider-client endpoint with its own adapter tests (`tests/unit/courier-adapter.test.ts`, `courier-registry.test.ts`); it is no longer reachable from the payments feature. The detail lookup `payments: ['fetchPayment']` path is untouched.

## 2. Retained payment-ID import workflow

`Add Payment` is the primary (and only) way to bring a payment in:

- `importCourierPayment(user, { provider, paymentId })` → `fetchCourierPayment(provider, credentials, paymentId)` for **that one ID**, then `validatePaymentSnapshot` → `upsertPaymentFromProvider` in one transaction.
- Unverified behaviour preserved: a lookup that fails or returns an incomplete detail stores an `UNVERIFIED` shell (`isVerified: false`, null API totals, `unmatchedRows: null`) and `Verify` retries later.
- Duplicate detection preserved: re-adding an existing ID updates that row instead of creating a second one.
- Permissions unchanged (`payments.create` to import/verify, `payments.sync` to resync — its label is now “Resync courier payments”), activity entries unchanged, provider-wide atomicity is now per payment (import/resync reject `PAYMENT_SNAPSHOT_INCOMPLETE` and leave the stored snapshot untouched).

## 3. Payment-level figures from the courier API

`PaymentLevelFigure = { amount, source }`, written by `payment-sync-snapshot.ts` and persisted by `payment-sync-settlement.ts` on the existing `CourierPayment` columns (`apiTotalCollected`, `apiTotalReceived`, `deliveryCharge`, `codCharge`, `otherCharge`, `returnCharge`).

| Source | Meaning |
|---|---|
| `PAYMENT_API` | the courier reported this field for the payment |
| `CONSIGNMENT_ROWS` | documented fallback: the payment field is absent and **every** consignment row in the same response carries the value |
| `CARRIED_FORWARD` | this response omitted the figure, so the last reported value is kept |
| `NOT_REPORTED` | nothing to show — rendered as “Not reported”, never `0.00` |

Markers live in `CourierPayment.metadata.paymentLevelSources` (merged into existing metadata, not overwritten). Legacy rows with no marker infer `PAYMENT_API` when `apiStatus` is set, else `MANUAL`.

No order data is ever used to produce these numbers, and unmatched or removed consignments do not reduce them.

## 4. Detail page: Figure → Source

New “Where each figure comes from” table:

| Figure | Source |
|---|---|
| Courier collected | payment-level courier API response |
| Orders collected | matching orders’ financial records (Σ `totalCollected`) |
| Courier received | payment-level courier API response |
| Orders received | matching orders’ receivable (Σ association amount) |
| Courier delivery charge | payment-level courier API response |
| Courier COD charge | payment-level courier API response |

The reconciliation cards show both sides with their own source line and keep the difference (`courier − orders`). Charges now come from the payment snapshot only; a partially reported set is shown as `≥ total` and a provisional per-consignment manual delivery charge is called out as *not* changing the payment-level figure. Per-consignment matching, unmatched rows, removed orders, warnings and manual corrections are unchanged.

The list page reads the saved snapshot (`apiTotalCollected`, `apiTotalReceived ?? amount`) with a source label per column and a lower-bound marker when only some charges were reported.

## 5. Order-level figures

`financialSummary.ordersCollected` = Σ included matched orders’ `totalCollected`; `ordersReceived` = Σ active `OrderPaymentAssociation.amount`. Nothing else was added to the calculation — the existing financials and reconciliation services are reused.

## 6. Add / remove / re-add orders

`addOrdersToPaymentBatch(user, { paymentBatchId, orderIds })` — action `addPaymentBatchOrdersAction`, API-free, permission `payments.batches.manage`:

1. `requireOpenBatch(tx, paymentBatchId)` (locks the batch row and rejects an `ACCOUNTED` parent) → `canAccessStore`.
2. `lockOrderRow` for every selected order in sorted id order (same lock order as create/remove).
3. `snapshotOrder` + the shared `evaluatePaymentBatchEligibility` (same store, terminal line outcomes, cost snapshots, resolved P/L) plus an explicit already-batched check with distinct messages for “this batch” and “another payment batch”.
4. `PaymentBatchOrder.create` with a **fresh** snapshot (`snapshotAt` = now, `isStale` false).
5. `refreshPaymentBatchTotals` (totals, resolution, staleness) → `refreshAccountingBatchSummary` when the parent is still open → `lastSynced*` update → activity `PAYMENT_BATCH_ORDERS_ADDED` with actor, batch ref and order ids/codes.
6. Unique violation on `PaymentBatchOrder.orderId` → `ConflictError` (“…added to another payment batch at the same time. Nothing was changed.”); the whole transaction rolls back.

Removal keeps its existing implementation (permission, `requireOpenBatch`, order lock, membership+snapshot only, totals recalculation, open-parent summary refresh, reason-bearing activity) — verified, not rewritten. No order collection, charge, refund, cost or payment-batch membership is touched.

Re-adding a removed order works: a new `PaymentBatchOrder` row is created from current records (verified: collection changed while outside the batch → the re-added snapshot carries the new amount, no stale flag).

## 7. Accounting lock

Editability has exactly one authority: the accounting relationship. No accounting batch → editable; attached with `NOT_ACCOUNTED` → editable; attached with `ACCOUNTED` → locked. No new flag was introduced. The server re-checks this inside the transaction (`requireOpenBatch`), the detail UI hides Add/Re-sync/Remove/Rename/Delete and explains the closed accounting batch with a link to it.

## 8. UI

`/payment-batches/[id]` now has an **Add orders** header action (and an empty-state prompt):

- `ResponsiveDialog` with a search box, `Select all` / `Clear`, eligible-vs-not-eligible counts, per-row net / collected / P&L, mobile-scrollable checkbox list, and a footer count.
- Loads candidates through `listPaymentBatchCandidatesAction({ storeId })` — only same-store, not-already-batched, eligible rows are selectable.
- On failure it shows the server message and reloads candidates (the batch may have moved underneath the dialog); on success it toasts, closes and refreshes the page.
- Existing per-order Remove (reason required), snapshot table and mobile cards are unchanged; desktop table, mobile list and the totals note now share one wrapper so the empty state can replace both.
- `/courier-payment` has a single primary action, **Add Payment**.

## 9. Files changed

Source: `payment-sync.ts`, `payment-sync-snapshot.ts`, `payment-sync-settlement.ts`, `payment-list.ts`, `payments/schemas/payments.schema.ts`, `payments/server/actions.ts`, `payments/ui/components/payment-sync-dialogs.tsx`, `courier-provider-queries.ts`, `src/app/(dashboard)/courier-payment/page.tsx`, `src/app/(dashboard)/courier-payment/[id]/page.tsx`, `src/lib/api/v1/actions.ts`, `src/lib/permissions/index.ts`, `payment-batches/application/commands.ts`, `payment-batches/schemas/payment-batches.schema.ts`, `payment-batches/server/actions.ts`, `payment-batch-detail-workspace.tsx`, `src/app/(dashboard)/payment-batches/[id]/page.tsx`.

Docs: `courier-integration.md` (import-by-ID + payment-level table), `payment-batches.md` (add orders, re-add, lock), `api/internal-api.md` (import + resync rows, `payments/sync-provider` gone), `permission-matrix.md`, `order-workflow.md`, `backend-architecture.md`, `user-journeys.md`.

Tests: `tests/integration/payments.test.ts` (+5 payment-level cases, import-by-ID only), `tests/integration/payment-batches.test.ts` (+6 membership cases), `tests/integration/courier-payment-reconciliation.test.ts` (import helper), `tests/unit/payment-reconciliation-math.test.ts` (figure/source), `tests/unit/courier-payment-import-only.test.ts` (new), `tests/ui/payment-batch-detail.test.tsx` (new).

## 10. Migrations

None. The work uses the existing `CourierPayment`, `OrderPaymentAssociation`, `PaymentBatch`, `PaymentBatchOrder` and `AccountingBatch` models and columns; the only new persisted data is JSON metadata on `CourierPayment.metadata`, which already exists.

## 11. Verification actually run

| Command | Result |
|---|---|
| `npx tsc --noEmit` | clean |
| `npx eslint . --ext .ts,.tsx` | 0 errors, 9 pre-existing warnings (unrelated files) |
| `npx vitest run` (unit) | 64 files passed, 1 skipped; **445 passed**, 1 skipped |
| `npx vitest run --config vitest.ui.config.mts` | 27 files; **120 passed** |
| `npx vitest run --config vitest.integration.config.ts` | 24 files; **459 passed** |
| `npx next build` | exit 0 |

Suites covering this work: payments 29, payment batches 23, courier payment reconciliation 8, courier adapter/registry 35, batch detail UI 7.
