# Responsive final report — phones, tablets, desktop, print

Scope: every screen a shop-floor user touches on a phone — orders (list,
detail, create), customers, inventory, reports, search — plus the shell,
shared components, print output and the E2E gates that keep it that way.
Method and "before" numbers: [responsive baseline](./ui-ux-responsive-baseline.md).

## 1. Shell and navigation

- The top bar carries one line on a phone: business name, plus the store
  selector, search, notifications and the avatar. The role/name block returns at
  `lg`. All header buttons are 40 px hit targets; the store selector narrows to
  132 px below `lg` so the bar fits 768 px without scrolling.
- A fixed bottom navigation (Home / Orders / Stock / Products / Menu) replaces
  the drawer-only navigation. Its height is a token —
  `--mobile-bottom-nav-height: calc(3.75rem + safe-area)` — and page padding is
  `--mobile-bottom-nav-height + --mobile-fab-clearance`, so the floating action
  button never sits on top of the last row and no page ends under the bar.
- The sidebar is desktop/tablet only; the drawer is opened from the top bar.
- Page titles are one line with a one-sentence description. The header stacks
  until `lg`: side-by-side titles and action buttons could not both fit a 768 px
  tablet beside the sidebar and pushed `/customers` and `/reports` sideways.

## 2. Orders list

One data object, two presentations, chosen by a real media query
(`min-width: 768px`) rather than a CSS-only hide, so only one exists in the DOM:

- **Phone card** — order code + copy, status, customer (tap-to-call + copy),
  COD/collected, courier status, then "details" disclosure for the rest.
- **Tablet/desktop card** — `grid-cols-2` at 768–1279, `grid-cols-4` at `xl`.
  Two columns on a tablet is what makes 12 px text possible; the old layout
  forced four dense columns from 768 px.
- The kind badge is only rendered for exceptions (exchange); a missing creator
  is omitted rather than printed as "Not recorded"; a missing consignment shows
  nothing instead of a lone dash.
- Status filter chips wrap instead of clipping the last status; the search field
  has one submit control per breakpoint (icon on phones, labelled Search above).
- Bulk selection names the action ("Select orders on this page") and only
  appears from `md` up, where a checkbox row is actually reachable.

## 3. Order detail

- Five tabs could not fit a 390 px screen without clipping after "Payment".
  Phones now get a labelled section picker ("Showing section" → Line items,
  Totals, Courier, Payment, Activity); tabs return at `sm`.
- Every status is labelled: *Order → Confirmed*, *Courier → NOT Booked*,
  *Settlement → NOT Applicable*, *Store → Main Showroom*. A colour chip alone
  was ambiguous.
- Actions are ranked: **Change status** is the full-width primary, Cancel /
  Print invoice / Edit order are secondary, destructive last in reading order.
- Money is separated: total collected vs. amount due, each with a sentence
  explaining what it means, instead of one undifferentiated row of figures.

## 4. Order create

- The stage rail is sticky under the top bar; on phones it is a progress bar
  with "Step 2 of 4 · Customer" instead of five labels in a scroller.
- A stage only turns red when it has an actual validation error. An empty item
  list is "the next thing to do", not a failure — the first paint used to show
  a red segment on an untouched form.
- Submit actions live in a fixed bottom bar above the navigation: back, Save &
  New, Create order (primary). Solid card background so the page does not show
  through while scrolling.
- Long inline affordances wrap ("Customer has no phone? Search by name") rather
  than forcing the min-content width of the page at 320 px.

## 5. Customers

- Card: name → code → status, then phone as a `tel:` link with a copy button,
  then order count and any shared-phone badge.
- The bulk bar is a single "Select customers to update" control until something
  is selected; selection itself is `md`+ only.

## 6. Inventory

- Card: product title → SKU → status and the available count in display size →
  "Stock detail and actions" disclosure → figures (`dl`) → variants (attributes,
  SKU, available) → Adjust / Transfer / Movements.
