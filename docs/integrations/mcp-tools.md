# MCP tool catalogue — complete contract (single-admin agent)

Endpoint: `POST /api/mcp` (see [mcp-server.md](./mcp-server.md) for
transport, the single service API key, capability enforcement, and the
response envelope). This document is the full contract for all 28 tools.

Conventions for every tool:

- Authentication: one dedicated service API key (`Authorization: Bearer`).
  No Telegram identity, no BMS user arguments — ever.
- Every call passes the central capability check (`TOOL_CAPABILITIES`)
  before the tool body runs.
- Output is always `{ success, data, request_id }` or
  `{ success: false, error: { code, message }, request_id }`.
- Reads are **all-store** unless a tool takes an explicit `storeId` filter.
- Write tools use **strict schemas**: unknown fields are rejected.
- Product changes are proposal-only here; execution happens later through
  the BMS approval interface + existing catalogue commands.

---

## Orders

### search_orders

- **Purpose:** search orders across all stores.
- **Kind:** read-only. **Capability:** `orders.read`.
- **Input:** `query?` (code/name/phone/keyword ≤200), `status?` (OrderStatus
  enum string, e.g. `DELIVERED`), `storeId?`, `channel?`, `phone?`,
  `customerName?`, `from?`/`to?` (`YYYY-MM-DD`), `page?` (≥1), `pageSize?` (1–50).
- **Output data:** `{ orders: [{ id, code, status, channel, storeId, customerName, customerPhone, customerAltPhone, orderDate, createdAt, courierStatus, settlementStatus, collectableAmount, collectedAmount, consignmentId, trackingCode, courierProvider, deliveryDistrict, deliveryUpazila, isExchange }], total, page, pageSize }`.
- **Errors:** `VALIDATION_ERROR` (unknown status), `INTERNAL_ERROR`.

### get_order

- **Purpose:** full order detail by `orderId` or exact `code`.
- **Kind:** read-only. **Capability:** `orders.read`.
- **Input:** `orderId?`, `code?` (at least one required).
- **Output data:** header (status/channel/dates/store), customer (linked
  customer + snapshot name/phones), delivery snapshot, `financials`
  (gross, line/order discounts, delivery charge, collectable, collections[],
  charges[]), `courier` (statuses, consignment id/tracking/provider,
  deliveries[]), `lines[]` (sku, title, variant, quantities, list/unit
  price, cost snapshot, discounts, line total, line status, returned/
  exchanged quantities, productId), `statusHistory[]`, returns/refunds
  when present, exchange/original references, labels.
- **Errors:** `NOT_FOUND`, `VALIDATION_ERROR`.

## Products

### search_products

- **Purpose:** catalogue search across all stores.
- **Kind:** read-only. **Capability:** `products.read`.
- **Input:** `query?`, `categoryId?`, `status?` (`ACTIVE|INACTIVE|ARCHIVED`,
  default ACTIVE), `page?`, `pageSize?` (1–50).
- **Output data:** `{ products: [{ id, title, baseSku, status, categoryName, brandName, primaryImageUrl, price, priceRange }], total, counts }`.
- **Errors:** `VALIDATION_ERROR`.

### get_product

- **Purpose:** one product in full: content, SEO/social, gallery,
  specifications/tags, variants with SKUs/prices/costs, status, version.
- **Kind:** read-only. **Capability:** `products.read`.
- **Input:** `productId` (required).
- **Output data:** `{ id, title, slug, baseSku, productType, status, version, category, brand, sellingPrice, discountPrice, primaryImage, images[{url,alt,position}], shortDescription, description, seoTitle, seoDescription, socialTitle, socialDescription, socialImage, specifications[{label,value}], tags[string], variants[{id,sku,label,isActive,imageUrl,sellingPrice,discountPrice,cost,stockItemId}], stockItems[{id,sku,cost}] }`.
- **Errors:** `NOT_FOUND`, `VALIDATION_ERROR`.

## Customers

