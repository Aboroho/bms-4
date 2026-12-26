# Steadfast booking — wire contract and application mapping

This is the maintained technical reference for Steadfast parcel booking in BMS:
the documented provider contract on one side, and exactly how this codebase
implements it on the other. When the adapter (`src/integrations/courier/steadfast*.ts`)
changes, update this file in the same change. For the provider-neutral
architecture (capabilities, credentials lifecycle, webhooks, payments) see
[`docs/courier-integration.md`](../courier-integration.md).

No real credentials appear here — examples use placeholders.

## Connection

- **Base URL:** `https://portal.packzy.com/api/v1` (the documented default).
  A store account may override it in Settings → Courier ("API base URL"), and
  the `STEADFAST_API_BASE_URL` environment variable overrides stored values.
  Production custom hosts must match the env-configured URL or the documented
  default; the URL must be HTTPS without embedded credentials, query, or
  fragment (enforced in `steadfast-transport.ts`).
- **Authentication:** every booking call is server-side only and sends

  ```
  Api-Key: <account API key>
  Secret-Key: <account secret key>
  Content-Type: application/json
  Accept: application/json
  ```

  Credentials come from the store-scoped `CourierAccount` (encrypted at rest)
  or the `STEADFAST_API_KEY` / `STEADFAST_SECRET_KEY` environment overrides.
  They are never exposed to client code, and every retained request/response
  payload is redacted before storage (credential values and secret-shaped keys).

- **Timeout:** 15 s per request. A timeout/network failure is *ambiguous* —
  the provider may have created the parcel — and is treated as such (see
  "Retry and idempotency" below).

## Invoice

The Steadfast `invoice` is always the order's immutable internal order code
(e.g. `ORD-10231`). It is never regenerated for a retry. Validation:
required, letters/digits/hyphens/underscores only, max 100 characters.
Invoice identity is the join key for every reconciliation path; results are
matched to orders by invoice, never by array position.

## Single booking — `POST /create_order`

### Request fields

| Steadfast field | Application source | Required | Validation / behaviour |
|---|---|---|---|
| `invoice` | Order code (immutable) | yes | `^[A-Za-z0-9_-]{1,100}$`; never replaced on retry |
| `recipient_name` | Order recipient name (staff-overridable at booking) | yes | trimmed, max 100 chars |
| `recipient_phone` | Order/customer phone, normalized | yes | serialized to national form and validated as exactly 11 digits beginning `01` (see "Phones") |
| `recipient_address` | Delivery address + upazila + district | yes | trimmed, max 490 chars |
| `cod_amount` | Outstanding amount after recorded collections (`outstandingAfterCollections`) | yes | finite number, `0 ≤ amount ≤ 1,000,000` BDT; rejected before any HTTP call outside that range |
| `note` | Courier/delivery note | optional | max 480 chars; omitted entirely when blank |
| `alternative_phone` | Customer alternate phone | optional | same 11-digit `01…` rule after serialization; omitted when absent |
| `recipient_email` | Linked customer's email, when the order has one | optional | syntax-validated, max 191 chars; never invented; omitted when absent |
| `item_description` | Built from active order lines (`"Title (Variant) × qty, …"`, whole lines only — never cut mid-string; collapses to `"N item(s) in parcel"` / `"+N more items"` when long) | optional | max 255 chars |
| `total_lot` | Total quantity across active order lines | optional | positive integer; omitted to take the provider default of 1 |
| `delivery_type` | Explicit booking choice, else the account's **Default delivery type** setting, else `"0"` | no | `0` = home delivery, `1` = point delivery. Sent as the number `0`/`1` per the provider-neutral `0 \| 1` contract. |
| `exchange` | `order.isExchange` | no | boolean, default `false`; **per order**, never an account setting |

Optional fields (`note`, `alternative_phone`, `recipient_email`,
`item_description`, `total_lot`) are omitted from the JSON when genuinely
absent or blank — never sent as empty strings.

Example request:

