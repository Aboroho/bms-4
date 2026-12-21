# User journeys

This guide describes the operational paths implemented in the App Router and feature services. Exact role grants should be assigned from [permission-matrix.md](permission-matrix.md); a visible screen or button is not proof that the service will authorize the operation.

## 1. Sign in and reach the right store

1. An administrator creates or activates a staff user, assigns a role, selects allowed stores, and optionally sets a primary store.
2. The user signs in through the Better Auth login page. Password-change policy and session checks are handled by the auth layer.
3. The dashboard resolves the active store from the `bms_store` cookie, validates it against active assigned stores, then falls back to the user's primary/first allowed store.
4. Administrators can select all active stores. Non-administrators are limited to assigned active stores even if they tamper with a URL or request payload.
5. Navigation is filtered by role permission. Pages and mutations enforce their own checks server-side.

## 2. Prepare a product and buy stock

1. Catalogue staff create a product as Regular or Variant, attach category/brand/attributes, images, selling prices, and variant rows as appropriate.
2. The system creates the sellable `StockItem` identity used by orders and inventory. A variant may have its own current cost.
3. A buyer creates a purchase in one active accessible store, selecting items and ordered quantities and optionally linking/snapshotting supplier details.
4. The purchase posts ordered quantity into that store's `In air` bucket. It does not immediately become sellable.
5. When goods physically arrive, staff record a receipt against purchase lines. The quantity cannot exceed remaining Pending; receipt items preserve unit cost and move `In air → Available` at the purchase's store.
6. If the vendor sends extras, staff record the extra quantity through the separate audited extra-receipt action. It is not silently folded into ordered quantity.
7. When the buyer closes the remaining obligation, Complete moves any unreceived remainder `In air → Lost in air`; alternatively, cancellation reverses the movement history subject to available stock and service rules.
8. Staff can place on-hand quantities into racks. Rack placement is separate from the bucket ledger.

## 3. Create and process a standard online order

1. Staff start an order, choose an accessible store and channel, fill customer/delivery details, and add one or more distinct stock items.
2. Prices/discounts are previewed in the form, but the server recalculates and snapshots the saved order. The selected customer and address are linked/saved only according to the submitted form choices.
3. If each line can be covered by that store's `Available` stock, the order starts Pending and reserves every line (`Available → Booked`). It does not reserve only the in-stock subset.
4. If any requested line is short, the whole order is normally a Pre-order and nothing is reserved. A deliberately On hold/Pre-order order also holds no stock. A fresh availability check occurs at save/confirm, not only when the picker rendered.
5. Staff confirm the order (subject to stock and permission). A successful courier booking moves it to Ready to dispatch; booking itself does not mean that the parcel has left the store.
6. For the ordinary path, an authorized staff member marks the order Dispatched at physical handover; all eligible lines become Dispatched and stock moves `Booked → Outgoing transit`. A store may instead use Ready Parcel to rack picks and package a batch before the courier handoff.
7. The provider webhook or tracking refresh updates only the courier dimension. Staff record the actual delivered/return outcomes in Return & Delivery, quantity by quantity, only after a courier handoff has been recorded.
8. Courier payments are imported or entered on **Courier Payments** (`/courier-payment`); the system links an order only on an exact provider-plus-consignment-ID match. The latest unmatched courier details are saved with the payment for review, but unmatched rows never create local orders or enter order financial totals. For each matched consignment the page shows the courier's own collected COD amount, delivery charge, derived COD charge and net received — never order P/L or pre-collected money. If the courier omitted a delivery charge, staff can add a provisional one; the next authoritative courier value replaces it. Settlement is updated separately from order and courier status, and the full order-level snapshot/P&L stays on **Payment Batches** (`/payment-batches`).

## 4. Prepare and hand off a Ready Parcel batch

1. A store-scoped operator with Ready Parcel permissions starts a batch from eligible courier-booked **Ready to dispatch** orders. The store is fixed for the batch; order membership, order snapshots, sequence, and audit events persist server-side.
2. Review the suggested rack allocations and mark each entry Packaged or Skipped. Selecting Packaged freezes its rack picks. Unchecking or skipping does not silently recalculate the pick; a permitted reset is an explicit, version-checked action recorded in the batch event history.
3. Progress and current position are durable. The operator can pause and resume later without rebuilding the member list or losing decisions. Skipping an order makes no stock or rack movement.
4. Confirmation locks and revalidates the active batch, orders, frozen allocations, rack quantities, and pending rack work. In one transaction it racks out each Packaged allocation, moves its reserved units `Booked → Outgoing transit`, records the order as **Packaged**, and saves the completion snapshot and audit events. A conflict leaves the confirmation unapplied.
5. Packaged means the parcel is prepared and inventory already moved; the courier handoff is still pending. Delivery outcomes, order cancellation, and app-side cancellation of its courier booking remain unavailable. At handoff, dispatch transitions every line to Dispatched and records the order history without posting a second inventory movement.