### search_customers

- **Purpose:** customer search across all stores.
- **Kind:** read-only. **Capability:** `customers.read`.
- **Input:** `query?` (name/code/phone), `status?`
  (`ALL|ACTIVE|INACTIVE|ARCHIVED`), `page?`, `pageSize?` (1–50).
- **Output data:** `{ customers: [{ id, code, name, primaryPhone, altPhone, status, orderCount, lastOrderAt, totalPurchaseValue }], total, page, pageSize }`. No credentials or tokens exist in this projection.
- **Errors:** `VALIDATION_ERROR`.

### get_customer

- **Purpose:** one customer with contact info, addresses, and recent orders.
- **Kind:** read-only. **Capability:** `customers.read`.
- **Input:** `customerId` (required).
- **Output data:** `{ id, code, name, primaryPhone, altPhone, status, email, notes, orderCount, lastOrderAt, defaultAddress, addresses[], recentOrders[] (same lite shape as search_orders), recentOrdersTotal }`.
- **Errors:** `NOT_FOUND`, `VALIDATION_ERROR`.

## Purchases

### search_purchases

- **Purpose:** purchase-order search across all stores.
- **Kind:** read-only. **Capability:** `purchases.read`.
- **Input:** `query?`, `status?` (`PENDING|PARTIALLY_RECEIVED|COMPLETE|CANCELLED`),
  `storeId?`, `vendorId?`, `page?`, `pageSize?` (1–50).
- **Output data:** `{ purchases: [{ id, code, status, storeId, vendorName, purchaseDate, totalOrderedQuantity, totalReceivedQuantity, declaredTotal }], total, page, pageSize }`.
- **Errors:** `VALIDATION_ERROR`.

### get_purchase

- **Purpose:** one purchase order with lines (ordered/received/lost/
  outstanding, unit costs) and receipt history.
- **Kind:** read-only. **Capability:** `purchases.read`.
- **Input:** `purchaseId` (required).
- **Output data:** `{ id, code, status, store, storeId, purchaseDate, vendorName, vendor, invoiceNo, declaredTotal, extraCharge, completedAt, lines[{id,stockItemId,snapshotTitle,snapshotSku,snapshotVariantLabel,orderedQuantity,receivedQuantity,lostQuantity,extraReceivedQuantity,outstandingQuantity,unitCost,lineTotal,productId}], receipts[{id,code,receivedAt,note,lines[]}] }`.
- **Errors:** `NOT_FOUND`, `VALIDATION_ERROR`.

## Product proposals (approval required for execution)

All proposal tools accept either a single form (fields at the top level) or
a batch form (`items: [...]`, ≤ 25 items per call). A batch creates **one**
`ApprovalRequest` of a single action type with one item per entry; every
item is validated before anything is persisted, so one invalid item fails
the whole call with **no** request created. Duplicate products/variants in
one batch are rejected. Forbidden groups — pricing, cost, SKU/barcode,
attributes, category — are rejected explicitly in every form (strict
schemas at MCP, application, handler, and execution layers); mixed
payloads fail whole. **The product is not changed by any of these tools.**

### prepare_product_content_update

- **Purpose:** propose content + product-detail changes: title, short
  description, description, SEO/social fields, specifications, tags,
  weight (g), dimensions (mm), capacity (ml), strap drop (mm), country of
  origin, warranty months/details, size-guide override. Creates an
  immutable `ApprovalRequest` with a complete current-vs-proposed preview.
