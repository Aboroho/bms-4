# Order workflow

## Three independent status dimensions

`Order.status` is normally a derived summary of persisted line-quantity statuses. Ready Parcel's system-owned `PACKAGED` state is the explicit order-only exception: confirmation has moved rack-picked units to `OUTGOING_TRANSIT`, but courier handoff remains pending. `Order.courierStatus` describes what the external delivery provider reports. `Order.settlementStatus` describes money received from the courier. An update to one dimension does not implicitly rewrite the other two.

The line row contains one status for its quantity. For a partial outcome the service splits the line, preserves proportional monetary snapshots and inherited history, moves only the selected units, and then re-derives the order header. `PACKAGED` cannot be manually selected; its batch confirmation is an audited workflow, not an editable status shortcut.

## Create, price, reserve

The form supplies channel/store/customer/delivery/lines and discounts; the service validates and recalculates amounts using `src/features/orders/pricing.ts` and snapshots item description/SKU/price/cost.

```text
line gross       = quantity × unit price
line total       = line gross − line discount
order discount   = discount over sum of line totals after line discounts
customer collectable = line totals − order discount + customer delivery charge
```

For a normal online order the service resolves two scopes inside the creation transaction — the store the order ships from, and the deduplicated union of every store the operator may draw stock from — and compares the **requested quantity** against the `AVAILABLE` bucket of each. Only `AVAILABLE` counts: booked, incoming transit and in-air stock never make a line look covered.

| Selected store | Combined visible scope | Opening status | `Store transfer requested` label |
|---|---|---|---|
| covered | covered | default (`Pending`, or `On hold` from a Hold-until date) | no |
| short | covered | `On hold` | **yes** |
| short | short | `Pre-order` | no |

- The same status applies to every line — there is never a mixed basket.
- An explicit choice still wins where the rules allow it: an explicit `Pre-order` never gets the label, an explicit `On hold` follows the existing explicit-hold rules, and `Pending` is never forced when the server's recalculation says otherwise.
- The label is a system label written in the same transaction; it creates **no transfer, no movement and no balance change**, and it can be removed only through the narrow `removeStoreTransferRequestedLabel` command (`orders.labels.manage`), which never touches any other system label and changes no status.
- An `On hold` order reserves **nothing**, at any store; so does a `Pre-order`. Only `Pending` reserves, and it reserves at the selected store only (`AVAILABLE → BOOKED`). Confirmation rechecks available stock.
- In-store orders cannot be Pre-order/On hold: they are immediately Delivered/Settled, the till amount is recorded, and items move `AVAILABLE → COMPLETE`. Their availability check stays store-local — the wider scope never makes a counter sale look fulfillable from another branch.

Full notation and scope definitions: [`stock-visibility.md`](stock-visibility.md).

## Pre-dispatch lifecycle

Typical pre-dispatch states are Pending, Confirmed, Pre-order, On hold, and Cancelled. These are whole-order actions. Pending/Confirmed/Ready-to-dispatch line statuses hold reservations; Pre-order and On hold hold none. Cancellation releases reserved units. A Cancelled order can be reopened to a pre-dispatch status before dispatch, but re-reserving requires available stock.

A Confirmed order shows a Next step strip at the top of its detail page: a prominent Send to courier action next to the whole-order transitions still allowed from Confirmed (Pre-order, On hold, Cancel), each running its ordinary workflow. Booking from there opens the same courier form as the courier card; the strip is a shortcut, not a second booking path.

Successful courier booking is the only ordinary path into Ready to dispatch. The booking establishes a provider consignment/courier status; it does not assert that the parcel has left the store. Ready Parcel adds an order-only Packaged state after an atomic batch confirmation moves its rack-picked units from Booked to Outgoing transit. Packaged is not yet courier-dispatched; delivery outcomes remain blocked until handoff. `markOrderDispatched` is a distinct action from Ready to dispatch or Packaged: the ordinary path transitions lines to Dispatched and moves Booked units to Outgoing transit, while the Packaged path records the courier handoff without a duplicate inventory movement. A Packaged order can only proceed through dispatch/delivery workflow; it cannot be cancelled through the pre-dispatch status action. Because Ready Parcel has already moved its stock to Outgoing transit, the application also blocks cancellation of its courier booking so the handoff remains possible; carrier exceptions require administrator handling.

## Bulk actions on the order list

The order list keeps **Change Status**, **Send to Courier** and **Send All to Courier** in one action bar. The bar is rendered at every viewport width (it used to be hidden below `md`), and an action the current selection cannot perform is **disabled with its reason next to it** — never hidden:

