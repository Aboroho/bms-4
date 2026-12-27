# Steadfast fraud check — wire contract and application mapping

This is the maintained technical reference for the Steadfast customer
delivery-history lookup (`GET /fraud_check/score/{phone}`) in BMS: the
documented provider contract on one side, and exactly how this codebase
implements it on the other. When the adapter
(`src/integrations/courier/steadfast-misc-ops.ts`,
`src/integrations/courier/steadfast-normalize.ts`), the server workflow
(`src/features/orders/application/queries/phone-delivery-history.ts`) or the
UI (`src/features/orders/ui/components/delivery-history.tsx`,
`customer-panel.tsx`) changes, update this file in the same change. For the
provider-neutral architecture (capabilities, credentials, store-scoped
accounts) see [`docs/courier-integration.md`](../courier-integration.md); for
booking, see [steadfast-booking.md](steadfast-booking.md).

No real credentials, tokens or customer phone numbers appear here — examples
use placeholders.

## What this is — and is not

`fraud_check/score` returns a customer's delivery record **across all
Steadfast merchants**: delivery/cancellation percentages, finished-parcel
volume, and reports merchants have filed against the number. **It is a
signal, not a verdict.** A cancellation is not proof of fraud, and BMS never
invents a score from these signals: Steadfast's own scoring is disabled
(`score`/`level` are always null, `reasons` always empty), and BMS displays
the raw signals separately — Steadfast's record, merchant reports, and BMS's
own order history — leaving the decision to the staff member. The check is
informational only: it never blocks order creation and never auto-retries.

## Endpoint

- **Method:** `GET`
- **Path:** `/fraud_check/score/{phone}` on the account base URL
  (default `https://portal.packzy.com/api/v1`; per-account/env override as
  documented in steadfast-booking.md).
- **Path parameter:** the canonical Bangladeshi national number
  (`01XXXXXXXXX`). BMS normalizes every accepted input form
  (`01712345678`, `8801712345678`, `+8801712345678`, with spaces, dashes or
  parentheses) via `normalizePhone()` and always sends the canonical form.

### Deprecated predecessor — do not use

The older `GET /fraud_check/{phone}` counts endpoint was scheduled to stop
returning counts on **27 September 2026** and now answers with zeros that
look like a clean record. BMS must never call it or fall back to it. (A
response with both ratios null is *unknown*, never a clean record.)

### Authentication

Server-side only, same headers as every other Steadfast call:

```
Api-Key: <account API key>
Secret-Key: <account secret key>
Accept: application/json
```

Credentials are the **selected store's** Steadfast `CourierAccount`
(encrypted at rest), resolved through `providerCredentials()` with the
provider's environment overrides (`STEADFAST_API_KEY` /
`STEADFAST_SECRET_KEY`) applied exactly as for booking. They are never sent
to the browser, never included in errors, and every retained payload is
redacted before storage.

## Response contract

Example (placeholders):

```json
{
  "phone": "01712345678",
  "delivery_ratio": 92,
  "cancellation_ratio": 7,
  "volume_band": "high",
  "volume_range": "50+",
  "delivered_count": 58,
  "cancelled_count": 5,
  "total_reports": 4,
  "fraud_categories": [
    { "code": "no_response", "count": 3 },
    { "code": "refused", "count": 1 }
  ],
  "doubtful_reports": false,
  "score": null,
  "level": null,
  "reasons": [],
  "scoring_disabled": true
}
```

