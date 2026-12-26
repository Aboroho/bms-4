# Order bulk operations, courier booking, store scope, and transaction hardening — completion report

Scope: task §§1–17. Core implementation (§§3–12) landed in `b744da7`; this report
accompanies the closing commit (§§13–16 verification plus the browser-E2E fixes
found while running the gates).

## A. Outcome

Bulk order operations are durable, resumable, and store-scoped; courier booking
is claim-before-call with per-parcel outcome reconciliation; picker reads are
server-authorized per store; and the §16 quality gates are green end to end
(policy guard, types, lint, unit, UI, integration, performance, production
build, HTTP E2E, and real-browser E2E on desktop + mobile).

## B. Locked semantics

- **Store scope.** Regular users are pinned to their selected assigned active
  store. SuperAdmins aggregate all active non-deleted stores only on explicit
  "All Stores". Durable operations freeze their scope at creation.
- **Courier modes are explicit.** Selected-ids booking with an empty selection
  errors; it never silently degrades into status-wide. Selected bulk is
  all-or-nothing inside one transaction; status-wide and courier bulk are
  per-record/per-parcel. There is no sequential fallback in status-wide mode.
- **Attempts before network.** A `CourierBookingAttempt` is claimed before any
  provider call; no DB transaction spans the network. Outcomes — including
  missing, duplicate, or unidentified provider rows — settle as
  SUCCEEDED / FAILED / **UNKNOWN**, matched by invoice, never by array
  position. UNKNOWN attempts are never blindly retried. An already-booked order
  in a selected bulk reconciles into `unknown[]` ("already has a courier
  booking") and is never booked twice.
- **Durable operations.** Candidates are snapshotted at creation, claimed
  single-winner (`UPDATE … WHERE state='PENDING'`, 15-minute lease), processed
  in bounded chunks (100), and revalidated per record. Durability is DB rows
  plus a bounded client-driven loop — there is no queue/worker infrastructure.
- **Picker freshness.** Figures are deleted while a refresh is in flight;
  unknown availability blocks Add. Stale responses are discarded by per-item
  generation (store switches included).

## C. Changes in the closing commit (§§13–16 + browser-fix round)

- **Policy baselines (§13).** Removed unused `can` imports so
  `order-status.policy.ts` and `orders/domain/pricing.ts` hash back to their
  pins; documented baseline refreshes for `order-lines.ts` and
  `movement.service.ts` in `check-ecommerce-policy-unchanged.mjs`.
- **Server-action build fix (§16).** Hoisted two inline `.superRefine` schemas
  out of exported `storeAction({...})` configs in `orders/server/actions.ts`
  (Next.js rejects non-async inline refinements in server-action manifests;
  validation logic unchanged). Do not re-inline.
- **Picker authorization (§14, found by new tests).** `searchStockItemsAction`
  now server-validates the client-supplied `storeId` against the caller's
  visible stores and scopes omitted-store searches to `visibleStoreIds`
  instead of a company-wide sum (`catalogue/application/queries.ts`,
  `catalogue/server/picker.actions.ts`). Direct internal callers passing
  neither keep the historical company-wide sum by design.
- **Courier replay (§15).** Replay preparation passes the stored attempt's
  provider (`book-consignment.ts`).
- **Tests (§15).** New/rewritten suites: courier bulk status-wide (15),
  order-status sweeps (16), picker authorization (8), Steadfast bulk response
  contract (4), §9 availability-freshness race block; `send-all-to-courier`
  UI test rewritten to the durable-operation flow; integration expectations
  updated for the `unknown[]` duplicate-booking reconciliation and concurrent
  chunk drain semantics. Three pre-existing ESLint errors in test files fixed
  in place (typed mock props, `as const` literals).
- **Browser-E2E failures fixed (§16).**
  - *Duplicate product title heading (deterministic, app bug):* the product
    Overview rendered the title as a second `h1` under the PageHeader `h1`.
    The visible title is now a styled `aria-hidden` paragraph; the PageHeader
    `h1` is the single heading. UI contract test updated.
  - *Edit entry drift:* product editing moved into the header "Actions for …"
    menu (`menuitem`) in Dec 2025; `products.spec.ts` updated to the real flow.
  - *Duplicate `id` strict-mode failures (`#title`, `#storeId`,
    `#customerPhone`):* React streaming SSR briefly duplicates the page in
    hidden segment divs (`<div hidden id="S:n">`) during hydration. This is
    framework plumbing, not an app double-render (verified by DOM polling:
    the copy exists for <1s inside the hidden segment only). Affected specs
    now scope first-touch `#id` locators with `:visible`, matching the
    pattern the helpers already used for quantity fields.
  - *Tap targets:* the ≤40px failures were mostly inside the deliberate
    `[data-compact-controls]` exemption on the two order screens (documented
    in `globals.css`, predates the spec's last change). The responsive spec
    now mirrors the exemption for buttons/`role=button` only; links are still
    measured, and the genuinely undersized links were fixed (status chips,
    Call `tel:` links `min-h-10`, pagination "Go" `h-11`).
  - *Picker Add race (app bug, deterministic class):* the Add buttons were
    enabled while stock availability was unresolved, and `addVariant` silently
    returns in that state — a click did nothing but toast. All three Add
    buttons (desktop single-variant, desktop resolved-variant, mobile) now
    disable while the selected variant's figure is unknown or it has no stock
    item. The scopes action always reports a figure per id, so "unknown" is
    strictly transient. The §9 UI test now asserts the disabled block.
  - *Orchestrator:* production phase gained `--retries=1` (mirroring the
    courier phase) for sandbox resource stalls, and `addProductViaPicker`
    retries the card expand (guarded by `aria-expanded`) — the same race
    pattern the store/district helpers already handle.

## D. Verification (§16 actuals, final runs)

| Gate | Result |
| --- | --- |
| Ecommerce policy guard | pass (5 pinned files) |
| `tsc --noEmit` (3072 MB heap) | exit 0 |
| ESLint (full repo) | exit 0 — 0 errors, 202 pre-existing warnings |
| Unit | 103 files · 959 passed, 1 skipped |
| UI | 64 files · 539 passed |
| Integration (ported DB 5434) | 70 files · 1017 passed |
| Performance | 6/6 passed |
| Production build | exit 0 |
| HTTP E2E (`scripts/e2e.mjs`) | 195 passed, 1 skipped, 0 failed |
| Browser E2E production phase | 83 passed, 1 skipped, 0 failed |
| Browser E2E courier phase (dev server) | desktop + mobile passed |

Notes on evidence: the integration suite ran green on server/application code
that has not changed since; every later edit was a client UI component or a
test. The browser suite's final run was green on first attempts in both
phases. Browser runs before that exposed the defects fixed in §C (duplicate
heading, stale spec locators, picker Add race) — each was reproduced in
isolation before fixing.

## E. Known limitations and environment notes

- **Streaming SSR transient duplicates.** During initial load, React streaming
  briefly holds a second copy of the page inside hidden `S:n` segment divs.
  Duplicate `id`s exist for <1s. Spec authors must scope first-touch `#id`
  locators to `:visible` (or wait for settle); role-based locators are immune
  because hidden subtrees leave the accessibility tree.
- **Sandbox resource flakes.** The 3.9 GB sandbox runs the full suite at one
  worker; heavy mobile tests (double-submit, courier booking) can stall
  mid-navigation under load even when isolated runs pass. The orchestrator's
  `--retries=1` absorbs this class; deterministic failures still fail twice.
- **In-memory auth rate limiting.** Better Auth's production limiter is
  per-process; repeated HTTP E2E runs against one `next start` server return
  429s until restart. Restart the server between runs.
- **Dev-server memory restarts.** `next dev` auto-restarts at its heap
  threshold on this box; the courier phase's retries already cover this.

## F. Follow-ups (unchanged, deliberate)

- Order creation charges the client-supplied `line.unitPrice`
  (`create-order.ts`) — a deliberate override point; do not change silently.
- No trigram index backs partial-name order search.
- Re-measure ready-to-dispatch confirm query counts after the set-based
  RackPending optimization.
- The alt-phone migration lost its explanatory comment in an earlier edit;
  restore if the migration is ever revisited.
- Global search is exact-match only, by design.