## 5. Complete an in-store sale

1. Select channel In store and the selling store; add the customer/product/price details required by the form.
2. In-store orders cannot be created as Pre-order or On hold. At creation the order is immediately delivered/settled and the goods leave the counter.
3. The line's stock movement is `Available → Complete`; the counter collection is recorded at sale time. No courier booking or customer delivery fee is involved.

## 6. Handle a return

1. Open an order's Return & Delivery workspace and select eligible dispatched/delivered line quantity.
2. Start return processing with a reason and the store expected to receive the goods. Eligible quantities and the optimistic order version are checked in the service.
3. Return processing moves units to `Incoming transit`. A partial quantity is split into its own line and history remains attached to the relevant quantities.
4. When the parcel physically arrives, inspect it and record one disposition per quantity: sellable Returned, Damaged, or Lost. Sellable goods become Available; damaged/lost units stay in their own buckets.
5. If money is owed, record a separate refund. Refunds do not create a stock receipt and are capped to collected money unless an authorized override includes a reason.

## 7. Handle an exchange

1. Select eligible Delivered quantity from the original order and open the standard replacement-order form prefilled with customer/order context.
2. Add replacement lines and prices normally. The original goods are not credited against the replacement collectable by default.
3. On save, the replacement order/reservation, original-line status changes, direct exchange links, and audit trail commit in one database transaction.
4. The original quantity moves `Complete → Incoming transit`; the replacement order uses ordinary reservation/dispatch/courier rules.
5. On physical return and inspection, receive the original quantity at its designated store (`Incoming transit → Available`) to complete the link as Exchanged.
6. A replacement cancelled before dispatch/receipt releases its reservations and restores pending original quantities via compensating movement(s). A live courier booking is intentionally not silently cancelled; staff handle and record it separately.

## 8. Correct stock or move between stores

- For an immediate inter-store move, create a Transfer with distinct active source/destination stores. The system moves Available directly between them in one atomic movement; no in-transit bucket is implied. A reversal is compensating and requires destination coverage.
- For a count/damage correction, create an Inventory Adjustment with a reason and typed bucket pair. Draft/posting and creator/approver separation are enforced. Workflow-owned buckets require an explicit Other correction and administrator-only `inventory.override`.
- Reconciliation compares balance projections with the ledger. A mismatch is an integrity incident; it is not fixed by directly editing balances.

## 9. Integrate a storefront or external system

- An internal API client uses a dedicated least-privilege BMS user, signs in, and sends the Better Auth bearer session to `/api/v1`.
- An Ecommerce storefront instead uses a site-bound API credential. Site order store, store set, low-stock policy, server-calculated price/shipping, and site-scoped idempotency apply. Website orders run through the normal order transaction.
- Never embed a BMS integration secret in public storefront JavaScript. The admin playground uses a server-side short-lived test credential when no key is pasted, but test orders can still reserve real inventory and profile writes persist.

## 10. Close a period with payment batches and accounting

1. An operator with `payments.batches.view` opens **Payment Batches**, chooses one store, and sees the store's orders with each rejection reason (not yet delivered/returned, missing a cost snapshot, unresolved profit/loss, already batched).
2. Selecting eligible orders creates a batch with a `PBT-…` reference. Each member order stores its totals plus the evidence breakdown; the batch header shows the summed collected, charges, refunds, cost and profit/loss.
3. Normal courier and refund activity continues. If any member order's records change, its snapshot is marked **stale** and the batch cannot be accounted; the operator re-syncs the batch, which recalculates every member snapshot and clears the flags. Snapshots are never silently rewritten.
4. An order may be removed with a reason (it becomes eligible for a new batch), the batch may be renamed, or an open batch may be deleted to release its orders.
5. With `accounting_batches.create`, the accountant opens **Accounting Batches**, picks one store and accounting month, and selects unattached payment batches plus unaccounted expenses. Candidates that cannot close are shown with their blockers.
6. Before accounting closes, staff can still **add orders** to the batch (same-store, eligible, not already batched — each gets a fresh snapshot) or **remove** one that was selected by mistake; both recalculate the totals and refresh the open accounting summary. Finalizing the batch with `accounting_batches.finalize` marks it accounted, flips its expenses to Accounted, stores `Σ payment-batch P/L − Σ expenses`, and locks its payment batches against re-sync, membership changes or deletion.
7. A mistake is corrected by reopening with `accounting_batches.revert`, a reason, and explicit confirmation. Reopening releases every source and keeps the reversal audit; the historical shell can be deleted, and the corrected sources are closed in a new batch.

## Recovery principles

When an action fails with a version/state conflict, reload and reconcile the current document rather than replaying the old state blindly. Use the returned domain error, typed reason fields, and audit history to diagnose; do not bypass workflows by editing database rows. For failed courier requests, check whether the provider already accepted the invoice before retrying a booking.