- **Kind:** proposal-creating. **Capability:** `products.propose_catalogue`.
- **Input (strict — anything else rejected):** `productId` (required,
  single form), `title?` (2–200), `shortDescription?` (≤400, nullable),
  `description?` (≤10 000, nullable), `seoTitle?` (≤200), `seoDescription?`
  (≤400), `socialTitle?` (≤200), `socialDescription?` (≤400),
  `socialImage?` (≤1000), `specifications?` (≤30 × `{label ≤80, value ≤400}`),
  `tags?` (≤20 × `{label ≤60}`), detail fields `weightGrams?`,
  `productLengthMm?`, `productWidthMm?`, `productHeightMm?`, `capacityMl?`,
  `strapDropMm?`, `countryOfOrigin?`, `warrantyMonths?`, `warrantyDetails?`,
  `sizeGuideOverride?` (all nullable to clear). At least one change field
  required. Price, cost, SKU/barcode, category, brand, status, attribute,
  and variant fields do not exist.
- **Output data:** `{ reference, status: "PENDING", expiresAt, items: [{ id, targetEntityId, title, preview }], note }`; `preview.changes[]` = `{field, label, kind, from, to}` with **complete, untruncated values** and `kind` ∈ `added | changed | cleared | unchanged`.
- **Errors:** `VALIDATION_ERROR`, `NOT_FOUND`.

### prepare_product_media_update

- **Purpose:** propose primary-image and/or gallery changes (≤12 images,
  order = array order, alt text, source metadata). External URLs import
  into the library only after approval (idempotently per item/attempt).
  **The product is not changed.**
- **Kind:** proposal-creating. **Capability:** `products.propose_catalogue`.
- **Input (strict):** `productId` (required, single form), `primaryImage?`
  (≤1000, nullable to clear), `images?` (≤12 × `{ url (required ≤1000), alt?
  (≤200), source? { url?, filename?, provider?, pageUrl?, attribution?,
  license? } }`). At least one of primary/images required. URLs are
  classified by **parsed URL origin + path boundary** against the
  configured media base (never hostname-prefix matching): absolute http(s)
  URLs on the library origin under the media path are internal; everything
  else http(s) is an external import candidate; deceptive suffix hosts,
  wrong ports, sibling paths (`assets-evil`), embedded credentials,
  malformed/protocol-relative/non-http(s) URLs are rejected. Deletion is
  not expressible.
- **Output data:** proposal envelope as above; `preview` has
  `currentPrimaryImage`, `proposedPrimaryImage`, `currentGallery`,
  `proposedGallery` (external entries flagged with source/licence data).
- **Errors:** `VALIDATION_ERROR`, `NOT_FOUND`.

### prepare_product_classification_update

- **Purpose:** propose brand assignment/clearing and the featured flag.
- **Kind:** proposal-creating. **Capability:** `products.propose_catalogue`.
- **Input (strict):** `productId` (required, single form), `brandId?`
  (nullable to clear; must reference an existing brand), `isFeatured?`.
  Category fields do not exist.
- **Output data:** proposal envelope; preview shows brand **name**
  current-vs-proposed so the approver never has to decode ids.
- **Errors:** `VALIDATION_ERROR`, `NOT_FOUND`.

### prepare_product_status_update

- **Purpose:** propose activation (`ACTIVE`) or deactivation (`INACTIVE`)
  through the product lifecycle commands. Archive is **not** proposable:
  archived products are rejected, as are no-op transitions (already in the
  target status); either aborts the whole call before any request exists.
- **Kind:** proposal-creating. **Capability:** `products.propose_catalogue`.
- **Input (strict):** `productId` (required, single form), `status`
  (`ACTIVE` | `INACTIVE` only — `ARCHIVED` fails schema validation).
- **Output data:** `{ requests: [{ reference, actionType: <product.activate|product.deactivate>, items }], note }` — at most two requests (one per direction).
- **Errors:** `VALIDATION_ERROR`, `NOT_FOUND`.

### prepare_product_stock_policy_update

- **Purpose:** propose low-stock threshold changes (product default and/or
  per-variant overrides).
- **Kind:** proposal-creating. **Capability:** `products.propose_catalogue`.
- **Input (strict):** `productId` (required, single form),
  `lowStockThreshold?` (0–100000, nullable to clear),
  `variantThresholds?` (× `{ variantId, lowStockThreshold? }`; the variant
  must belong to the product). Price/cost/inventory fields do not exist.
