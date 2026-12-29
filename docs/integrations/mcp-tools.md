# MCP tool catalogue — complete contract

Endpoint: `POST /api/mcp` (see [mcp-server.md](./mcp-server.md) for
transport, authentication, and the response envelope). This document is the
full contract for all 15 tools; an agent operator should never need the
source code.

Conventions for every tool:

- Input validation is strict for the two `prepare_*` tools (unknown fields
  are rejected, never silently dropped); other tools validate types,
  lengths, ranges, and date formats.
- Output is always the envelope `{ success, data, request_id }` or
  `{ success: false, error: { code, message }, request_id }`.
- "Capability" = the agent capability ceiling entry that must be enabled
  (`src/features/agent/domain/capabilities.ts`); the underlying BMS
  permission is additionally checked server-side on every call.
- Read-only tools never mutate. `prepare_*` tools mutate only the approval
  store (they create proposals). `approve_/reject_pending_change` are the
  only tools that can change business data, and only through existing BMS
  commands after human approval of the exact proposal hash.

---

## search_products

- **Purpose:** find products by keyword/category/status.
- **Kind:** read-only. **Approval required:** no.
- **Capability / BMS permission:** `products.read` / `products.view` or `products.lookup`.
- **Input:** `query?` (string ≤200), `categoryId?` (string ≤60), `status?`
  (`ACTIVE|INACTIVE|ARCHIVED`, default `ACTIVE`), `page?` (int ≥1),
  `pageSize?` (int 1–50, default 20).
- **Output data:** `{ products: [{ id, title, baseSku, status, categoryName, brandName, primaryImageUrl }], total, counts }`. No prices or costs.
- **Errors:** `FORBIDDEN`, `VALIDATION_ERROR`, `INTERNAL_ERROR`.

## get_product

- **Purpose:** read one product's content, gallery, and variant identifiers.
- **Kind:** read-only. **Approval required:** no.
- **Capability / BMS permission:** `products.read` / `products.view`.
- **Input:** `productId` (required, string 1–60).
- **Output data:** `{ id, title, slug, baseSku, productType, status, version, category, brand, primaryImage, images[{url,alt,position}], shortDescription, description, seoTitle, seoDescription, socialTitle, socialDescription, socialImage, specifications[{label,value}], tags[string], variants[{id, sku, label, isActive, imageUrl, stockItemId}] }`.
- **Never includes:** prices, costs, supplier, or any commercial terms.
- **Errors:** `NOT_FOUND`, `FORBIDDEN`, `VALIDATION_ERROR`.

## prepare_product_content_update

- **Purpose:** propose a content change (title, descriptions, SEO/social
  fields, specifications, tags) for human approval. **Nothing changes yet.**
- **Kind:** proposal-creating (approval store only). **Approval required:** yes — a human must approve the returned reference before execution.
- **Capability / BMS permission:** `products.propose_content` / `products.content.edit` (checked at proposal *and* again at execution).
- **Input (strict — any other key is rejected):** `productId` (required),
  `title?` (2–150), `shortDescription?` (≤400, nullable), `description?`
  (≤10 000, nullable), `seoTitle?` (≤200), `seoDescription?` (≤400),
  `socialTitle?` (≤200), `socialDescription?` (≤400), `socialImage?`
  (≤1000), `specifications?` (≤30 × `{label ≤80, value ≤400}`, both
  required), `tags?` (≤20 × `{label ≤60}`). At least one change field is
  required. Price, cost, SKU, stock, and status fields do not exist here.
- **Output data:** `{ reference, status: "PENDING", expiresAt, items: [{ id, targetEntityId, title, preview }], note }`. `preview.changes[]` shows `{field, from, to}` per changed field. `reference` (`APR-…`) is the exact handle a human approves.
- **Errors:** `VALIDATION_ERROR` (including forbidden fields, empty
  change, unknown product), `FORBIDDEN`, `NOT_FOUND`.

## prepare_product_media_update

- **Purpose:** propose a primary-image and/or gallery change (max 12
  images, order = array order, alt text, optional source metadata).
  **Nothing changes yet**; external URLs are imported into the media
  library only *after* approval.
- **Kind:** proposal-creating. **Approval required:** yes.
- **Capability / BMS permission:** `products.propose_media` / `products.media.manage`.
- **Input (strict):** `productId` (required), `primaryImage?` (≤1000,
  nullable to clear), `images?` (≤12 × `{ url (required, ≤1000), alt?
  (≤200), source? { url?, filename?, provider?, pageUrl?, attribution?,
  license? } }`). At least one of `primaryImage`/`images` required. Image
  URLs must be media-library paths (`/…`) or `http(s)` URLs — other schemes
  (`data:`, `blob:`, `javascript:`, protocol-relative) are rejected.
  Deletion of library assets/folders is not expressible.
- **Output data:** same envelope as content proposals; `preview` contains
  `currentPrimaryImage`, `proposedPrimaryImage`, `currentGallery`,
  `proposedGallery` (external entries flagged; source metadata preserved).
  Proposed source metadata records provenance only — inclusion never
  implies a commercial licence.