```json
{
  "invoice": "ORD-10231",
  "recipient_name": "Jahid Hasan",
  "recipient_phone": "01712345678",
  "recipient_address": "House 17/1, Road 3/A, Dhanmondi, Dhaka-1209",
  "cod_amount": 1060,
  "note": "Call first",
  "alternative_phone": "01812345678",
  "recipient_email": "jahid@example.com",
  "item_description": "Leather bag (Black) × 1, Wallet × 2",
  "total_lot": 3,
  "delivery_type": 0,
  "exchange": false
}
```

### Phones

Inputs may arrive as `01XXXXXXXXX`, `8801XXXXXXXXX`, or `+8801XXXXXXXXX`
(spaces/dashes tolerated). The adapter serializes with `normalizePhone` to
the canonical national form **first**, then validates the serialized value
against `^01\d{9}$` — the exact bytes sent to Steadfast. `buildBookingBody`
always sends the serialized form, for both `recipient_phone` and
`alternative_phone`.

### Successful response

```json
{
  "status": 200,
  "message": "Consignment has been created successfully.",
  "consignment": {
    "consignment_id": 1424107,
    "invoice": "ORD-10231",
    "tracking_code": "15BAEB8A",
    "tracking_link": "https://steadfast.com.bd/tl/a1b2c3d4",
    "recipient_name": "Jahid Hasan",
    "recipient_phone": "01712345678",
    "recipient_address": "House 17/1, Road 3/A, Dhanmondi, Dhaka-1209",
    "cod_amount": 1060,
    "status": "in_review",
    "exchange": false,
    "created_at": "2026-09-20T07:05:31.000000Z",
    "updated_at": "2026-09-20T07:05:31.000000Z"
  }
}
```

The adapter requires: returned invoice equals the submitted invoice, and at
least one of `consignment_id` / `tracking_code` present. Anything else is
unusable and treated as **ambiguous** (the parcel may exist).

## Bulk booking — `POST /create_order/bulk-order/extended`

The extended endpoint is the only bulk endpoint used for new integrations
(it returns readable per-field validation messages; the older bulk endpoint
is not used). Maximum **500 parcels per request**.

```json
{
  "data": [
    {
      "invoice": "ORD-10231",
      "recipient_name": "Jahid Hasan",
      "recipient_phone": "01712345678",
      "recipient_address": "Dhanmondi, Dhaka",
      "cod_amount": 1060,
      "note": "Call first",
      "exchange": false
    },
    {
      "invoice": "ORD-10232",
      "recipient_name": "Nusrat Jahan",
      "recipient_phone": "01812345678",
      "recipient_address": "Uttara, Dhaka",
      "cod_amount": 450,
      "exchange": true
    }
  ]
}
```

Every item carries the same fields and validation rules as a single booking.
All items are validated locally before anything is sent; one invalid item
rejects the request before any HTTP call (no partial silent submission).

HTTP 200 does **not** mean every parcel succeeded:

```json
{
  "status": 200,
  "message": "Processed bulk order entries.",
  "data": [
    {
      "invoice": "ORD-10231",
      "status": "success",
      "consignment_id": 1424107,
      "tracking_code": "15BAEB8A",
      "tracking_link": "https://steadfast.com.bd/tl/a1b2c3d4"
    },
    {
      "invoice": "ORD-10232",
      "status": "error",
      "error": ["The recipient phone format is invalid."],
      "consignment_id": null,
      "tracking_code": null
    }
  ]
}
```

Per-entry error shapes handled by the adapter (`bulkRowToResult` /
`itemMessage`): `error: string[]` (readable sentences, preserved verbatim),
`error: string`, `errors: Record<string, string[]>`, `validation_errors`,
plus a provider `code` / `error_code` when present. Staff always see the
provider's readable message when one exists — never a generic failure.

Application batching: the booking command claims one durable
`CourierBookingAttempt` per order **before** any network call, then submits
provider calls in batches of at most 500. Larger selections and status-wide
operations therefore settle parcel-by-parcel; a batch is never one
all-or-nothing request.

## Response processing and persistence

For every successful parcel the application persists, on `CourierConsignment`:

- `consignment_id`, `tracking_code`, `tracking_link` (from the response),
- invoice (in consignment metadata and on the order),
- the **raw** provider status (exact string) and the **normalized**
  application status (`booked`/`in_transit`/`delivered`/`partial_delivered`/
  `returned`/`cancelled`/`unknown`),
