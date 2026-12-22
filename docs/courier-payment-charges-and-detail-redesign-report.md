# Courier Payment — Steadfast charge mapping fix & payment detail redesign

Branch `arena/fd86352e-bms-4`. Date 2026-12-19.

## 1. Bug fixed — Steadfast charges were mapped to the wrong fields

**Before:** the adapter took the delivery charge from `due_bills` and the COD charge from
`charges`, and used `paid_bills` as a bill count — so a payment with `due_bills: 6000,
charges: 700` displayed a ৳6,000 delivery charge and a ৳700 COD charge.

**Fix** — `src/integrations/courier/steadfast-payment-ops.ts` (one helper used by both the
list and the detail path):

| Payment figure | Now read from (in order) | Never |
| --- | --- | --- |
| Delivery charge | `delivery_charge` → `payment.delivery_charge` → `amounts`/`charges`/`settlement` → legacy `due_bills` fallback | — |
| COD charge | `cod_charge` → `payment.cod_charge` → `amounts`/`charges`/`settlement` → legacy `charges` fallback | — |
| Bill count | `paid_bills` (integer-guarded) | `due_bills` (never a count) |

The explicit key always wins, so a body carrying `delivery_charge` (the modern shape) no
longer produces a bogus delivery charge from `due_bills`.

## 2. Fixture

`tests/fixtures/steadfast-payment-response.json` — a stored Steadfast payment-detail
response in the real envelope shape (`payment`, `amounts`, `charges`, `settlement`,
`is_active`), with invoice `MXD-9H0-8T` / consignment `330671648`. Expected normalized
values: `totalCollected 74570.00`, `amount 68790.00`, `deliveryCharge 5085.00`,
`codCharge 695.00`, `dueBills null`, `paidBills 0`, `totalOrderCount 1`, `method Bank`,
`status paid`.

## 3. Tests added

- **Unit** — `tests/unit/courier-adapter.test.ts` (22 → **23** passing): asserts the new
  fixture normalizes correctly and that explicit `delivery_charge`/`cod_charge` win over
  `due_bills`/`charges`.
- **Integration** — `tests/integration/courier-payment-steadfast-charges.test.ts` (**3**
  passing), a regression test over import → persistence → source labels → resync:
  1. `validatePaymentSnapshot` accepts the normalized snapshot (`paymentId` = `33988829`);
  2. import persists `apiTotalCollected/apiTotalReceived/deliveryCharge/codCharge`,
     `metadata.paymentLevelSources.* = PAYMENT_API`, `dueBills null`, `paidBills 0`,
     `totalOrderCount 1`, and `getCourierPayment` projects every figure with
     `.amount`, `.source`, `.sourceLabel = "Courier payment API"`, plus
     `financialSummary.ordersCollected/ordersReceived` and the matched/unmatched counts;
  3. resync applies new charges (`due_bills 6000, charges 700` → `6000.00`/`700.00`),
     keeps them as `CARRIED_FORWARD` with the courier's own wording when the keys disappear
     from a later response, and preserves an explicit `0` as `PAYMENT_API`.

## 4. Detail page redesign — `/courier-payment/[id]`

New shared component `src/features/payments/ui/components/payment-summary-panel.tsx`
(server components; only the disclosure wrapper is a client component) plus a rewritten
`src/app/(dashboard)/courier-payment/[id]/page.tsx`.