- **Output data:** proposal envelope; preview shows product + variant
  thresholds with variant identity.
- **Errors:** `VALIDATION_ERROR`, `NOT_FOUND`.

### prepare_product_variant_media_update

- **Purpose:** propose image and/or active-flag changes for existing
  variants (one batch may cover several variants, incl. across products).
- **Kind:** proposal-creating. **Capability:** `products.propose_catalogue`.
- **Input (strict):** `productId` (required, single form in each item),
  `variantId` (required), `imageUrl?` (≤1000, nullable to clear),
  `isActive?`. SKU, barcode, prices, cost, label, and attribute fields do
  not exist and are rejected if sent.
- **Output data:** proposal envelope; each item preview identifies the
  variant (SKU shown read-only for identity) with its own fingerprint.
- **Errors:** `VALIDATION_ERROR`, `NOT_FOUND`.

## Media library (direct, narrow)

### search_product_images

- **Purpose:** find image candidates: existing BMS library assets plus
  external licence-aware candidates (Openverse provider abstraction; no
  Google scraping/APIs).
- **Kind:** read-only. **Capability:** `media.search`.
- **Input:** `query` (required 1–200), `limit?` (1–50 library results,
  default 20), `externalLimit?` (0–50, default 10).
- **Output data:** `{ note, libraryImages: [{ id, filename, url, altText, mimeType, sizeBytes }], externalCandidates: [{ url, sourcePageUrl, provider, title, creator, attribution, license, licenseLabel, licenseVerified: false, width, height }] }`. Licence labels are provider-reported and **unverified** — never commercial permission.
- **Errors:** `VALIDATION_ERROR`. (External provider outage degrades to library-only results.)

### create_media_folder

- **Purpose:** create one media-library folder, optionally under a parent.
- **Kind:** mutating (media library only). **Capability:** `media.folder_create`.
- **Input (strict):** `name` (required 1–120), `parentId?`.
- **Output data:** `{ id, name, path, parentId }`.
- **Errors:** `VALIDATION_ERROR` (invalid name, duplicate sibling, trashed parent).

### upload_media

- **Purpose:** upload a file into the library through the existing
  pipeline (extension/MIME allowlists, content-signature verification,
  size limits from media settings). Never deletes anything.
- **Kind:** mutating (media library only). **Capability:** `media.upload`.
- **Input (strict):** `filename` (required ≤300), `contentBase64`
  (required, bounded), `mimeType?` (declared; actual content is sniffed
  and must agree), `folderId?`, `altText?` (≤200).
- **Output data:** `{ id, filename, url, mimeType, sizeBytes, folderId }`.
- **Errors:** `VALIDATION_ERROR` (media validation: type not allowed,
  content mismatch, too large).

### upload_media_from_url

- **Purpose:** import an external http(s) image URL via the existing
  SSRF-safe importer (DNS/private-IP blocking, redirect re-validation,
  timeouts, size and signature checks).
- **Kind:** mutating (media library only). **Capability:** `media.upload`.
- **Input (strict):** `url` (required, absolute http(s) ≤2000), `folderId?`,
  `filename?`.
- **Output data:** `{ id, filename, url, mimeType, sizeBytes, folderId, sourceUrl }`.
- **Errors:** `VALIDATION_ERROR` (unsafe URL, blocked private/reserved IP,
  oversized, bad signature, safe-fetch failures).

### move_media

- **Purpose:** move 1–50 assets to a folder (or root). The only
  reorganization available — no copy/rename/trash/delete.
- **Kind:** mutating (media library only). **Capability:** `media.move`.
- **Input (strict):** `assetIds[]` (1–50), `folderId?` (null/absent = root).
- **Output data:** `{ moved: [{ id, filename, url, folderId }] }`. All-or-nothing per call: validation failures move nothing.
- **Errors:** `VALIDATION_ERROR` (trashed source, name collision, unknown id).

## Approvals (read-only on MCP)