- **Errors:** `VALIDATION_ERROR`, `FORBIDDEN`, `NOT_FOUND`.

## search_product_images

- **Purpose:** search the **existing BMS media library** for candidate
  images to reference in a media proposal. No external web image search is
  performed and no Google imaging API is used.
- **Kind:** read-only. **Approval required:** no.
- **Capability / BMS permission:** `media.search` / `products.media.manage`.
- **Input:** `query` (required, 1–200), `limit?` (1–50, default 20).
- **Output data:** `{ note, images: [{ id, filename, url, altText, mimeType, sizeBytes }] }`.
- **Errors:** `FORBIDDEN`, `VALIDATION_ERROR`.

## get_pending_approval

- **Purpose:** read an approval request by exact reference: status, expiry,
  item previews (current vs proposed), failure details, and which actions
  the *current* actor may take (`availableActions` is advisory — the server
  re-authorizes every action).
- **Kind:** read-only. **Approval required:** no (it is how humans inspect
  what they are about to approve).
- **Capability / BMS permission:** `approvals.read` / `approvals.view`, or
  being the requester.
- **Input:** `reference` (required, e.g. `APR-20261229-ABC123`).
- **Output data:** `{ reference, feature, actionType, source, status, requestedBy, expiresAt, itemCounts{total,pending,approved,applied,failed}, availableActions[], items[{id,title,targetEntityId,status,preview,failureCode,failureReason}] }`.
- **Errors:** `NOT_FOUND`, `FORBIDDEN`, `VALIDATION_ERROR`.

## approve_pending_change

- **Purpose:** **human only** — approve the exact proposal and execute it
  through the normal BMS commands. With `itemId`, approves+executes one
  item; without, approves all pending items then executes all approved
  items, returning per-item outcomes.
- **Kind:** mutating (business data, via existing commands).
  **Approval required:** this *is* the approval.
- **Capability / BMS permission:** `approvals.decide_human` + verified
  identity assertion (see mcp-server.md) + `approvals.approve` + the
  handler permission, all re-checked at execution. Requester ≠ approver
  (four-eyes) is enforced again here.
- **Input:** `reference` (required), `itemId?`.
- **Output data:** single item: `{ reference, outcomes: [outcome] }`;
  whole request: `{ reference, requestStatus, outcomes }`. Outcome:
  `{ itemId, status, executionResult, failureCode, failureReason }`.
  Re-calling after application returns the stored outcomes (idempotent).
- **Errors:** `APPROVAL_REQUIRED` (no human assertion), `UNAUTHORIZED`-class
  auth failures surface as HTTP 401 before the tool, `FORBIDDEN`,
  `APPROVAL_EXPIRED`, `APPROVAL_ALREADY_USED`, `PROPOSAL_CONFLICT`,
  `RESOURCE_VERSION_CONFLICT` (item ends `CONFLICTED`; newer data kept),
  `NOT_FOUND`.

## reject_pending_change

- **Purpose:** **human only** — reject one pending item, or the whole
  request (including approved-but-unapplied items) when `itemId` is omitted.
- **Kind:** mutating (approval store only). **Approval required:** this is a decision.
- **Capability / BMS permission:** `approvals.decide_human` + assertion + `approvals.approve`.
- **Input:** `reference` (required), `itemId?`, `reason?` (≤500).
- **Output data:** `{ reference, status, itemCounts }`.
- **Errors:** `APPROVAL_REQUIRED`, `FORBIDDEN`, `APPROVAL_EXPIRED`, `NOT_FOUND`.

## get_sales_summary

- **Purpose:** aggregated sales by channel for a date range, using BMS
  sales-report semantics.
- **Kind:** read-only. **Approval required:** no.
- **Capability / BMS permission:** `sales.read` / `reports.sales.view` (in at least one store; results are store-scoped to the actor).
- **Input:** `from?`/`to?` (`YYYY-MM-DD`; default last 30 days ending
  today; max 366 days), `storeId?`, `channel?`, `categoryId?`.
- **Output data:** `{ range, methodology, headline, byChannel, totals }`.
  Semantics: cancelled orders excluded; net sales = realised
  (DELIVERED/EXCHANGED) line totals — quantities sold are not revenue.
- **Errors:** `FORBIDDEN`, `VALIDATION_ERROR` (bad/overlong range).

## get_product_sales

- **Purpose:** per-product/variant units + realised net sales, with a
  previous-period comparison of equal length.
- **Kind:** read-only. **Approval required:** no.
- **Capability / BMS permission:** `sales.read` / `reports.sales.view` (+ `products.view` when `productId` is given).
- **Input:** `from?`, `to?` (as above), `productId?` (restrict to its
  SKUs), `variant?` (boolean; forced true with `productId`), `storeId?`,
  `channel?`, `limit?` (1–200, default 50).
- **Output data:** `{ range, methodology, rows[], comparison: { currentUnits, currentNetSales, previousUnits, previousNetSales } }`.
- **Errors:** `FORBIDDEN`, `NOT_FOUND`, `VALIDATION_ERROR`.

## get_regional_product_demand

- **Purpose:** demand + realised sales aggregated by delivery
  district/upazila from order snapshots.