- Summary figures on a phone: first four in a 2-up grid, the rest behind "More
  stock figures"; four columns from `md`, eight from `xl`. Stock figures are
  never `10px` — that was the specific defect measured at 390 px.
- Pagination is phone-safe: previous / "Page 2 of 4" / next, with jump-to-page on
  its own row. The numbered strip plus jump box used to measure 434 px inside a
  390 px viewport and pushed the entire page sideways by 23 px.

## 7. Reports

- Phones get one card per row (label → value, muted description), a totals card
  with the primary tint, and the table only from `md`.
- `StatCard` figures step down to `text-xl` on phones and may break rather than
  overflow; `৳116,316.00` previously widened the page by 1103 px.
- The chart draws thirty bars in 358 px and prints the covered range beneath
  them; the exact date and amount stay in each bar's `title`. Thirty date labels
  held the row open at 1476 px and were the second cause of the overflow, and
  the bars themselves never rendered because a percentage height resolved
  against an auto-height column — both are fixed.
- Report navigation is a `<details>` picker on phones with 44 px rows.

## 8. Search and shared components

- Search copy rewritten for staff ("Search orders, customers, products…",
  results grouped by kind with a count), not for developers.
- `StatCard`, `PageHeader`, `CopyButton`, `Pagination`, `StatusBadge`,
  `DataTableShell`, `ErrorState` and `MobileFormActions` were all corrected at
  the component level so every screen benefits.
- Copy buttons keep a 32 px visual box but a 44 px touch target; order codes are
  `data-touch-target` links.
- No `10px`/`11px` text remains anywhere in `src` (85 files changed to
  `text-xs`); the E2E gate fails if any returns.

## 9. Print

- `@media print` hides the shell (top bar, sidebar, bottom navigation, FAB,
  toasts, `.no-print`), unclips scroll containers so a wide table prints in full,
  expands `<details>`, keeps table headers on every page, and prevents rows
  breaking across pages.
- Invoices and courier labels print on their own without navigation chrome.

## 10. Verification

Final measurements (production build, signed-in session, Bengali font injected):

| Route          | 320 px | 390 px | 768 px | 1280 px |
| -------------- | ------ | ------ | ------ | ------- |
| `/orders`      | 0 / 0  | 0 / 0  | 0 / 0  | 0 / 0   |
| `/orders/[id]` | 0 / 0  | 0 / 0  | 0 / 0  | 0 / 0   |
| `/orders/new`  | 0 / 0  | 0 / 0  | 0 / 0  | 0 / 0   |
| `/customers`   | 0 / 0  | 0 / 0  | 0 / 0  | 0 / 0   |
| `/inventory`   | 0 / 0  | 0 / 0  | 0 / 0  | 0 / 0   |
| `/reports`     | 0 / 0  | 0 / 0  | 0 / 0  | 0 / 0   |
| `/search`      | 0 / 0  | 0 / 0  | 0 / 0  | 0 / 0   |

Cells are **horizontal page overflow (px) / text below 12 px** — all zero.

Test gates:

- `npx vitest run tests/unit` — responsive/structure rules.
- `npx vitest run --config vitest.ui.config.mts` — DOM-level layout rules
  (single card implementation, section picker vs tabs, copy groups, disclosure).
- `npx playwright test tests/e2e/responsive.spec.ts` — real-browser geometry on
  the `mobile` and `desktop` projects: no page overflow, no sub-12 px text, 44 px
  touch targets, one card layout per viewport, picker vs tabs, tables inside
  scrollers, money inside its card.

## Known limits

- Dense charts (more than twelve points) print the date range once under the
  plot instead of a label per bar; a per-bar axis at thirty points truncated to
  "1…" even on a 1280 px screen.
- The `৳` glyph requires a Bengali-capable font on the device; the app requests
  `Noto Sans Bengali` / `Hind Siliguri` in the font stack but does not ship a
  webfont (no added dependency, no CDN request).
- `img` elements from the courier workflow still use plain `<img>` (Next.js
  lint warning, unchanged by this work).
