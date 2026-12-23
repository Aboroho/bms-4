# Printing system audit and refactor

- **Date:** 2026-12-19 (UTC)
- **Branch:** `arena/fd86352e-bms-4`
- **Scope:** every printable artefact of the POS — thermal receipt, A4/Letter invoice, courier label (single and bulk), price tags — from stored configuration through preview to the physical print job.
- **Not changed:** order/payment/stock calculations, stored order data, courier booking, order statuses, accounting.

## 1. What existed before

| Path | Behaviour found |
| --- | --- |
| `pos.invoice_settings` (`invoice-settings.schema.ts`) | One flat object for receipt **and** label **and** A4 invoice. One invalid field reset the whole object to defaults, which silently threw away the other documents' settings. |
| `pos.price_tag_settings` (`price-tag-settings.schema.ts`) | Separate schema, but the print client ignored `pageOrientation`, `labelsPerColumn` and `labelGapMm`. |
| `/settings/invoice`, `/settings/price-tags` | Two forms, two save actions, two reset actions, no preview at all. (The price-tag settings later moved to `/catalogue/price-tags/setting`, with `/settings/price-tags` redirecting; the courier label gained booking/printing dates and integer money columns.) |
| `courier-invoice-label.tsx` | Courier geometry hardcoded; label built from `settings` plus fixed millimetres; layout measured in component effects. |
| `courier-invoice-bulk-print-dialog.tsx` | Printed the **dialog itself** with `window.print()`: `visibility:hidden` on screen content, `break-after: page` per label, 6 labels staged every 80 ms, batch loads strictly sequential (25 orders = 25 round trips), `window.print()` fired on a timer. |
| `price-tags-client.tsx` | Built a second HTML document by string concatenation, opened it with `window.open`, waited 400 ms, then `win.print()`. Preview and print were two different renderers. |
| `invoice-print-view` / `courier-label-print-view` | Printed the app page itself (`window.print()`), inheriting the global print stylesheet. |
| `globals.css` | `@page { margin: 12mm }`, `thead { display: table-header-group }`, `tr, article { break-inside: avoid }` — applied to label documents too. |
| Tests | `courier-label-layout.test.ts` (settings defaults), one UI test for the bulk selection list. No test rendered a document. |

Console/DOM audit of the print paths (`window.print`, `window.open` documents, `@media print`, `@page`) is summed up by one sentence: **the preview, the print route and the bulk dialog each built their own version of “the label”, and only one of them was the thing that actually printed.**

## 2. Bulk courier distortion — root cause and fix

Reproduced with 1, 3, 25 (one batch), 60 (three batches), continuation pages and long recipient data. The distortion was not a font or scaling bug in the label markup; it came from **where** the markup was printed:

1. `window.print()` printed the application document, not the labels.
2. The labels lived inside a Radix `DialogContent`, which is a portal with `translate(-50%, -50%)` and an open/close transform. A transformed ancestor becomes the containing block for fixed/absolute descendants and the print engine rasterises it at its on-screen size, so millimetre geometry, page breaks and cycled label sizes all drifted.
3. The same dialog is `overflow-y: auto` with `max-h-[92vh]`: the print engine clipped the label list at the scroll container instead of paginating it.
4. The visible app was hidden with `visibility: hidden`; nodes that are hidden are not laid out, so barcodes and text measured as empty and could print blank or misaligned.
5. Each label ended with `break-after: page`, which produces a **trailing blank page** after the last label.
6. Labels were staged six at a time (80 ms) and printing was triggered after a fixed delay, so a large batch could print while labels were still missing — a partial batch with no warning.
7. Batch data was fetched one request after another (25 sequential server round trips) and every label ran its own layout effect.

**Fix.** Printing no longer prints the app. `printDocument()` builds a throw-away same-origin iframe that contains *only* the printable document, writes its own `@page` rule and base resets, renders the shared React document with `flushSync`, waits for fonts, images and a double animation frame, and only then calls `print()` on that document. The dialog, its transform, its scroll container and the app shell are never part of the print tree. The bulk dialog now renders one preview of the prepared pages and prints `CourierLabelSheet` with **every** label page; there is no `visibility` trick, no per-label effect, no `break-after`.

Verified in Chromium (see §10): 25 labels print as **25 pages of exactly 100 × 50 mm**, a continuation label prints as 2 pages of 100 × 50 mm, and the generated PDFs contain the same page count and media box — no blank or trailing page, no overlap, order preserved.

## 3. Unified printing workspace

`/settings/printing?document=<id>` (`src/app/(dashboard)/settings/printing/page.tsx`, permission `pos.settings`):

