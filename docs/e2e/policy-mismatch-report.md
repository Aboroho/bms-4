# Business-policy discrepancy records — BMS-4 browser E2E audit

Format per record: **policy → observation (UI / backend / DB) → evidence → severity →
correct rule → resolution → regression test.** Authority is the most recent explicit
decision (documented rule, code comment stating intent, or the pinned policy matrix) —
never the easier implementation.

---

## D-01 — "Force Ready to dispatch" (and Force Lost / PD / PX) menu items always fail

| Field | Value |
| --- | --- |
| **Policy** | RTD-from-booking-only: an order reaches `READY_TO_DISPATCH` solely through a successful courier booking (`markLinesReadyToDispatch`). `LOST`, `PD_PROCESSING`, `PX_PROCESSING` and the other post-dispatch states are derived from line outcomes with dedicated workflows. `changeOrderStatus` accepts only `MANUAL_ORDER_STATUSES = [PENDING, CONFIRMED, PRE_ORDER, ON_HOLD, CANCELLED]` (+ the `DISPATCHED` handoff). |
| **Observation (UI)** | The detail-page status menu rendered an "Administrator override" section offering **Force Ready to dispatch** (from Confirmed), **Force Lost**, **Force PD processing**, **Force PX processing**. |
| **Observation (backend)** | Every one of those items fails when confirmed: RTD → `ValidationError "…derived from line quantities and cannot be set directly."` (`change-order-status.ts:37`); Lost/PD/PX → rejected earlier by the action's Zod enum (`changeOrderStatusSchema`). |
| **Observation (DB)** | None — the actions never commit; no rows written. |
| **Evidence** | `tests/e2e/orders/courier.spec.ts` (booking is the only path that sets order+lines to RTD); integration `orders.test.ts:421` (forced DISPATCHED → `VALIDATION`); code comment in `status-actions.tsx` stating dispatch/RTD "are never forced" while the filter re-included RTD. |
| **Severity** | Medium (UI integrity): the menu promised actions the server always refused — a guaranteed user-facing error and a false impression that an override existed. |
| **Correct rule** | The menu must mirror the backend: override targets = `isManualOrderStatus(status)` only. Workflow/derived targets are never offered. |
| **Resolution** | **Fixed in the app** (`src/features/orders/ui/components/status-actions.tsx`): `unavailable` is now filtered by `isManualOrderStatus(status)`; the RTD special-case clause was removed. No policy/matrix file changed (pinned `order-status.policy.ts` untouched). |
| **Regression test** | `tests/e2e/orders/status-invoice.spec.ts` — from Confirmed: `menuitem /^force/i` count 0, `menuitem "Ready to dispatch"` count 0, plus backend `changeOrderStatusAction(override, RTD)` must return `ok:false`. |

---

## D-02 — Unauthenticated action call collapsed into `INTERNAL`

| Field | Value |
| --- | --- |
| **Policy** | `requireUser()` redirects a missing/expired session to `/login` — same as a page load (`src/lib/auth/session.ts:104`). |
| **Observation (UI)** | A client whose session expired and that called a Server Action received `{"ok":false, code:"INTERNAL", error:"Something went wrong…"}` — no navigation, no actionable message. |
| **Observation (backend)** | `guardedAction`/`guardedNoInput`/every `toActionResult` call site caught Next's redirect error (digest `NEXT_REDIRECT;…`) and flattened it to `INTERNAL`, also logging `[unhandled action error] NEXT_REDIRECT` noise. |
| **Observation (DB)** | None (pre-handler rejection). |
| **Evidence** | E2E probe pre-fix: action POST without cookies → flight body with `code:"INTERNAL"`; log line `[unhandled action error] NEXT_REDIRECT` in the server log. |
| **Severity** | Medium (security-adjacent UX): expired sessions got a fake "server error" instead of the login redirect; also masked real internals errors behind the same code. |
| **Correct rule** | Propagate the redirect: an unauthenticated action call must answer `303 See Other` with `x-action-redirect: /login`, exactly like a page load. |
| **Resolution** | **Fixed in the app** (`src/lib/errors.ts`): `toActionResult` re-throws `NEXT_REDIRECT` digested errors before falling back to `INTERNAL` — one fix covers every guarded and unguarded action/route-handler call site. |
| **Regression test** | `tests/e2e/infra.spec.ts` → `unauthenticated action call is rejected`: raw action POST with `maxRedirects: 0` must return status `303`, `x-action-redirect` containing `/login`, and no `"code":"INTERNAL"` payload. |

