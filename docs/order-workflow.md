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

For a normal online order, every requested item must be available at the selected store to create Pending and reserve it (`AVAILABLE → BOOKED`). One short line makes the whole order a Pre-order and no partial basket reservation is made. An intentional On hold/Pre-order also holds no stock. Confirmation rechecks available stock. In-store orders cannot be Pre-order/On hold: they are immediately Delivered/Settled, the till amount is recorded, and items move `AVAILABLE → COMPLETE`.

## Pre-dispatch lifecycle

Typical pre-dispatch states are Pending, Confirmed, Pre-order, On hold, and Cancelled. These are whole-order actions. Pending/Confirmed/Ready-to-dispatch line statuses hold reservations; Pre-order and On hold hold none. Cancellation releases reserved units. A Cancelled order can be reopened to a pre-dispatch status before dispatch, but re-reserving requires available stock.

Successful courier booking is the only ordinary path into Ready to dispatch. The booking establishes a provider consignment/courier status; it does not assert that the parcel has left the store. Ready Parcel adds an order-only Packaged state after an atomic batch confirmation moves its rack-picked units from Booked to Outgoing transit. Packaged is not yet courier-dispatched; delivery outcomes remain blocked until handoff. `markOrderDispatched` is a distinct action from Ready to dispatch or Packaged: the ordinary path transitions lines to Dispatched and moves Booked units to Outgoing transit, while the Packaged path records the courier handoff without a duplicate inventory movement. A Packaged order can only proceed through dispatch/delivery workflow; it cannot be cancelled through the pre-dispatch status action. Because Ready Parcel has already moved its stock to Outgoing transit, the application also blocks cancellation of its courier booking so the handoff remains possible; carrier exceptions require administrator handling.

## Post-dispatch outcomes

Normal line transition policy includes:

```text
DISPATCHED → DELIVERED | RETURN_PROCESSING | RETURNED (direct only after confirmed physical receipt/inspection)
DELIVERED → RETURN_PROCESSING | EXCHANGE_PROCESSING
RETURN_PROCESSING → RETURNED | DAMAGED | LOST
EXCHANGE_PROCESSING → EXCHANGED (only through linked physical exchange receipt)
```

Terminal statuses have no ordinary outgoing edge. Corrections require the applicable override workflow/reason and compensating stock movement. Bulk actions cannot bypass ambiguous quantity states. Provider webhook/poll statuses do not automatically make a line Delivered/Returned; mismatches raise review/attention signals instead.

## Returns and exchanges

Return & Delivery is the quantity-level operational workspace. It tracks the expected return store, reason, receipt/inspection, and one disposition per unit range. Return processing moves stock to Incoming transit; physical receipt moves sellable goods to Available and damaged/lost goods to the corresponding non-saleable bucket. A partial quantity becomes its own line.

An exchange atomically creates a normally editable replacement order, links selected original line quantities, changes the original quantity to Exchange processing, and reserves replacement stock. The incoming original returns to Available only on recorded physical receipt at the designated store. Cancelling the replacement before dispatch/receipt releases replacement reservations and reverses the original pending quantity movement. A live courier booking is not silently cancelled. Refunds are a separate monetary workflow.

## Courier and settlement

Courier booking, status sync, cancellation, and provider callbacks operate on the courier dimension. Staff must use the actual warehouse handover and Return & Delivery outcome actions to move inventory and internal line status. Courier settlement is separately updated by automatic exact provider-plus-consignment-ID matches during payment sync. The latest unmatched consignment details are saved with the payment for review, but unmatched rows never become local orders or enter order financial totals; they cannot be added manually.

## Cancellation and permanent deletion

- An order cannot be cancelled after physical dispatch; staff must record a delivered/return outcome and manage the courier booking separately.
- Cancellation and deletion are distinct permissions.
- A hard delete is only eligible for a cancelled order with no collected money/refunds/payment associations, no courier consignment, no return/active exchange history, and no inventory movements on any order line. An otherwise eligible cancelled exchange deletion is administrator-only.
- If even one immutable inventory movement references an order line, deletion returns `HAS_INVENTORY_HISTORY` (HTTP 409 through the v1 API). Leave the document cancelled. Do not delete or detach the ledger reference. An order that still has a courier consignment is also retained (`HAS_CONSIGNMENT`).

This rule is backed by service guards and typed restrictive movement-line foreign keys. Current regression tests cover no-history deletion, ledger-history refusal, and a cancelled order with a courier parcel; the latest historical PostgreSQL run predates the newly added parcel-case assertion, which remains unrun without explicit database approval.

## Customer money and economics

Customer-facing delivery charge is part of collectable. Courier delivery/COD/other/return deductions are separate values filled from payout reconciliation. Amounts are stored as decimals, not floating-point calculations. Refund totals ordinarily cannot exceed collected money; an administrator override requires reason and is independently audited.

Stored profit snapshots are calculated only once all line outcomes are terminal and financially classifiable. This audit found and fixed a mismatch where terminal `LOST` lines were omitted from the snapshot's resolved-cost set; they now resolve with cost carried as a loss, matching the report engine. See [accounting.md](accounting.md) and [bug-fix-report.md](bug-fix-report.md).