| Field | Meaning | Null semantics |
|---|---|---|
| `delivery_ratio` | Whole percent of **finished** parcels delivered | **Null when nothing has finished.** Null is unknown — never display as 0% or a clean record. |
| `cancellation_ratio` | Whole percent of finished parcels cancelled | Same as above. |
| `volume_band` | Finished-parcel volume category across all merchants: `none`, `low` (1–5), `medium` (6–20), `high` (21–200), `very_high` (200+) | May be absent; display only when supplied. |
| `volume_range` | The same finished count as merchants are allowed to see it: exact below ten (`"7"`), then `"10+"`, `"25+"`, `"50+"`, `"100+"` | Privacy-limited by design — display as supplied; never reconstruct an exact count from it. |
| `delivered_count` | Exact delivered count behind the ratio | **Null unless the merchant meets Steadfast's reporting-activity threshold** (regular booking activity, e.g. parcels on 3 of the last 7 days or more than 3 approved in 24 hours). Null means "not disclosed", not zero. |
| `cancelled_count` | Exact cancelled count behind the ratio | Same threshold and semantics as `delivered_count`. |
| `total_reports` | Total merchant reports filed against the number | May exceed the sum of category counts (see below). |
| `fraud_categories` | Per-category report counts: `[{ "code", "count" }]`, e.g. `no_response`, `refused` | Older reports may have no category, so **the category sum need not equal `total_reports`** — that is expected, not an inconsistency. Categories describe what merchants reported, not confirmed findings. |
| `doubtful_reports` | Boolean flag: reports against this number are doubtful | A real boolean. `false` is an answer; never coerce to null/0. |
| `score` | Always `null` while scoring is disabled | Never display or calculate a score. |
| `level` | Always `null` while scoring is disabled | Never display a risk level. |
| `reasons` | Always `[]` while scoring is disabled | Never invent reasons. |
| `scoring_disabled` | Always `true` | The ratios, volume and reports remain separate signals. |

### Percentage rounding

`delivery_ratio` and `cancellation_ratio` are each rounded **down**
independently, so they can intentionally add up to 99%. BMS displays the
values exactly as supplied and never renormalizes them to 100.

### Partial delivery

A parcel delivered in part counts as **delivered** in Steadfast's ratios.
BMS's own history (below) uses the same definition for consistency.

## Rate limiting

Steadfast limits fraud checks per merchant according to the merchant's own
parcel activity — approximately **four checks per parcel booked on the
merchant's busiest day in the previous seven days, plus ten**. The allowance
is shared with the retired counts endpoint. Excess requests return
**HTTP 429**.

BMS therefore treats checks as expensive:

- the UI debounces a completed, valid number (320 ms, same as the customer
  lookup) and deduplicates by canonical phone + store for the form session;
- blur, re-renders and reformatting never re-call;
- a newer phone number invalidates any in-flight response (generation
  guard), so stale results can never overwrite the current number;
- **429 is never retried automatically** — the UI explains the limit and the
  user may try again later; temporary failures offer a manual Retry button;
- responses are **not persisted** — this is a read-only lookup with no
  database storage.

## BMS implementation

### Adapter and normalization

- `steadfastProvider.fraudCheck(credentials, phone)`
  (`steadfast-misc-ops.ts`): validates and canonicalizes the phone with
  `normalizePhone()` + `isValidPhone()`, then calls
  `GET /fraud_check/score/{canonical}` via the shared transport (auth
  headers, 15 s timeout, redaction).
- `parseFraudCheck()` (`steadfast-normalize.ts`): unwraps the response and
  projects the documented fields. Nulls are preserved exactly (never
  coerced to zero); `score`/`level` are forced null, `reasons` `[]`,
  `scoringDisabled` true regardless of payload; `doubtful_reports` is
  parsed as a boolean flag (`false` stays `false`);
  `fraud_categories` is validated to `{ code, count }` rows, ordered
  worst-first (descending count, stable for ties). The raw payload stays
  server-side (`raw`) and is never returned to the browser.
- `checkCourierFraud()` (`integrations/courier/service.ts`) enforces the
  `fraudCheck` capability before delegating to the adapter.

### Credentials and store resolution (server action)

`checkOrderPhoneDeliveryHistoryAction`
(`src/features/orders/server/actions.ts`) is a narrow read-only action
guarded by the standard `storeAction` guard:

- authenticated user + per-store **`orders.create`** on the parsed
  `storeId` (`targetStoreFromInput`) — the browser-supplied store is
  authorized, never blindly trusted, and one store's user cannot query
  another store's account;
- the **Steadfast provider specifically** is resolved for that store:
  `CourierAccount` by `storeId + provider = 'steadfast'`, credentials via
  `providerCredentials()` (encrypted stored values, environment override
  policy identical to booking). The store's default courier is irrelevant;
  if no active/configured Steadfast account exists for the store, the
  result is a clear `not-configured` / `not-active` state — never another
  store's credentials;
- invalid numbers are rejected before any external call;
- HTTP 429 → `rate-limited`; 401/403 → non-retryable credentials error;
  network/5xx → retryable error. Messages are BMS-curated; no headers, raw
  payloads or secrets ever reach the client. Only the projected fields
  above cross the wire.

### BMS's own history ("Our system")

Alongside Steadfast's record, the same action returns an aggregate of BMS
orders whose saved `customerPhone` **or** `customerAltPhone` exactly equals
the canonical number (exact match, indexed columns — no substring matching,
one `groupBy` query). Authorization follows the existing customer-history
precedent in order entry (`pendingOrdersForPhone`, customer order counts):
the aggregate spans our stores for a user authorized to take orders.

Status grouping (`OrderStatus`), documented here because the ratio depends
on it:

- **Delivered:** `DELIVERED`, `PARTIALLY_DELIVERED` (partial = delivered,
  matching Steadfast);
- **Cancelled:** `CANCELLED`;
- **Other terminal** (finished, in neither side): `RETURNED`, `EXCHANGED`,
  `DAMAGED`, `LOST`, `MIXED`;
- **In progress** (not finished, excluded from the denominator): everything
  else (`PENDING`, `CONFIRMED`, `PRE_ORDER`, `ON_HOLD`,
  `READY_TO_DISPATCH`, `PACKAGED`, `DISPATCHED`, `RETURN_PROCESSING`,
  `EXCHANGE_PROCESSING`, `PD_PROCESSING`, `PX_PROCESSING`,
  `PARTIALLY_EXCHANGED`).

Our delivered share = `delivered / (delivered + cancelled) × 100`. With no
delivered/cancelled orders the ratio is **null** and the UI says there is no
completed history — never 0%. The BMS figures are never merged with
Steadfast's and share no denominator with them.

### UI behaviour (order creation)

In `CustomerPanel`, beside the existing matched-customer profile (which is
unchanged and still shown), a compact "Delivery history" block appears once
a **valid number has been entered** (typed, or picked via name search) on a
**new** order (creation or new exchange order). Merely displaying an old
number — editing an existing order, exchange/prefill — never triggers the
check. The block shows even when no local customer profile exists.

- Loading: spinner + "Checking delivery history…" (non-blocking; the form
  and submit never wait).
- Steadfast section: Delivered/Cancelled percents exactly as supplied with
  a compact success/warning bar (neutral remainder; accessible text
  equivalent); volume band + range as supplied; exact counts when disclosed,
  otherwise an explicit "not disclosed" line (never zero); merchant reports
  with category counts and the doubtful flag, labelled as reports, not
  findings. Null ratios render as "no completed parcel history", not 0%.
  No score/level/reasons are ever shown or calculated.
- Our system section: total orders, delivered/cancelled/in-progress/other
  counts, and our delivered share when a finished history exists.
- Not configured / account turned off / rate-limited / temporary failure:
  short neutral lines; Retry only for temporary failures (never for 429).
- Per-session results are cached by store + canonical phone; changing the
  number or store re-checks, and stale responses are discarded.

Business rules are unaffected: order creation/validation, customer matching,
saved addresses, stock, booking, accounting and permissions behave exactly
as before. This lookup changes nothing about the order being taken.