- the sanitized request payload and the sanitized response payload,
- `service_alert` when the provider sent one (see below).

The initial Steadfast status is **`in_review`**, which normalizes to the
application's `booked` state while the exact raw value `in_review` is retained
(`status` column + `metadata.rawStatus` / `metadata.normalizedStatus`).
A successful booking moves the order Confirmed → Ready to Dispatch through
the existing order workflow and sets the courier status dimension; it never
edits stock balances directly.

Bulk outcomes settle independently per parcel:

- **SUCCEEDED** — entry matched by invoice, identifiers present; persisted
  immediately. Successful parcels are never resubmitted.
- **FAILED** — entry explicitly rejected (validation, suspension,
  availability, …) with the provider's message retained; the parcel can be
  corrected and submitted again, touching only that order.
- **UNKNOWN** — the response cannot prove what happened: missing row,
  duplicate rows for one invoice, invoice mismatch, malformed entry, or a
  reported success without identifiers. UNKNOWN blocks resubmission until
  reconciled by invoice lookup.

## `service_alert`

Steadfast may attach a `service_alert` to a booking response (on the
consignment object or the response row): courier-side information such as
expected delivery delay or restoration timing. Semantics in BMS:

- The booking is still **successful** — an alert never fails a parcel.
- The alert is persisted verbatim in consignment metadata
  (`metadata.serviceAlert`), alongside the raw response.
- Staff see it on the order's courier section (order detail → Customer &
  courier tab, and the courier panel): the alert message plus any supplied
  estimated-delay / expected-restoration details, with a note that the parcel
  is booked.

## Errors and retry semantics

### Field validation errors (HTTP 400 with `errors`)

```json
{
  "status": 400,
  "errors": { "recipient_phone": ["The recipient phone format is invalid."] }
}
```

Mapped to the booking's fields (`CourierIntegrationError.fieldErrors`) and
shown to staff with the provider's own messages. Definitive **FAILED** —
nothing was created; correct and resend with the same invoice.

### `THIS_INVOICE_ALREADY_EXISTS`

The invoice was previously used. The original invoice is always kept — a new
invoice is never generated to work around it. The adapter immediately
reconciles via `GET /status_by_invoice/{invoice}`: if the parcel is found,
that existing booking is attached and persisted (no second parcel is ever
submitted). If the lookup cannot prove it, the attempt settles FAILED and a
staff retry re-runs the same reconciliation.

### `SERVICE_TEMPORARILY_SUSPENDED` (destination suspended)

```json
{
  "status": 400,
  "code": "SERVICE_TEMPORARILY_SUSPENDED",
  "message": "Service to this destination is temporarily suspended.",
  "errors": { "recipient_address": ["Service to this destination is temporarily suspended."] }
}
```

A **definitive** rejection for that destination: the provider code and its
public message are preserved and shown to staff, the attempt settles FAILED,
no consignment is created locally, and there is no automatic retry. BMS also
refuses to *offer* an immediate retry: a fresh suspension blocks new booking
claims for the same order for 60 minutes (the recorded provider message
explains why), after which booking resumes with the same invoice. The only
outward signal that a suspension has lifted is the provider accepting a
booking again.

### `SERVICE_AVAILABILITY_UNAVAILABLE` (availability check failed)

Steadfast could not check delivery availability and explicitly says the same
request can be sent again shortly. This is **not** ambiguous: nothing was
created. BMS treats it as a safely retryable FAILED attempt — the provider
code/message are preserved, the attempt does **not** go to UNKNOWN, and no
invoice reconciliation is required before resending the exact same invoice
and data. (This is classified by provider code in `classifyCourierError`
before the generic "retryable ⇒ UNKNOWN" rule.)

> Suspension vs availability: suspension is destination-specific and
> definitive until Steadfast lifts it (wait; do not hammer). Availability
> failure is a transient provider-side check failure with an explicit
> "send again shortly" — retrying the identical request is safe immediately.

### Other statuses (as implemented in `statusMessage`)