- **Kind:** read-only. **Approval required:** no.
- **Capability / BMS permission:** `sales.read` / `reports.sales.view`.
- **Input:** `from?`, `to?`, `productId?`, `groupBy?` (`district` default
  | `upazila`), `storeId?`, `channel?`.
- **Output data:** `{ range, methodology, rows: [{ region, upazila, orders, demandUnits, realisedUnits, realisedRevenue }] }` (cancelled excluded; demand = positive non-returned lines; realised = delivered/exchanged). **No customer names, phones, or addresses are ever returned.**
- **Errors:** `FORBIDDEN`, `VALIDATION_ERROR`.

## get_marketing_recommendations

- **Purpose:** evidence-based suggestions for what to promote: top realised
  sellers, content/media readiness, visible stock, top demand regions.
- **Kind:** read-only, advisory. **Approval required:** no — and it can
  never publish campaigns, spend budget, or claim ROAS/conversions (no ad
  platform data is integrated; `limitations` says so in every response).
- **Capability / BMS permission:** `sales.read` / `reports.sales.view`.
- **Input:** `from?`, `to?`, `limit?` (1–10, default 5).
- **Output data:** `{ range, methodology, topRegions[≤3], recommendations: [{ product, sku, variant, unitsSold, realisedNetSales, readiness{hasPrimaryImage, hasDescription, availableUnits}, reasons[], suggestedAngle }], limitations[] }`.
- **Errors:** `FORBIDDEN`, `VALIDATION_ERROR`.

## get_purchase_recommendations

- **Purpose:** replenishment suggestions from recent demand, visible
  stock, in-transit and outstanding purchase quantities.
- **Kind:** read-only, recommendation-only — creates **no** purchase
  orders and exposes no costs. **Approval required:** no.
- **Capability / BMS permission:** `purchases.read` / `reports.purchases.view`.
- **Input:** `productId?` (single product; otherwise top sellers),
  `windowDays?` (1–180, default 30), `leadTimeDays?` (1–90),
  `safetyDays?` (0–90, default 7), `limit?` (1–25, default 10).
- **Formula (stated in every response):**
  `max(0, forecast demand during lead time + safety stock − projected stock position)`,
  where projected position = available + incoming-in-transit + outstanding
  purchase quantities, adapted to BMS stock buckets.
- **Assumptions, honestly labelled:** BMS has no lead-time/MOQ/safety-stock
  profile fields yet — lead time is caller-provided if given, else
  estimated from purchase-date gaps, else a labelled 14-day default
  (`leadTimeSource` per recommendation). No vendor/MOQ data is invented.
- **Output data:** `{ range, windowDays, safetyDays, methodology, recommendations: [{ productId, product, baseSku, recentDemandUnits, dailyDemand, availableUnits, incomingTransitUnits, outstandingPurchaseUnits, projectedStockPosition, estimatedCoverageDays, leadTimeDays, leadTimeSource, safetyDays, suggestedQuantity, confidence, vendors[], formula, reason }] }`.
- **Errors:** `FORBIDDEN`, `NOT_FOUND`, `VALIDATION_ERROR`.

## get_stock

- **Purpose:** stock buckets for one product across the stores the actor
  may view inventory in.
- **Kind:** read-only. **Approval required:** no.
- **Capability / BMS permission:** `inventory.read` / inventory visibility
  in at least one store (`inventory.stock.view`/`inventory.view` store roles).
- **Input:** `productId` (required).
- **Output data:** `{ productId, title, baseSku, stores, totals{available, booked, incomingTransit, outgoingTransit, damaged, complete, lost, inAir, lostInAir}, items[{stockItemId, sku, label, buckets, byStore}], note }`. Only the `visible` scope figures are exposed; costs never.
- **Errors:** `FORBIDDEN` (no inventory visibility), `NOT_FOUND`, `VALIDATION_ERROR`.

## get_rack_location

- **Purpose:** rack numbers/quantities for one variant/stock item in one store.
- **Kind:** read-only. **Approval required:** no.
- **Capability / BMS permission:** `inventory.read` / rack visibility in that store (enforced by the inventory queries).
- **Input:** `storeId` (required), and either `stockItemId`, or
  `productId` (+ `variantId` when the product has multiple variants).
- **Output data:** `{ storeId, stockItem {id, sku, productId}, racks: [{id, number, quantity}] }`.
- **Errors:** `FORBIDDEN`, `NOT_FOUND`, `VALIDATION_ERROR` (ambiguous variant).

---

## Worked example (the intended loop)

1. `search_products {query:"shoe"}` → product id.
2. `prepare_product_content_update {productId, title:"…", description:"…"}` → `{reference:"APR-…", status:"PENDING"}`. Product unchanged.
3. Human receives the reference (Telegram or `/approvals`), inspects via
   `get_pending_approval` (current vs proposed per field).
4. Human approves: via gateway assertion +
   `approve_pending_change {reference}` → outcome `APPLIED`; or clicks
   Approve/Execute in the BMS UI. Only now does the catalogue command run.
5. If the product changed in between, step 4 returns `CONFLICTED` and the
   newer data stands; the agent re-proposes against current data.