### get_pending_approval

- **Purpose:** read an approval request by exact reference: status,
  expiry, per-item previews (current vs proposed), failure details.
- **Kind:** read-only. **Capability:** `approvals.read`.
- **Input:** `reference` (required, `APR-…`).
- **Output data:** `{ reference, feature, actionType, source, status, requestedBy, expiresAt, itemCounts, availableActions, items[{id,title,targetEntityId,status,preview,failureCode,failureReason}], note }`. There is deliberately **no** approve/reject tool on MCP: decisions are made by an authenticated administrator in `/approvals`.
- **Errors:** `NOT_FOUND`, `VALIDATION_ERROR`.

## Sales & demand analytics (read-only, all stores)

Semantics (stated in every response): cancelled orders excluded;
`orderedUnits` = summed quantities on non-cancelled orders;
`realisedUnits`/`realisedNetSales` = DELIVERED/EXCHANGED lines only.

### get_sales_summary

- **Input:** `from?`/`to?` (`YYYY-MM-DD`, default last 30 days, max 366
  days), `storeId?`, `channel?`, `categoryId?`.
- **Output:** `{ range, methodology, headline, byChannel, totals }`.
- **Capability:** `sales.read`. **Errors:** `VALIDATION_ERROR`.

### get_product_sales

- **Input:** `from?`, `to?`, `productId?` (exact product; its SKUs scope
  the rows), `variant?`, `storeId?`, `channel?`, `limit?` (1–200).
- **Output:** `{ range, methodology, rows: [{ product, sku, variant, orderedUnits, realisedUnits, discounts, realisedNetSales }], comparison: { currentOrderedUnits, currentRealisedUnits, currentRealisedNetSales, previousOrderedUnits, previousRealisedUnits, previousRealisedNetSales } }` (previous period = equal-length window immediately before).
- **Capability:** `sales.read`. **Errors:** `NOT_FOUND`, `VALIDATION_ERROR`.

### get_regional_product_demand

- **Input:** `from?`, `to?`, `productId?`, `groupBy?` (`district` |
  `upazila`), `storeId?`, `channel?`.
- **Output:** `{ range, methodology, rows: [{ region, upazila, orders, demandUnits, realisedUnits, realisedRevenue }] }`. Regions are order delivery snapshots; **no customer PII** is returned.
- **Capability:** `sales.read`. **Errors:** `VALIDATION_ERROR`.

### get_marketing_recommendations

- **Purpose:** promoting the right products: top realised sellers with
  ordered-vs-realised split, readiness (primary image/description/stock),
  confidence labelling with a minimum realised-sample threshold (25 units;
  below it, `dataQuality.sufficientSample=false` and confidence is low).
  Exact-SKU resolution only (base or variant); unresolved/ambiguous SKUs
  are reported, never guessed. Advisory only — never publishes campaigns,
  spends budget, or claims ROAS.
- **Input:** `from?`, `to?`, `limit?` (1–10, default 5).
- **Output:** `{ range, methodology, dataQuality{totalRealisedUnits,totalRealisedNetSales,sufficientSample,note}, topRegions[≤3], recommendations[{ product, sku, variant, orderedUnits, realisedUnits, realisedNetSales, confidence, readiness{hasPrimaryImage,hasDescription,availableUnits}, reasons[], suggestedAngle }], limitations[] }`.
- **Capability:** `sales.read`. **Errors:** `VALIDATION_ERROR`.

### get_purchase_recommendations

- **Purpose:** replenishment quantities from realised demand pace,
  all-store stock, in-transit pipeline, and outstanding purchases.
  Recommendation-only (creates no purchase orders; exposes no invented
  vendor data).
- **Formula:** `max(0, forecast demand during lead time + safety stock − projected stock position)`;
  projected = available + incoming transit + outstanding purchase
  quantities (the IN_AIR bucket is that same outstanding stock from the
  movement side and is **not** added twice).