- **Selector**: tabs for Thermal invoice · Normal invoice · Courier label · Price tag, with a per-document “unsaved changes” dot. Switching writes the `?document=` query without a reload.
- **Only that document's controls** are rendered; every panel is a set of collapsible groups (Page, Typography, Header, Title/Customer, Items, Totals, Barcode, Footer as applicable).
- **Live preview** on the right (`xl:sticky`), scaled to the container but measured in real millimetres; page size and zoom are captioned; multi-page and multi-label documents show every page.
- **Save / Discard / Reset this document** with an explicit unsaved badge. Save sends one document only; Reset returns that document to defaults in the draft (nothing is written until Save).
- **Print test page** prints the current draft through the same renderer.
- **Test data** card below the preview: editable, never persisted.

Old routes `/settings/invoice` and `/settings/price-tags` redirect to the new workspace (`?document=thermal-invoice`, `?document=price-tag`), and every settings tab bar and the navigation entry point at `/settings/printing`. `invoices.print` / `pos.settings` permissions, the `AppSetting` storage model and the audit trail are unchanged; **no migration was added**.

## 4. Per-document configuration

`src/features/pos/schemas/printing-settings.schema.ts` stores four independently parsed documents under one key, `pos.printing_settings`:

```
{ thermalInvoice, normalInvoice, courierLabel, priceTag }
```

Each document has its own Zod schema with physical limits and cross-field guards; documents never share a flat bag. Every save/reset is a read → merge one document → upsert, so no document can overwrite another.

| Document | Highlights |
| --- | --- |
| Thermal invoice | paper width, content column, margins, section/row spacing, dividers, fonts (family/size/weight/line-height), colours, header/title/table/totals/footer styling, per-field visibility and editable labels for every money line. |
| Normal invoice | A4/Letter, portrait/landscape, margins, content width %, typography, header note, title block, customer block (name/phone/alt phone/address), sale details (cashier/order status/payment status), item table (index, SKU, variant, qty, unit price, discount, line total), totals, footer; table header repeats on every page and rows are not split when `avoidRowSplit` is on. |
| Courier label | physical width/height, safe margin, border, typography, brand, order code, recipient name/phone/address, courier, consignment, COD/prepaid, items, page indicator (fraction or “Page n of m”), barcode position/height/margin/quiet zone/value, header share, section spacing. Schema refuses a side barcode narrower than 25 mm, a quiet zone under 2 mm, bar height under 6 mm, or a label whose margins leave no printable area. |
| Price tag | label size, margins, border, typography, alignment, SKU/product/variant/price/barcode(+number) with individual sizes and visibility, sheet or roll, page size/orientation, labels per row/column, gaps, sheet margins. Sheet mode rejects a layout that cannot fit the page. |

Fonts are a curated set of local stacks (`Arial/Helvetica`, system UI, Georgia/Times, Courier, Arial Narrow) — no webfont is ever awaited, so a print cannot fall back mid-job.

`pos.invoice_settings` and `pos.price_tag_settings` are still read once through `printingSettingsFromLegacy()`: legacy values (paper width, content width, margins, fonts, business identity, logo, footer text, label dimensions, sheet layout) become the defaults of the matching document. Invalid legacy values fall back per field instead of throwing, and the legacy rows are never rewritten.

## 5. Shared renderers

`src/features/pos/ui/components/print-documents/`:

- `thermal-invoice-document.tsx`, `normal-invoice-document.tsx`, `courier-label-document.tsx`, `price-tag-document.tsx` — the only document renderers.
- `document-kit.tsx` (`PrintDocumentRoot`, `PrintLogo`, `PrintDivider`), `invoice-totals.ts` (one money-row builder fed by the order view model — calculations are untouched, only their presentation), `barcodes.ts` (Code 128 and EAN-13 artwork, memoised).
- `domain/courier-label-layout.ts` now takes a geometry options object instead of hardcoded millimetres.

The workspace preview, the print routes, the bulk dialog and the price-tag screen all render these components. There is no second template anywhere: `print-tags` no longer builds HTML strings, and the courier sheet used by the dialog is the same `CourierLabelSheet` used by the single-order route.

`printPageCss()` is the single place that emits `@page`; `PRINT_BREAK_CSS` uses `break-before` on `.print-page + .print-page` so the last page can never create a trailing blank sheet.

## 6. Dynamic sample data