---

## D-03 — Order status changes do not bump `Order.version`

| Field | Value |
| --- | --- |
| **Policy** | "Entity `version` fields support optimistic concurrency **in workflows that can be edited concurrently**" (`docs/domain-database-mapping.md`); "Workflow records use version checks for **stale concurrent edits**" (`docs/backend-architecture.md`); `orders/update` requires `expectedVersion` (`docs/api/internal-api.md`). |
| **Observation (UI)** | `status-actions.tsx` receives `version` and explicitly discards it (`void version`); `changeOrderStatusSchema` has no `expectedVersion` field. |
| **Observation (backend)** | `changeOrderStatus` re-reads the order inside the transaction and re-validates the transition matrix against live state; edit-style commands (`updateOrder`, line/payment writes) are the ones that take `expectedVersion` and CAS-bump the version. |
| **Observation (DB)** | E2E: Pending → Confirmed → On hold → Confirmed leaves `Order.version = 1` throughout while `OrderStatusHistory` records every move. |
| **Evidence** | `use-order-submission.ts` sends `expectedVersion` only for edits; line-status changes take their own `expectedVersion` guard (`change-order-status.ts:279`); no test asserts a version bump on status moves. |
| **Severity** | Informational (design decision, previously undocumented — looked like a gap). |
| **Correct rule** | `Order.version` is the **document-edit revision**. Status moves and money-record changes are protected by in-transaction re-read + re-validation (no stale write is possible), so they deliberately neither consume nor bump the edit version. `recalculateOrderFinancials` updates only the derived settlement status. |
| **Resolution** | **Classified intentional** and documented: explanatory comment added at the `void version` site. Not changed — bumping would invalidate open edit forms for no integrity gain and would contradict the explicit code decision. |
| **Regression test** | `tests/e2e/orders/status-invoice.spec.ts`: after the Confirmed transition, `Order.version` must still be `1` (locks the decision in both directions — neither silent bump nor silent drop). |

---

## D-04 — Demo courier provider unavailable in production builds

| Field | Value |
| --- | --- |
| **Policy** | `isCourierDemoAllowed()` = `NODE_ENV === 'development'` — "the provider is never offered when NODE_ENV is production, whatever the database says" (`src/integrations/courier/demo.ts`, deliberate security gate). Separate standing rule: routine CI must use demo/deterministic adapters, never live providers. |
| **Observation (UI/DB)** | On a production build the courier card shows "No courier is configured" even with an active demo `CourierAccount` row; booking is impossible. |
| **Evidence** | `NODE_ENV` is inlined at build time — restarting `next start` with `NODE_ENV=development` does not flip the gate (verified: still hidden). |
| **Severity** | Informational (environment constraint, by design). |
| **Correct rule** | The production gate stays. Demo-adapter coverage runs on a development-mode server. |
| **Resolution** | **No app change** (weakening a security gate to make tests pass is forbidden). Resolved environmentally: `scripts/e2e-browser.mjs` runs a **two-phase suite** — production phase for everything except `@courier`, then `next dev` (heap-capped) for `@courier` only, with a `.next/.e2e-dev-phase` marker forcing a production rebuild on the next run. |
| **Regression test** | `tests/e2e/orders/courier.spec.ts` (`@courier`) — booking, consignment, RTD derivation; orchestrator exit code covers both phases. |

---

## D-05 — An impossible dispatch asked for the rack-out confirmation first