| Requirement | Implementation |
| --- | --- |
| **(A)** compact header | Single `PageHeader` (`pb-2`, no breadcrumb row): title + payment ID badge on one line, `Status · method · date` summary line, `Verify`/`Resync`/`⋯` actions on the right. |
| **(B)** consolidated summary of the four payment-level figures | `PaymentSummarySection` renders Total received / Collected for this payment / Payment-level courier charge / Payment-level courier COD charge with value, hint, per-figure source, and a shared “Where each figure comes from” source list. An unreported figure renders **“Not reported by the courier”** — never `৳0.00`. |
| **(C)** small order-level comparison | `PaymentSummarySection`’s comparison table (Orders / Courier / Difference with “Courier higher”/“Orders higher”), plus the compact `ConsignmentCountCard` (Total reported · Matched + included · Removed · Unmatched) with the reconciliation note. |
| **(D)** collapsible “More payment details” | `PaymentDetailsDisclosure` (Radix `Collapsible`) holding the payment-level charge breakdown, the source list, and the difference note — it replaces the always-open, full-width duplicated source table. Closed by default, so E2E never has to open it to see the four figures. |
| **(E)** compact consignment indicators + all warnings | `ConsignmentCountCard` chips; the `paymentWarnings` alerts (aria-label “Payment warnings”) are still rendered above the summary for both payments. |
| Three order sections | `PaymentOrdersTable` (matched), `RemovedOrdersTable` (Removed tab keeps the history with `payment-batch membership kept`), and the unmatched table. Each keeps a compact consignment card. |
| No enormous single component | Summary/comparison/consignment/disclosure live in `payment-summary-panel.tsx`; order sections and the reconciliation card stay in `page.tsx`. |

### Responsive behaviour

- **Desktop (`md+`)** — real tables for matched, removed and unmatched orders. Headers wrap
  (`whitespace-normal`, `px-2.5`) and cells are tightened so every column, action button and
  the `≥৳5,780.00` incomplete-receipt total fit without horizontal scrolling.
- **Mobile (`<md`)** — the tables are replaced by stacked cards (`grid-cols-2` label/value
  pairs) with native `<details>` rows that expand to the full money breakdown; nothing is
  horizontally scrollable and the expandable rows stay in the DOM so tests can assert them.

## 5. Verification (all green)

| Check | Result |
| --- | --- |
| `npx tsc --noEmit` | **0 errors** |
| `npx eslint` (repo) | **0 errors, 9 warnings** — all pre-existing (`scripts/responsive-audit.mjs`, `accounting-batches/commands.ts`, four inventory `<img>` warnings); no warning in any changed file |
| Unit suite (`tests/unit`) | **480 passed / 1 skipped** (baseline 479, +1 new) |
| UI suite (`vitest.ui.config.mts`) | **148 passed** (baseline unchanged) |
| Integration suite (`vitest.integration.config.ts`) | **469 passed** (baseline 466, +3 new) |
| Page source-string tests | **25 passed** (route 7, order-view 9, import-only 9) |
| `npx next build` | **success** (50/50 static pages) |
| Playwright detail-page checks | **51/51** at 1440×900 and 390×844, 16 screenshots, **0** page runtime errors |
| Horizontal overflow | document `scrollWidth == clientWidth` at both widths; every desktop table `clientWidth == scrollWidth` (matched **1130**, removed **1130**, unmatched **1082**); mobile unmatched/matched card stacks: **0** scroll width |

## 6. Files changed

- `src/integrations/courier/steadfast-payment-ops.ts` — charge key mapping (fixed).
- `src/app/(dashboard)/courier-payment/[id]/page.tsx` — redesigned detail page.
- `src/features/payments/ui/components/payment-summary-panel.tsx` — **new** summary,
  comparison, consignment and disclosure components.
- `tests/unit/courier-adapter.test.ts` — new mapping unit test.
- `tests/fixtures/steadfast-payment-response.json` — **new** stored response fixture.
- `tests/integration/courier-payment-steadfast-charges.test.ts` — **new** regression test.

## 7. Notes

- A live Steadfast lookup cannot succeed from this environment (no outbound access to
  `api.steadfastbd.com`), so an E2E-seeded payment imports as **UNVERIFIED** with
  `verificationError` “Could not fetch a complete payment detail. Verify it again when the
  courier API is available.” The detail page still renders every figure from the stored
  snapshot, and the warning is shown — no figure silently disappears.
- `Manual · provisional` appears when a manual delivery charge exists; a courier value
  replaces it on the next sync (`payment-reconciliation.ts`).
- “Collected for this payment” is the courier statement’s collected total
  (`apiTotalCollected`); the four summary figures are never summed — an unreported figure
  stays “Not reported by the courier”.