- **Invoices** (`sample-invoice-editor.tsx`): number, customer name/phone/alt phone/address/district, cashier, in-store toggle, delivery, order discount, paid/collected/refunded, multiline footer message and note, add/remove line items with SKU, variant, quantity, price and line discount. “Load long-value sample” swaps in twelve hostile items, long names, a long address and a multiline note.
- **Courier** (`sample-courier-editor.tsx`): a list of orders (add/remove) each with brand, code, recipient, phone, address, courier, consignment, COD and its own items (add/remove); defaults already include a long name/address and many SKUs, and preparation flags what does not fit.
- **Price tags** (`sample-price-tag-editor.tsx`): products with SKU, name, variant, price, barcode and copy count, add/remove; the sheet paginates as labels are added.

Samples never leave component state, update the preview instantly, and reset to the defaults.

## 7. Print readiness and performance

- Readiness = all data loaded **and** every label prepared (pages computed, barcode artwork built, no unresolved error). Print buttons are disabled until then; failures are shown and printing is blocked, so a batch is never printed partially.
- `useCourierLabelPreparation()` prepares labels in chunks of 20 with `setTimeout(0)` between chunks: the UI stays responsive, progress is shown (“x/y labels prepared…”) and `ready` is derived from completed work, not from a delay.
- Batch data loads three batches of 25 concurrently, results are stored by batch index (order preserved) and a single failure discards the whole job with a message.
- Barcode artwork is cached by value (Code 128) and by value+size (EAN-13); geometry is computed once per settings object; the preview renders at most 24 labels/pages while the print document always contains every one.
- Thermal receipts print at their content height (measured after layout), so no blank second sheet.

## 8. Bugs found and fixed during the verification

| Symptom | Cause | Fix |
| --- | --- | --- |
| Bulk labels distorted, clipped, trailing blank page | Printing the dialog (transform + scroll container + `visibility:hidden` + `break-after`) | Dedicated print iframe document |
| Thermal receipt printed on Letter paper | Chromium ignores `@page { size: 80mm auto }` and falls back to the default paper | Page height measured from the rendered receipt (`thermalPrintPageCss`) |
| Price tags had no page size | `printPageCss('price-tag')` emitted `size: 210mm 297` (no unit on the height) | Emit `${height}mm` |
| Barcode scannability check never failed | jsbarcode writes `width="266px"`; `Number("266px")` is `NaN`, so every barcode was treated as one module | Read the viewBox/module count |
| Settings save could silently replace a document with defaults | Command re-parsed with the lenient read parser | Strict parse + `ValidationError` with field errors |
| Default courier label warned “may be clipped” for a normal address | 52 % header share is too small for a side barcode | Default header share 60 %, clearer warning text |
| Clearing a number field jumped to the minimum | Controlled input forced `min` on empty input | Local draft value in `NumberControl` |
| Resetting a document could mutate the shared defaults | `defaultPrintDocumentSettings` returned the module-level object | Returns a fresh copy |

## 9. Files

**Added** — `domain/print-documents.ts`; `schemas/printing-settings.schema.ts`; `application/queries.ts` and `application/commands.ts`; `app/(dashboard)/settings/printing/page.tsx`; `ui/components/print-documents/*` (renderers, barcodes, totals, kit); `ui/components/printing/*` (workspace, four panels, three sample editors, controls, preview frame, print document); `ui/components/courier-label-print-view.tsx`.

**Removed** — `schemas/invoice-settings.schema.ts`, `schemas/price-tag-settings.schema.ts`, `ui/components/invoice-settings-form.tsx`, `price-tag-settings-form.tsx`, `invoice-templates.tsx`, `courier-invoice-label.tsx`.

**Rewritten** — `server/actions.ts` (one action per operation for all four documents, `pos.settings`, `guardedAction`), `price-tags-client.tsx`, `courier-invoice-bulk-print-dialog.tsx`, `invoice-print-view.tsx`, the two print routes, `orders/page.tsx`, `price-tags/page.tsx`, `shared.ts`.

## 10. Verification actually executed

| Check | Command | Result |
| --- | --- | --- |
| Types | `npx tsc --noEmit` | passed, no output |
| Lint | `npx eslint . --ext .ts,.tsx` | **0 errors, 9 warnings** (pre-existing `<img>` and unused-variable warnings) |
| Unit | `npx vitest run` | **66 files passed, 1 skipped — 475 passed, 1 skipped** |
| UI | `npx vitest run --config vitest.ui.config.mts` | **31 files, 143 tests passed** |
| Integration | `npx vitest run --config vitest.integration.config.ts` | **25 files, 466 tests passed** (against `bms_integration_test` on port 5434) |
| Build | `npx next build` | compiled, 50/50 pages generated, exit 0 |

New tests:

- `tests/unit/printing-settings.test.ts` — per-document defaults, key mapping, partial values, corrupt siblings, legacy mapping (valid and invalid), validation rejections, save-schema discrimination, visibility/label surface.
- `tests/unit/print-documents.test.ts` — A4/Letter/orientation, thermal width, courier size, price-tag sheet vs roll, pagination, `@page` output (including the thermal content height), break rules, captions.
- `tests/unit/courier-label-layout.test.ts` — updated to the options-based geometry and the new schema.
- `tests/ui/printing-workspace.test.tsx` — selector, per-document drafts, save payload scope, reset scope, visibility toggle → renderer, label editing → renderer, typography → renderer, add/remove sample items, price-tag pagination, courier readiness before printing.
- `tests/ui/courier-bulk-print-readiness.test.tsx` — ordered batch loading, concurrency/reordering, print only when every label is ready, no partial batch on failure, continuation pages, print document receives all labels.
- `tests/ui/courier-label-preparation.test.tsx` — barcode artwork, unscannable-width rejection, continuation ordering, exact 100 × 50 mm pages, stable page keys, readiness only after the last chunk.
- `tests/ui/print-document.test.tsx` — shell content, static vs measured `@page`, missing root.
- `tests/integration/printing-settings.test.ts` — save/reload, cross-document isolation, scoped reset, rejected writes keep the previous configuration, legacy records read but not rewritten, corrupt values, audit entry.

**Real-browser print verification.** The document renderers were rendered to HTML, opened in the repo's packaged Chromium with `emulateMedia('print')`, and printed to PDF (`preferCSSPageSize: true`):

| Document | DOM pages | DOM size | PDF pages | PDF media box |
| --- | --- | --- | --- | --- |
| Courier, 1 label | 1 | 100 × 50 mm | 1 | 99.82 × 50.12 mm |
| Courier, 25 labels (one batch) | 25 | 100 × 50 mm each | 25 | 99.82 × 50.12 mm |
| Courier, 30 items (continuation) | 2 | 100 × 50 mm each | 2 | 99.82 × 50.12 mm |
| Price tags, 30 labels (A4, 3 × 8) | 2 sheets | 210 × 297 mm | 2 | 209.89 × 297.01 mm |
| Thermal receipt, long sample | 1 | 80 × 760.5 mm | 1 | 80.09 × 761.66 mm |
| Normal invoice, long sample | flow | A4 | 3 | 209.89 × 297.01 mm |

No page-size variation, no overlapping pages, no trailing blank page.

## 11. Second pass: bulk-print limits and thermal paper width

### 11.1 Bulk printing without an application-level limit

The selection ceiling (`MAX_SELECTED = 500`) is gone — from the toggle, from
"select all" and from the stored selection. A print job can now be as large as
the user can select; batching stays an internal transport detail:

- **Loading** requests 25 orders per call with a concurrency of 3 (bounded,
  never uncontrolled), and results are stored **by order id**, so the printed
  order always follows the selection no matter how the batches resolve.
- **Completeness** is checked after every pass: each selected id must have a
  row. A missing id becomes a named failure instead of a silent gap, and
  printing stays disabled until the set is complete.
- **Failure identification**: a failed batch is re-requested order by order, so
  the panel names the *specific* document (`ORD-2041: …`) rather than the whole
  job. If every batch failed (an outage), the batch error is reported once
  instead of firing a request per order.
- **Recovery**: `Retry failed orders` re-requests only the failures and keeps
  the rows that already loaded; `Exclude them and keep the rest` is an explicit,
  user-initiated removal that changes the visible count (nothing is dropped
  silently); `Back to selection` never loses the selection.
- **Preparation** is chunked (20 labels per animation tick), and a preparation
  error names the label, blocks printing and offers `Retry preparation`
  (`useCourierLabelPreparation(…, attempt)` re-runs the pass).
- **Progress**: the preview header shows `N orders selected · x/N loaded
  (b/T data batches) · p/P labels prepared`, above a `role="progressbar"`
  indicator; the interactive preview still renders at most 24 labels while the
  print document receives all of them.

Verified with **105 selected orders** (long addresses, 30-item continuation
pages, barcodes on every label): 5 batches of 25/25/25/25/5, all 105 rows
loaded in selection order, 123 prepared pages (9 labels overflow onto a second
page), print enabled only after the last label finished, and a real Chromium PDF
with **123 pages of exactly 100 × 50 mm**, first page = first selected order.

### 11.2 Adjustable thermal paper width

- **Input**: a numeric `Paper width` field (40–120 mm, validated) plus
  one-click presets for the common rolls — **58 mm, 72 mm, 80 mm, 110 mm**
  (`THERMAL_PAPER_WIDTH_PRESETS`), with the active preset shown as pressed.