| Outcome | Meaning | Settlement |
|---|---|---|
| 401 / 403 | credentials rejected / account denied | FAILED (fix settings) |
| 422 | field rejection without a recognized code | FAILED, provider field messages shown |
| 429 | rate limited | UNKNOWN at transport level ⇒ reconcile before retry (the request may have been processed) |
| 5xx | provider server error | UNKNOWN ⇒ reconcile by invoice |
| network error / 15 s timeout | no usable answer | UNKNOWN ⇒ reconcile by invoice |
| 200 but unusable payload (invoice mismatch, missing identifiers) | parcel may exist | UNKNOWN ⇒ reconcile by invoice |

Ambiguous outcomes are never auto-retried and never blindly resubmitted —
the durable attempt stays UNKNOWN and blocks new claims until
`reconcileCourierBooking` settles it by invoice lookup (found → persisted;
definitively not found → released for a fresh booking; still unclear →
stays UNKNOWN).

## Retry and idempotency summary

1. Every submission first claims a durable attempt (order-row lock); a
   second concurrent submission for the same order stops instead of
   duplicating the parcel.
2. The invoice (order code) never changes across retries of an order.
3. SUCCEEDED attempts replay their stored result locally — a crash between
   provider success and local write never resubmits.
4. FAILED attempts (validation, suspension after cooldown, availability,
   4xx) may be claimed again with the same invoice and corrected data.
5. UNKNOWN attempts require invoice reconciliation before any resubmission.
6. Bulk: successes are final, failures are independently correctable,
   unknowns require reconciliation — per parcel by invoice.

## Settings (Settings → Courier → Steadfast)

Store-scoped account card; values persist in `CourierAccount` /
`providerFields` and are honoured per store:

| Setting | Storage | Notes |
|---|---|---|
| API key | encrypted column | required; env `STEADFAST_API_KEY` overrides |
| Secret key | encrypted column | required; env `STEADFAST_SECRET_KEY` overrides |
| API base URL | plain column | optional; blank = documented default (env `STEADFAST_API_BASE_URL` overrides) |
| Webhook token | encrypted column | optional; env `STEADFAST_WEBHOOK_TOKEN` overrides |
| Default delivery type | `providerFields.defaultDeliveryType` | select: Home delivery (`0`, default) / Point delivery (`1`); validated server-side against the declared options; missing/invalid stored values fall back to `0` in the adapter |
| Active | account flag | can only be enabled when required credentials are present and the provider reports configured |
| Default for new bookings | account flag | only an active, configured provider; one default per store |

Saving/testing requires the `courier.settings.manage` permission for the
selected store and never touches another store's account or default.
Secrets are masked in the UI (`••••••••`); leaving a secret blank retains the
stored value. **Test connection** verifies the *authenticated* account
endpoint (`GET /get_balance` with the API key/secret), not the public ping —
a reachable API with wrong credentials fails the test.

## Code map

| Concern | File |
|---|---|
| Provider declaration, credential fields, connection test | `src/integrations/courier/steadfast.ts` |
| Authenticated transport, base-URL trust, error-code recognition | `src/integrations/courier/steadfast-transport.ts` |
| Request validation/body, response parsing, bulk row handling | `src/integrations/courier/steadfast-booking.ts` |
| `book` / `bookBulk` operations, invoice reconciliation on duplicate | `src/integrations/courier/steadfast-booking-ops.ts` |
| Payload normalization, redaction, status mapping, error messages | `src/integrations/courier/steadfast-normalize.ts` |
| Provider-neutral contract (`deliveryType`, bulk result `code`) | `src/integrations/courier/types.ts` |
| Booking workflow: attempts, classification, COD, persistence | `src/features/courier/application/commands/book-consignment.ts` |
| Settings save/validate/test | `src/features/courier/application/commands/courier-accounts.ts` |
| Settings UI (incl. delivery-type select) | `src/features/courier/ui/components/courier-settings.tsx` |
| Service-alert display | `src/features/courier/ui/components/service-alert-note.tsx` |

Contract coverage: `tests/unit/steadfast-booking-contract.test.ts`,
`tests/unit/steadfast-bulk-response.test.ts`, `tests/unit/courier-adapter.test.ts`,
and the "Steadfast booking contract" suite in `tests/integration/courier.test.ts`
(fetch-stubbed; no live credentials).
