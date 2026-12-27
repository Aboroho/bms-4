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

A booking retry must not create a second provider parcel. For Steadfast the internal order code is the stable invoice/retry identifier; the user should check the provider's existing invoice before retrying an ambiguous timeout. The full Steadfast wire contract — endpoints, field validation, error codes (`SERVICE_TEMPORARILY_SUSPENDED`, `SERVICE_AVAILABILITY_UNAVAILABLE`, duplicate invoice), bulk partial-success handling, `service_alert`, and the application mapping — is maintained in [`docs/integrations/steadfast-booking.md`](integrations/steadfast-booking.md).

## Status updates and webhooks

- Provider states normalize into `BOOKED`, `IN_TRANSIT`, `DELIVERED`, `PARTIAL_DELIVERED`, `RETURNED`, `CANCELLED`, or `UNKNOWN` courier status.
- The internal order header is line-derived; line outcomes are recorded by staff in Return & Delivery. A webhook/poll does not silently declare delivered stock or create a physical return receipt.
- A mismatch between courier report and persisted line outcomes can set the delivery-attention flag. Stale, unknown, unmatched, or conflicting events remain auditable for review.
- `POST /api/courier/webhook/{provider}` validates a signature against the exact raw body. Body is capped at 256 KiB; malformed JSON and oversized events are rejected. Events are deduplicated by provider/event ID and retained with adapter-redacted payload and raw-body hash.
- Manual status refresh is rate-limited by service policy (the UI note indicates once per minute); webhooks are preferred for live provider updates.

## Webhook address and per-provider setup

The address staff hand to a provider is always **`{base}/api/courier/webhook/{provider}`**, where `{base}` comes from configuration — `PUBLIC_BASE_URL`, falling back to `BETTER_AUTH_URL`. It is never inferred from the incoming request `Host` header, because a spoofed header would otherwise print a hostile URL on the settings screen. When neither variable is set, or the configured value is not an absolute public HTTPS origin, **Courier settings** shows a plain warning instead of an address; nothing is guessed.

Courier settings shows each webhook-capable provider's absolute endpoint as a copyable value next to a **Webhook guide** dialog. The guide documents, per provider:

