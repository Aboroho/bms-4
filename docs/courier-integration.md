# Courier integration

## Adapter model

The provider-neutral contract is in `src/integrations/courier/types.ts`; executable implementations are registered in `src/integrations/courier/index.ts`.

| Provider | Use | Capability notes |
|---|---|---|
| `steadfast` | Live provider adapter | Implements documented booking, cancellation, tracking/webhook and payment/operational calls where supported. A live account has not been used for end-to-end validation in this audit. |
| `demo` | Local development/test simulator | Development-only. Emits deterministic journey/status events through the same signed-webhook processing path. Never use to imply a real production courier booking. |
| `manual` | Any courier without an adapter | No API calls/capabilities; staff book externally and enter the tracking details in BMS. |

Each provider declares credentials and capabilities. Feature code checks the declared capability before exposing or calling a method; provider IDs from the database do not load arbitrary executable code.

## Credential lifecycle

- Provider credentials are stored in `CourierAccount`. API key, secret, webhook secret, and provider-declared secret fields are encrypted by application AES-256-GCM using `COURIER_CREDENTIALS_ENCRYPTION_KEY`.
- Settings responses mask secrets. Environment-supplied Steadfast credentials may override stored settings and remain server-only.
- Configure and back up a stable encryption key before saving credentials. Losing it makes stored values unrecoverable; replacing it requires a planned re-encryption/migration procedure.
- The test integration fixtures encrypt their demo credentials using the test key; plaintext fixtures are not accepted as stored credentials.

## Booking and physical dispatch

Courier booking is authorized separately (`orders.courier`) from status confirmation and physical handover. Before booking, the workflow checks order eligibility, stock shortages, duplicate booking/version state, provider capability/configuration, and current order snapshot. A successful booking creates one `CourierConsignment`, tracks provider identifiers/response, sets the courier dimension and moves an eligible order to Ready to dispatch.

Ready Parcel optionally prepares booked orders in a persistent store-scoped batch. Its atomic confirmation racks out frozen picks, moves units `BOOKED → OUTGOING_TRANSIT`, and sets the order-only `PACKAGED` state; this is preparation, not courier handoff. The separate dispatch operation (`orders.mark_dispatched`) accepts Ready to dispatch or Packaged. The ordinary path moves `BOOKED → OUTGOING_TRANSIT`; the Packaged path records the courier handoff and marks line quantities Dispatched without a duplicate inventory movement.

A booking retry must not create a second provider parcel. For Steadfast the internal order code is the stable invoice/retry identifier; the user should check the provider's existing invoice before retrying an ambiguous timeout.

## Status updates and webhooks

- Provider states normalize into `BOOKED`, `IN_TRANSIT`, `DELIVERED`, `PARTIAL_DELIVERED`, `RETURNED`, `CANCELLED`, or `UNKNOWN` courier status.
- The internal order header is line-derived; line outcomes are recorded by staff in Return & Delivery. A webhook/poll does not silently declare delivered stock or create a physical return receipt.
- A mismatch between courier report and persisted line outcomes can set the delivery-attention flag. Stale, unknown, unmatched, or conflicting events remain auditable for review.
- `POST /api/courier/webhook/{provider}` validates a signature against the exact raw body. Body is capped at 256 KiB; malformed JSON and oversized events are rejected. Events are deduplicated by provider/event ID and retained with adapter-redacted payload and raw-body hash.
- Manual status refresh is rate-limited by service policy (the UI note indicates once per minute); webhooks are preferred for live provider updates.

## Payment reconciliation and ancillary capabilities

Courier payment APIs return batch-level payment snapshots plus consignment rows and courier-specific deductions. The Payments service validates and normalizes those values, saves the latest unmatched consignment details with the payment, and creates order associations only for an exact provider-plus-consignment-ID match. Unmatched rows are review-only: they do not create local orders or enter order financial totals. Resync replaces the saved unmatched snapshot. The feature lives at **`/courier-payment`** (the internal module and its permission keys keep the `payments` name; old `/payments` links are permanently redirected).

### What one consignment's money means

The courier payment is a **provider reconciliation view**. Every figure belongs to one consignment of one provider payment, keyed by `courier:{provider}:{payment}:{consignment}`:

| Figure | Source |
|---|---|
| Courier collected | the consignment's `cod_amount`; a `cancelled` consignment stores **0** |
| Courier delivery charge | the provider's per-consignment delivery fee, or a provisional manual value when the provider omits it |
| Courier COD charge | derived: `ROUND_HALF_UP((collected − delivery) × 1%)`, Decimal only; empty unless both inputs exist |
| Net received | `collected − delivery − COD charge`; empty unless delivery and COD exist |

Collected is never the booking COD amount, the order's collectable amount, a pre-collected/advance payment, an online/in-store collection, or a payment-batch aggregate. No other provider's or payment's values are read or written. `status` is normalized only for interpretation (`cancelled`, `canceled` and `cancel` all mean cancelled); the raw provider row and status are kept in the collection metadata.

### Missing delivery charge

When the provider reports no delivery charge for a consignment (an omitted field or a zero fee), the value is stored as **null**, not zero, and the detail page offers **Add delivery charge** (amount, optional note, validated, permission `payments.match`). The command records a `COURIER_DELIVERY` charge with `source = MANUAL` and `metadata.provisional = true`, then recomputes the COD charge, net received, payment totals and any payment-batch staleness.

A later authoritative courier response **overrides** that value on the same charge row — no duplicate row, `source` becomes `COURIER`, `metadata.overriddenProvisional` keeps the previous value, and a `COURIER_DELIVERY_CHARGE_OVERRIDDEN` activity entry records the change. If the provider keeps omitting the charge, the provisional value survives every resync.

### Removing a matched order

Removing a match deactivates the `OrderPaymentAssociation` (never deletes it) and records the actor, time and reason, so the match stays in history and a later resync does not silently re-add it. That provider payment's courier collection, provider charges, the derived COD charge and any provisional manual delivery charge for the consignment are withdrawn, so nothing keeps counting toward an inactive association; the order, its manual/online collections, other providers' records and its payment-batch membership are untouched. Matched/unmatched summaries and payment totals are recomputed in the same transaction, and every removal is permission-checked (`payments.match`) and transactional.

There is no manual order-add flow and no manual deduction allocation. Order-level profit/loss, the full money snapshot and accounting belong to **payment batches** (`/payment-batches`), which read the order records, not this reconciliation page.

Some adapters may additionally expose fraud-check data, balance, parcel states, statistics, pickup requests, returns, and police-station lists. Capability support varies; the app does not infer a merchant-specific fraud score from the provider's raw response.

## Operational limits and residual checks

- The live Steadfast integration has not been exercised against a real account. Verify credentials, API base URL, webhook behavior, provider account limits, and payment response shape in a controlled deployment before go-live.
- Only Steadfast is implemented as a live provider. Other courier workflows are manual.
- Courier webhook route is intentionally public at the transport level but requires the provider signature; protect the secret and monitor rejected/duplicate events.
- Keep exception/response payload logging redacted; never place keys or full personal data in client-visible errors.