- Change Status is disabled with *"All selected orders must support this status change."* when the selected orders share no permitted target.
- Send to Courier is disabled with *"One or more selected orders are not eligible for courier booking."* when any selected order is not bookable.
- Send All to Courier appears **only while the Confirmed filter is active** (visibility follows the filter, not the statuses of the selected rows) and is independent of the selection.

Both selected-set actions are **all-or-nothing**:

- `previewBulkStatus` re-derives eligibility per order at execution time from the same transition matrix the detail page uses (store access, courier state, stock, line-quantity states). `bulkChangeStatus` refuses the whole submitted set with `BULK_INELIGIBLE` if a single order is blocked — nothing is partially applied and nothing is silently skipped.
- The Change Status confirmation disables its Apply button while any order in the preview is blocked, so a partly-eligible set cannot be submitted from the UI either.
- `bulkBookCourier` runs the existing prepare phase first; if any order fails preparation the whole request is rejected with `BULK_COURIER_INELIGIBLE` **before a single provider call**. Failures that happen *during* booking (the courier API is not transactional) are still reported per order afterwards — this is deliberately not claimed to be a fully atomic external operation.
- Send All rebuilds its own scope server-side (`confirmedCourierCandidates`: Confirmed + no parcel + the caller's stores + the filters the list is showing). A request naming an order outside that scope is rejected with `BULK_COURIER_SCOPE` rather than quietly narrowed, and the client list is never treated as proof of eligibility. The established 200-order bound and the demo-consignment-ID dialog are unchanged.

Courier side effects keep the project's existing orchestration and per-consignment idempotency; an order that already has a parcel is refused on a second submission.

## Order detail: Overview and Items

The first order-detail tab is **Overview and Items** (it was *Line items*). It shows:

- the line items, with the line status presented **once** per item (the redundant right-hand *Line status* cell was removed; the header badge stays);
- a single **Activity timeline**, newest first, combining the two authoritative persisted sources:
  - `OrderStatusHistory` rows with `scope = ORDER` — previous status → new status, with actor and reason where they were recorded;
  - `OrderStatusHistory` rows with `scope = COURIER` — the courier's own status updates, labelled with the provider and whether the change arrived through a webhook or an API/poll sync (matched against the `CourierEvent`-linked delivery log written in the same transaction).

  Nothing is synthesised: a row with no previous status simply shows the new one, the current order status is never restated as an event, and no raw provider payload is exposed. Line-level quantity outcomes stay in Return & delivery and are not mixed into this timeline.

The tab strip is one horizontally scrollable row at every width — no phone-only section picker, no wrapped second row — and the selected tab is scrolled into view inside the strip, so the page itself never gains a horizontal scrollbar.

In Return & delivery, each allocation's **Status transition history** is collapsed by default and expands independently per line. Events are ordered newest first by the real `createdAt` timestamp with `id` as a stable tiebreak (never by a formatted string).

## Order-creation store scope

Order creation is authorised only by the **order-creation store scope**: the stores where the caller's roles grant `orders.create`, resolved server-side by `resolveStoreScopes` → `orderStoreIds` and restricted to active stores. There is no separate assignment table; store membership (`UserStoreRole` rows without the permission), `primaryStoreId` and the store-selection cookie never grant order-creation access, and `inventory.view` never substitutes for stock visibility. See [`stock-visibility.md`](stock-visibility.md) for the scope model.

- `/orders/new` lists only assigned stores, defaults the store selector to an assigned store, and renders a clear refusal instead of the form when the account has no order-creation store.
- The Create Order entries (sidebar navigation, Orders header, Overview quick links and mobile FAB) are hidden when there is no order-creation store assignment.
- `createOrder` independently enforces the order-creation scope (`scopes.orderStoreIds.includes(input.storeId)`) **and** the channel permission in the target store (`canInStore(user, input.storeId, orders.create.<channel>)`); an account holding `orders.create` in no store cannot create an order through any path.

## Post-dispatch outcomes

Normal line transition policy includes:

```text
DISPATCHED → DELIVERED | RETURN_PROCESSING | RETURNED (direct only after confirmed physical receipt/inspection)
DELIVERED → RETURN_PROCESSING | EXCHANGE_PROCESSING
RETURN_PROCESSING → RETURNED | DAMAGED | LOST
EXCHANGE_PROCESSING → EXCHANGED (only through linked physical exchange receipt)
```

These line-level outcomes live in the collapsible Line status transitions section of Return & Delivery on the order detail page. It is collapsed by default and appears only when at least one line still has a valid target; expanding it keeps the usual confirmation, reason and validation feedback. Each exchange-processing line uses the same status field as the other lines (on the exchange section's own unit count) with two outcomes owned by the exchange workflows: Returned posts the physical receipt (`receiveExchangeGoods`), Delivered records that the customer kept the original goods, which reverses the exchange movement and cancels the linked replacement order with a required reason (`cancelExchange`). Neither outcome writes line status directly. Exchange lines and the exchange history tab show the replacement item's own sold price (unit price and line total) instead of the returned item's price or cost.

Terminal statuses have no ordinary outgoing edge. Corrections require the applicable override workflow/reason and compensating stock movement. Bulk actions cannot bypass ambiguous quantity states. Provider webhook/poll statuses do not automatically make a line Delivered/Returned; mismatches raise review/attention signals instead.

## Returns and exchanges

Return & Delivery is the quantity-level operational workspace. It tracks the expected return store, reason, receipt/inspection, and one disposition per unit range. Return processing moves stock to Incoming transit; physical receipt moves sellable goods to Available and damaged/lost goods to the corresponding non-saleable bucket. A partial quantity becomes its own line.

An exchange atomically creates a normally editable replacement order, links selected original line quantities, changes the original quantity to Exchange processing, and reserves replacement stock. The incoming original returns to Available only on recorded physical receipt at the designated store. Cancelling the replacement before dispatch/receipt releases replacement reservations and reverses the original pending quantity movement. A live courier booking is not silently cancelled. Refunds are a separate monetary workflow.

## Courier and settlement

Courier booking, status sync, cancellation, and provider callbacks operate on the courier dimension. Staff must use the actual warehouse handover and Return & Delivery outcome actions to move inventory and internal line status. Courier settlement is separately updated by automatic exact provider-plus-consignment-ID matches when a payment is imported by ID (or resynced). The latest unmatched consignment details are saved with the payment for review, but unmatched rows never become local orders or enter order financial totals; they cannot be added manually.

## Cancellation and permanent deletion

- An order cannot be cancelled after physical dispatch; staff must record a delivered/return outcome and manage the courier booking separately.
- Cancellation and deletion are distinct permissions.
- A hard delete is only eligible for a cancelled order with no collected money/refunds/payment associations, no courier consignment, no return/active exchange history, and no inventory movements on any order line. An otherwise eligible cancelled exchange deletion is administrator-only.
- If even one immutable inventory movement references an order line, deletion returns `HAS_INVENTORY_HISTORY` (HTTP 409 through the v1 API). Leave the document cancelled. Do not delete or detach the ledger reference. An order that still has a courier consignment is also retained (`HAS_CONSIGNMENT`).

This rule is backed by service guards and typed restrictive movement-line foreign keys. Current regression tests cover no-history deletion, ledger-history refusal, and a cancelled order with a courier parcel; the latest historical PostgreSQL run predates the newly added parcel-case assertion, which remains unrun without explicit database approval.

## Customer money and economics

Customer-facing delivery charge is part of collectable. Courier delivery/COD/other/return charges are separate records filled from payout reconciliation. Amounts are stored as decimals, not floating-point calculations; refund totals ordinarily cannot exceed collected money, and an administrator override requires a reason and is independently audited.

Money is recorded, not cached on the order:

- `OrderCollectable` holds the authoritative collectable amount for the order.
- `OrderCollection` holds every payment received, split by `source` (`MANUAL` cash/counter, `ONLINE` advance, `COURIER` provider-reported). Online advances and counter payments are recorded as collections; a later `recordCollectedAmount` call is additive and refuses to reduce or rewrite what has already been recorded.
- `OrderCharge` holds courier deductions and manual/system charges.
- `Refund` stays a separate record.

Everything else — net received, product cost, profit/loss, outstanding amount and settlement status — is computed by `src/features/financials/domain/order-financials.ts`. Product cost is carried only for `DELIVERED`, `EXCHANGED` and `EXCHANGE_PROCESSING` quantities; returned, damaged, lost and cancelled quantities release it. An order resolves only when every line has a final outcome and every cost-bearing line (and live exchange link) has its cost snapshot; unresolved is never treated as zero.

Orders that are finished feed [payment batches](payment-batches.md) and then [accounting batches](accounting.md); both freeze their figures as snapshots so later record changes cannot rewrite reported money.