- the exact endpoint and HTTP method,
- the headers the provider sends (and which of them carry credentials),
- the signature scheme used to verify the raw body,
- the acknowledgement semantics (2xx accepted/duplicate, 4xx won't be fixed by retrying, 409 idempotency conflict, 5xx retry),
- the payload shapes the adapter understands, including the status vocabulary.

Credentials shown in the guide are placeholders; secret values are never rendered.

## Webhook audit trail

Every HTTP attempt that reaches the route is recorded, not only the ones that change an order. The record is created **before** the body is trusted, so rejected traffic is auditable too.

Two levels are kept deliberately separate:

- **`CourierEvent`** — one row per provider event identity (provider + provider event ID). This preserves retry/dedupe semantics: a repeated delivery never applies the same business change twice.
- **`CourierWebhookRequest`** — one row per HTTP attempt, including duplicates, rejections and staff retries. Rejected or duplicated deliveries therefore stay individually visible instead of collapsing into the logical event.

Each attempt keeps: provider, endpoint, method, content type, user agent, idempotency key, content length and observed body bytes, remote IP (only when the proxy is trusted — see `COURIER_WEBHOOK_TRUST_PROXY`), the allowlisted and redacted header set, authentication result plus "credentials were provided" flags, body hash, JSON-parsed flag and parse error, provider event/consignment/invoice identifiers, links to the logical event and order, outcome, HTTP status, human-readable message, error code, a structured change summary, and processing start/finish/duration.

Raw material handling:

- The **exact received bytes** are stored (also used for signature verification) and hashed with SHA-256. A raw body is never re-serialized from the parsed JSON, so what was signed is what is kept.
- A body over the 256 KiB cap is discarded and the attempt records `bodyTruncated` plus the observed size rather than storing the payload.
- Credential-bearing headers are redacted; header names are allowlisted.
- Stored raw bodies, headers and provider payloads are readable only with the dedicated `courier.webhooks.raw` permission (administrators always can). Ordinary settings access shows the attempt metadata and a message explaining the restriction.

**Courier settings → Webhook history** lists attempts newest-first with filters for provider, result, authentication, event type and a search over consignment, invoice, order and event identifiers, plus cursor pagination. A row expands to the full attempt detail and, where permitted, the raw body, headers and payload. A staff retry replays one stored event; the retry itself is audited as another attempt with HTTP method `RETRY`.

Order detail shows the courier tracking timeline lazily (loaded when the courier tab section is opened, paged by cursor), merging provider events with courier-related delivery-log entries without duplicating the same webhook event.

## Payment reconciliation and ancillary capabilities

Payments are imported **one at a time by payment ID**. There is no bulk payment-list sync: staff enter a payment ID on `/courier-payment`, the service fetches that single payment from the provider, validates the response, and imports or reconciles only it. `listCourierPaymentSummaries` remains a provider capability for the courier reporting query, but no payment-list action uses it.

For each payment the service saves the courier's payment-level snapshot and the consignment rows, keeps the latest unmatched consignment details for review, and creates order associations only for an exact provider-plus-consignment-ID match. Unmatched rows are review-only: they do not create local orders or enter order financial totals. Resync replaces the saved unmatched snapshot for that one payment. The feature lives at **`/courier-payment`** (the internal module and its permission keys keep the `payments` name; old `/payments` links are permanently redirected).

### Payment-level figures versus order-level figures

The detail page keeps two independent sets of numbers and never mixes them:

| Figure | Shown as | Source |
|---|---|---|
| Courier collected | payment-level | the provider payment's `total_collected` |
| Orders collected | order-level | Σ `totalCollected` of the matched orders' financial records |
| Courier received | payment-level | the provider payment's `total_received` |
| Orders received | order-level | Σ the matched `OrderPaymentAssociation` amounts |
| Courier delivery charge | payment-level | the provider payment's `delivery_charge` |
| Courier COD charge | payment-level | the provider payment's `cod_charge` |

Payment-level figures are persisted on the `CourierPayment` (`apiTotalCollected`, `apiTotalReceived`, `deliveryCharge`, `codCharge`). Each one records where it came from in `metadata.paymentLevelSources`: `PAYMENT_API` (reported by the provider for the payment), `CONSIGNMENT_ROWS` (the documented fallback, used only when the payment field is absent and every consignment row in the same response carries the value), `CARRIED_FORWARD` (the provider omitted it this time, so the previously reported value is kept), or `NOT_REPORTED` (nothing to show). The detail page prints that label next to every figure.

Missing is not zero: an omitted payment-level value stays `null` and renders as “Not reported” with its source, while a provider-reported `0` is stored and shown as `0.00`. Unmatched or removed consignments never reduce a payment-level figure, and matched-order sums are never substituted for a missing provider value. A resync whose response is incomplete is rejected (`PAYMENT_SNAPSHOT_INCOMPLETE`) and leaves the saved snapshot untouched.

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

Some adapters may additionally expose fraud-check data, balance, parcel states, statistics, pickup requests, returns, and police-station lists. Capability support varies; the app does not infer a merchant-specific fraud score from the provider's raw response. The Steadfast fraud check (`GET /fraud_check/score/{phone}`) is used during order entry to show a number's delivery history; its wire contract, store-scoped credential resolution, null semantics and the BMS-side history calculation are specified in [steadfast-fraud-check.md](integrations/steadfast-fraud-check.md).

## Operational limits and residual checks

- The live Steadfast integration has not been exercised against a real account. Verify credentials, API base URL, webhook behavior, provider account limits, and payment response shape in a controlled deployment before go-live.
- Only Steadfast is implemented as a live provider. Other courier workflows are manual.
- Courier webhook route is intentionally public at the transport level but requires the provider signature; protect the secret and monitor rejected/duplicate events in **Courier settings → Webhook history**.
- Configure `PUBLIC_BASE_URL` (or `BETTER_AUTH_URL`) in every deployment: it is the only source of the webhook address shown to staff. Set `COURIER_WEBHOOK_TRUST_PROXY=true` only behind a trusted reverse proxy, since it decides whether the recorded remote IP is meaningful.
- The webhook audit table grows with traffic and keeps request bodies for successful as well as rejected attempts; plan retention/archival for high-volume deployments.
- Keep exception/response payload logging redacted; never place keys or full personal data in client-visible errors.
