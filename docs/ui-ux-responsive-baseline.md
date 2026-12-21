# Responsive baseline — how the app was measured

Written before the responsive pass, and kept afterwards as the reference for
what "measured" means here. Numbers in this file are geometry read from a real
browser with a signed-in session, not impressions from a screenshot.

## Viewports

| Name    | Size      | Emulation                                   | What it stands for          |
| ------- | --------- | ------------------------------------------- | --------------------------- |
| `small` | 320 × 568 | mobile, touch, DPR 2                        | iPhone SE (1st gen), narrow Android |
| `mobile`| 390 × 844 | mobile, touch, DPR 2                        | iPhone 13/14, Pixel        |
| `tablet`| 768 × 1024| touch, DPR 1                                | iPad portrait, common Android tablet |
| `desktop`| 1280 × 800| mouse, DPR 1                                | Office laptop              |

Routes measured: `/orders`, `/orders/[id]`, `/orders/new`, `/customers`,
`/inventory`, `/reports`, `/search`, plus the login page.

## The three numbers that matter

A page can look fine in a screenshot and still be unusable with a thumb. Each
route is scored on:

1. **Horizontal page overflow** — `documentElement.scrollWidth - clientWidth`.
   Any value above ~1 px is a bug: the fixed top bar and bottom navigation then
   scroll with the content on iOS, and the whole layout feels broken. Measured
   *after* the viewport meta has already stretched `innerWidth` to cover the
   overflow, so a negative result is impossible and a positive one is real.
2. **Text below 12 px** — leaf text nodes whose computed `font-size` is under
   `12px`, excluding hidden nodes. Stock counts, prices and statuses below 12 px
   are unreadable on a phone regardless of contrast.
3. **Touch targets under 40 px** — `button`/`a` boxes whose short side is below
   40 px, excluding `.sr-only` affordances and the skip link.

Two supporting checks: elements that *spill* out of a non-scrolling parent
(`scrollWidth > clientWidth` with `overflow-x: visible`), and whether wide
tables live inside a scroll container.

## Why the naive checks fail

- `getBoundingClientRect().right > innerWidth` finds nothing once a child has
  already widened the layout viewport: the mobile viewport meta scales
  `innerWidth` up to the overflow, so every child "fits" again. The reliable
  method is to hide subtrees one at a time and watch `documentElement.scrollWidth`
  fall back to the device width.
- Screenshot-only review misses 11 px text (it looks merely small) and 32 px
  icon buttons (they look deliberate). Both are measured directly.
- On a 390 px screen the `৳` glyph renders as tofu in headless Chromium because
  no Bengali font is installed. That is an artifact of the test machine, not of
  the app; the harness injects a Bengali `@font-face` before measuring so the
  captured numbers reflect real text widths.

## Harness

`tests/e2e/responsive.spec.ts` is the durable version of the measurement:
the same three rules plus "one card layout per viewport", "section picker on
phones, tabs on wide screens", and "no table outside a scroller". It runs under
both the `mobile` and `desktop` Playwright projects, so a regression fails a
test instead of waiting for someone to open the app on a phone.

```bash
E2E_BASE=http://127.0.0.1:3000 npx playwright test tests/e2e/responsive.spec.ts
```

The ad-hoc audit script used while designing the fixes lives outside the
repository (`/tmp/audit2.cjs`); it additionally walks all four viewports and
writes a PNG per route for visual review.

## Baseline findings (before the pass)

| Route              | Finding |
| ------------------ | ------- |
| `/orders`          | Dense four-column card from 768 px up; 11 px labels; 16→32 px copy buttons; a second card implementation for phones with duplicated markup |
| `/orders/[id]`     | Five tabs squeezed into a horizontal scroller on phones, clipped after "Payment" |
| `/orders/new`      | Non-sticky submit area; stage rail with 11 px hints; no indication of which section is active |
| `/customers`       | Phone number as plain text (no `tel:`, no copy); bulk bar taking a full row even with nothing selected |
| `/inventory`       | 434 px pagination nav inside a 390 px viewport (23 px page overflow); 10 px stock captions (`Available`, `Out of stock`); price and stock in one dense row |
| `/reports`         | Wide table only; totals in a 4-up grid that could not hold `৳116,316.00`; chart axis labels held the row open at 1476 px |
| `/search`          | Copy written for developers ("query", "matches") rather than for staff |
| All routes         | `10px`/`11px` text in 85 components; 36 px header buttons; print output carried the app chrome |