| Field | Value |
| --- | --- |
| **Policy** | Dispatch is the physical courier handover: it requires a live booking *and* an explicit acknowledgement that dispatching a Ready-to-dispatch order creates pending rack-out work (`RACK_OUT_CONFIRMATION_REQUIRED`). |
| **Observation (backend)** | `dispatchOrderTx` checked the acknowledgement **before** the courier preconditions, so an order whose booking was cancelled answered `RACK_OUT_CONFIRMATION_REQUIRED` instead of `COURIER_NOT_BOOKED`. |
| **Observation (UI)** | Not user-visible in the happy path (the dispatch control is unavailable without a booking), which is why only the API-level integration test caught it. |
| **Evidence** | Integration `orders.test.ts` → "refuses dispatch order-level when the courier was never booked or the booking was cancelled": a cancelled booking returned the confirmation error, hiding the real blocker. |
| **Severity** | Low (wrong error precedence): an operator confirming the warning would only then be told the booking was gone. |
| **Correct rule** | Report the substantive precondition (no live booking) first; ask for the rack-out acknowledgement only when the handover is otherwise possible. |
| **Resolution** | **Fixed in the app** (`src/features/orders/application/commands/dispatch-order.ts`): the two courier checks now precede the confirmation guard. Policy, status matrix and refusal behaviour are unchanged — an unconfirmed dispatch still refuses. |
| **Regression test** | `tests/integration/orders.test.ts` (cancelled-booking case → `COURIER_NOT_BOOKED`); `tests/integration/dispatch-policy.test.ts` still asserts `RACK_OUT_CONFIRMATION_REQUIRED` for a live booking without confirmation. |

---

## D-06 — Inventory summary cards pushed the document sideways at 1280px

| Field | Value |
| --- | --- |
| **Policy** | Documented layout rule in `tests/e2e/viewport.spec.ts`: tables may scroll inside their own container, **the document must not scroll horizontally** at either audited viewport. |
| **Observation (UI)** | At 1280px `/inventory` scrolled horizontally (document `scrollWidth` 1315 vs 1280) as soon as the inventory value grew to a realistic figure. |
| **Observation (DB)** | Data-dependent: the eight summary cards share one row from `lg` up; a longer money value (e.g. `৳1,234,567.00`) could not wrap, so it widened the KPI grid and the shell. |
| **Evidence** | E2E `viewport.spec.ts` → `no page scrolls horizontally at this viewport` (`/inventory overflows horizontally at 1280px`); DOM measurement in the browser: the summary `<p>` had `scrollWidth` 160 in a 113px card, propagating 1031 → 1315 up the tree. The mobile project never saw it because the grid reflows to 2 columns. |
| **Severity** | Medium (layout): a page-wide horizontal scrollbar on a laptop width, hiding the right-hand columns of the very table the user came for. |
| **Correct rule** | Summary values must wrap inside their card; the document stays fixed to the viewport. |
| **Resolution** | **Fixed in the app** (`src/app/(dashboard)/inventory/page.tsx`): the card gets `min-w-0` and the value `break-words`, so a long figure wraps inside its own card. |
| **Regression test** | `tests/e2e/viewport.spec.ts` (desktop project, all nine shell pages). |

---

## Integration battery — harness and stale-expectation findings

Running `npm run test:integration` against the disposable database surfaced issues the
browser suite could not reach. Each is recorded here because resolving a discrepancy
means the suite must actually run:

| ID | Finding | Class | Resolution |
| --- | --- | --- | --- |
| I-01 | **11 of 19 integration files never loaded**: `vitest.integration.config.ts` had no React plugin, and shared feature barrels (e.g. `@/features/orders/shared`) legitimately re-export `ui/*.tsx`. Vite's import analysis rejected the JSX (`jsx: preserve`). The suite reported `no tests` for those files, so nothing in them had ever run here. | Harness defect | **Fixed** (`vitest.integration.config.ts`): added `plugins: [react()]`, the same rationale already documented in `vitest.config.ts` and `vitest.ui.mts`. 19/19 files now execute. |
| I-02 | Dispatch expectations predated the rack-out acknowledgement: ~73 tests called `markOrderDispatched`/`bulkChangeStatus`/`changeOrderStatus(DISPATCHED)` on a Ready-to-dispatch order without `confirmRackOutWarning`, so they failed with `RACK_OUT_CONFIRMATION_REQUIRED`. | Stale expectation | **Tests corrected** to pass the confirmation exactly as the UI does; the refusal path keeps its own test. No policy change. |
| I-03 | A Ready Parcel test racked in 10 of 50 units and expected packaging to succeed. The policy blocks the pick while any rack task is pending (`pendingIn > 0`), which is deliberate. | Stale fixture | **Fixture corrected** to rack the whole seeded quantity and assert `pendingIn/pendingOut = 0`. |
| I-04 | Order-profit expectations encoded the retired "money counts only after delivery" model. The shared snapshot (documented in `domain/profit.ts`) counts the recorded collection immediately and realises cost per delivered quantity; the customer-billed delivery charge is never deducted. | Stale expectation | **Tests corrected** to the documented formula (in flight: collected 1060, cost 0; delivered: 1060 − 600 = 460). |
| I-05 | Payment tests expected an `isActive` field on the association projection (now `isIncluded` only), and compared a 2-dp money string with a raw decimal (`'1060'` vs `'1060.00'`). | Stale expectation | **Tests corrected**; the money comparison is numeric. |
| I-06 | An `ACCOUNTED` courier payment was created without an accounting batch, violating the checked-in constraint `CourierPayment_accounted_requires_batch_check`. | Stale fixture | **Fixture corrected** to create the batch the constraint requires. |
| I-07 | The `matching=MATCHED` fixture assumed the demo statement has no unplaceable references; it carries three, so the batch legitimately lands in "Has unmatched". Note: `unmatched` also includes money that could not be allocated, so a batch can appear in both filters — recorded as a modelling observation, no behaviour changed. | Stale expectation + observation | **Test corrected** with the rule spelled out; the overlapping-filter semantics are documented here rather than silently changed. |

---

## Determinism of the documented command

The single documented local command (`node scripts/e2e-browser.mjs`, i.e.
`npm run test:e2e:browser`) now runs **one Playwright worker per phase**. With two
Chromium workers alongside the embedded database and the Next server, the machine
oversubscribed: pages missed their UI waits (the product picker's async result list, a
`next dev` reload) and the run reported timeouts that were scheduler noise rather than
product defects. The courier phase additionally runs on `next dev`, where compiling the
order route makes reloads slow, so that phase gets a longer per-test budget. No assertion
was relaxed — only the scheduling and the waiting budget.

Related helper hardening, all test-side, none weakening an assertion:

- `addProductViaPicker` now scopes the click to the card that carries the searched SKU
  and then proves the order line exists. A page-level "first Add" can still belong to
  the previous, unfiltered result list, which added the wrong product and made the line
  assertion fail confusingly.
- The order form renders its desktop table and its mobile cards in the same tree, so the
  `Quantity for <sku>` input exists twice; visibility filtering selects the active one.
- The double-submit spec fires both clicks without waiting for the navigation they
  trigger (waiting deadlocked the mobile action bar) and reports the URL and page text if
  the form never navigates.

---

## Summary

| ID | Class | Status |
| --- | --- | --- |
| D-01 | UI bug (menu contradicted backend + its own comment) | **Fixed** — `status-actions.tsx` |
| D-02 | Backend/UX bug (redirect swallowed) | **Fixed** — `errors.ts` |
| D-03 | Intentional design (undocumented) | **Documented** — comment + regression assert |
| D-04 | Intentional security gate | **Environment accommodation** — two-phase orchestrator |
| D-05 | Backend bug (wrong error precedence on dispatch) | **Fixed** — `dispatch-order.ts` |
| D-06 | Layout bug (document overflow at 1280px) | **Fixed** — `inventory/page.tsx` |
| I-01 | Harness defect (11 integration files never ran) | **Fixed** — `vitest.integration.config.ts` |
| I-02…I-07 | Stale integration fixtures/expectations | **Tests corrected** to the documented rules |

No failing assertion was weakened: every finding was resolved by changing the application
or by recording an explicit, evidenced decision. Pinned policy files
(`order-status.policy.ts`, `order-lines.ts`, `pricing.ts`, `movement.service.ts`) were
not modified.