- **Lead time:** caller-provided → median actual purchase-to-first-receipt
  days from receipt history → labelled 14-day default assumption. Never
  estimated from purchase-date gaps.
- **Input:** `productId?` (exact; otherwise top sellers via exact-SKU
  resolution, unresolved listed in `unresolvedSkus`), `windowDays?`
  (1–180, default 30 — defines the actual range), `leadTimeDays?` (1–120),
  `safetyDays?` (0–90, default 7), `limit?` (1–25).
- **Output:** `{ range, windowDays, safetyDays, unresolvedSkus, methodology, recommendations[{ productId, product, baseSku, orderedUnits, realisedUnits, demandBasis, dailyDemand, availableUnits, incomingTransitUnits, outstandingPurchaseUnits, projectedStockPosition, estimatedCoverageDays, leadTimeDays, leadTimeSource, leadTimeSamples, safetyDays, suggestedQuantity, confidence, vendors[], formula, projectedPositionNote, reason }] }`.
- **Capability:** `purchases.read`. **Errors:** `NOT_FOUND`, `VALIDATION_ERROR`.

## Inventory (read-only, all stores)

### get_stock

- **Input:** `productId` (required).
- **Output:** `{ productId, title, baseSku, stores[], totals{available,booked,incomingTransit,outgoingTransit,damaged,complete,lost,inAir,lostInAir}, items[{stockItemId,sku,label,buckets,byStore}], note }` — existing BMS bucket semantics, business-wide.
- **Capability:** `inventory.read`. **Errors:** `NOT_FOUND`.

### get_inventory_movements

- **Input:** `storeId?`, `stockItemId?`, `bucket?`, `movementType?`,
  `referenceType?`, `referenceId?`, `query?`, `page?`, `pageSize?` (1–100).
- **Output:** `{ movements: [{ id, createdAt, sku, title, variantLabel, stockItemId, quantity, sourceBucket, destinationBucket, movementType, referenceType, referenceNumber, reason, sourceStore, destinationStore, actorName }], total, page, pageSize }`.
- **Capability:** `inventory.read`. **Errors:** `VALIDATION_ERROR`.

### get_rack_location

- **Input:** `storeId` (required) + `stockItemId`, or `productId` (+
  `variantId` when multiple variants).
- **Output:** `{ storeId, stockItem {id,sku,productId}, racks: [{id,number,quantity}] }`.
- **Capability:** `inventory.read`. **Errors:** `VALIDATION_ERROR` (ambiguous variant), `NOT_FOUND`/`FORBIDDEN` from underlying rack queries.

---

## Worked examples

**Product update (approval-bound):**

1. `search_products {query:"shoe"}` → product id.
2. `prepare_product_content_update {productId, title:"…", seoDescription:"…"}` → `{reference:"APR-…", status:"PENDING", items:[{preview:{changes:[…]}}]}`. Product unchanged. (Batch form: `items:[{productId, …}, {productId, …}]` → one request with many items; any invalid item fails the whole call.)
3. `get_pending_approval {reference}` shows the administrator exactly what will change — complete values with per-field `added/changed/cleared/unchanged` kinds.
4. Administrator reviews `/approvals/<reference>` (or ticks items across requests on `/approvals`), approves and executes — the existing catalogue command runs after hash/version/permission revalidation. A product edited meantime ends `CONFLICTED`; nothing is overwritten. If execution is interrupted, the expired lease is recovered safely (see the approvals-engine doc) — never blind-rerun.

**External image → gallery:**

1. `search_product_images {query:"red shoe"}` → library matches + external candidates with source/licence labels (unverified).
2. `upload_media_from_url {url:<candidate>, filename:"red-shoe.jpg"}` → library asset (SSRF-safe import).
3. `prepare_product_media_update {productId, images:[{url:<library url>, alt:"…", source:{…}}]}` → proposal + preview.
4. Administrator approves in `/approvals`; `updateProductMedia` applies it. No media is ever deleted by the agent.