- **Content re-fit**: every width or side-margin change runs
  `clampThermalContentWidth()`, so the text column always leaves the side
  margins (`58 mm` paper with 2 mm margins → 54 mm content) and can never be
  saved wider than the paper.
- **Validation**: the same `thermalInvoiceSettingsSchema` runs in the browser
  (the workspace parses the payload with `savePrintDocumentSettingsSchema`
  before calling the action and reports `formatPrintSettingsIssues`, e.g.
  `paperWidthMm: Maximum 120 mm`) and on the server (strict save). Values such
  as `500` or `39` are refused on both sides; `58`, `80` and `105` are accepted.
- **Rendering**: the receipt root is explicitly `border-box`, long customer
  names, totals and money cells wrap (`overflow-wrap: anywhere`) instead of
  forcing `nowrap`, and the item table uses `table-layout: fixed` with wrappable
  headers, so a 58 mm roll cannot be widened by its content.
- **Height** is unchanged: the page is measured from the rendered receipt, so
  it grows with the content (Chromium ignores `size: … auto`).
- **Preview = print**: the preview frame is sized from
  `thermalPageSize(settings)` and the print job writes
  `thermalPrintPageCss(settings, measuredHeight)` with the same width.
  Thermal documents no longer embed their own `@page` rule — the print job or
  the print route owns it, so a measured rule can never compete with an `auto`
  one.
- **Persistence/legacy**: stored in `thermalInvoice.paperWidthMm`, default
  `80`, legacy `thermalPaperWidthMm` mapped read-only (58 stays 58).

Verified in Chromium with the long-value sample: receipts lay out at exactly
**58.0 / 80.0 / 105.0 mm** with `scrollWidth == clientWidth` (no horizontal
overflow at any supported width), and the printed PDFs are **57.83 / 80.09 /
105.16 mm** wide (rounding of the point-based media box) with content-driven
heights of 996.6 / 736.6 / 736.6 mm — one continuous page each.

### 11.3 Verification executed for this pass

| Check | Command | Result |
| --- | --- | --- |
| Types | `npx tsc --noEmit` | passed, no output |
| Lint | `npx eslint . --ext .ts,.tsx` | **0 errors, 9 warnings** (pre-existing) |
| Unit | `npx vitest run` | **66 files passed, 1 skipped — 479 passed, 1 skipped** |
| UI | `npx vitest run --config vitest.ui.config.mts` | **31 files, 148 tests passed** |
| Integration | `npx vitest run --config vitest.integration.config.ts` | **25 files, 466 tests passed** |
| Build | `npx next build` | compiled, route table generated, `BUILD_ID` written |

New or extended tests:

- `tests/ui/courier-bulk-print-readiness.test.tsx` (6): ordered batching, the
  105-document job with long data and continuation pages, load failure →
  identification + retained selection + successful retry, preparation failure →
  blocked print + `Retry preparation` recovery, no premature printing.
- `tests/ui/printing-workspace.test.tsx` (12): 58 mm preset re-fits the content
  column and saves it, custom 105 mm width with preview/print agreement, an
  out-of-range width refused before the server call, border-box/fixed-table
  overflow guards.
- `tests/unit/print-documents.test.ts` (15): width-following page rules for
  58/80/105, presets, `clampThermalContentWidth`.
- `tests/unit/printing-settings.test.ts` (19): schema acceptance/rejection of
  widths on the shared schema, `formatPrintSettingsIssues`.

## 12. Remaining limitations

- The application-level E2E suite (`scripts/e2e-browser.mjs`) was **not** run; it rebuilds the app and provisions its own database. Print verification was done at the document/PDF level in Chromium instead, which is where the geometry is decided.
- Physical printers were not exercised. Barcode density is validated numerically (minimum 0.15 mm per module, warning below 0.25 mm, ≥ 2 mm quiet zone) but a real scanner should confirm small labels on the target printer.
- Thermal printing relies on the browser honouring an explicit page height; on a dedicated receipt printer, the driver's roll width still has to match the configured paper width.
- `globals.css` keeps its `@page { margin: 12mm }` for browser-printed reports. Print documents never load it, but a user pressing the browser's own Print while on a print route gets the shell rule; the toolbar's Print button uses the isolated document.
- Price tags do not warn when a very long SKU is ellipsised inside the label; the preview shows the truncation, and the sheet-overflow guard is enforced at save time.
- Legacy price-tag layout values (`labelsPerRow`, `labelsPerColumn`) are honoured exactly as stored; if a legacy sheet cannot fit the new guard, the document falls back to defaults rather than saving an invalid layout.
