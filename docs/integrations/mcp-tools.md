# MCP tool catalogue — complete contract (single-admin agent)

Endpoint: `POST /api/mcp` (see [mcp-server.md](./mcp-server.md) for
transport, the single service API key, capability enforcement, and the
response envelope). This document is the full contract for all 38 tools.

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

Media access is granular and enforced server-side on every call (tool
visibility is never the security mechanism). Five independent categories,
mapped to BMS permissions held by the agent actor (configured per
deployment via `BMS_AGENT_MEDIA_PERMISSIONS`, see `.env.example`; unset =
all five, empty = none, `media.read` is implied by any mutation grant,
and the legacy umbrella `media.edit` expands to rename+move+folder
management):

- `media.read` — browse, search, inspect folders/files, view content.
- `media.write` — upload actual binary files (single, batch, URL import).
- `media.rename` — rename existing files.
- `media.move` — move files between folders (including root).
- `media.folder_manage` — create folders and rename folders.

No category implies another: upload does not grant rename/move/folder
management, rename does not grant move, and folder management does not
grant file operations. Delete/restore/permanent-delete/settings keys can
never be granted to the agent, and there is no MCP deletion tool.
All uploads go through the existing Media Manager pipeline and the
configured storage provider (LOCAL/S3) — bytes are never stored in
PostgreSQL or in an MCP-only location, and responses never expose
storage keys or filesystem paths. Uploading media never modifies a
product; product changes still go through the proposal/approval flow.

### list_media

- **Purpose:** browse the media library with pagination.
- **Kind:** read-only. **Capability:** `media.list`. **Permission:** `media.read`.
- **Input:** `folderId?` (absent = whole library, most recent first; `null` = root; an id = that folder only), `query?` (filename/original-filename/folder-name search instead), `mimeType?` (exact type or prefix such as `image/*`), `sort?` (`createdAt`/`name`/`sizeBytes`/`mimeType`), `sortDir?`, `page?` (default 1), `pageSize?` (1–100, default 25).
- **Output data:** `{ assets: [{ id, filename, originalFilename, mimeType, extension, sizeBytes, folderId, folderName, altText, url, storageProvider, width, height, referenceCount, createdAt, updatedAt }], folders: [...], pagination: { page, pageSize, total, totalPages }, truncated }`. Image dimensions are read from the file header when available. `truncated: true` means the underlying service cap was hit — narrow the folder/query.
- **Errors:** `FORBIDDEN` (no `media.read`), `NOT_FOUND` (unknown `folderId`).

### search_media

- **Purpose:** search the library by filename, original filename, or containing folder name.
- **Kind:** read-only. **Capability:** `media.list`. **Permission:** `media.read`.
- **Input:** `query` (required 1–200), `folderId?`, `mimeType?`, `sort?`, `sortDir?`, `page?`, `pageSize?` — same output shape as `list_media`.
- **Errors:** `FORBIDDEN`, `VALIDATION_ERROR` (empty query).

### list_media_folders

- **Purpose:** the full folder tree for navigation, with per-folder file counts.
- **Kind:** read-only. **Capability:** `media.list`. **Permission:** `media.read`.
- **Input:** none.
- **Output data:** `{ folders: [{ id, name, parentId, path, assetCount, subfolderCount, createdAt, updatedAt, children: [...] }], folderCount }` (nested).
- **Errors:** `FORBIDDEN`.

### get_media_folder

- **Purpose:** inspect one folder: breadcrumbs, subfolders, file count.
- **Kind:** read-only. **Capability:** `media.list`. **Permission:** `media.read`.
- **Input:** `folderId` (required).
- **Output data:** `{ id, name, parentId, path, assetCount, subfolderCount, breadcrumbs, subfolders: [{ ..., assetCount }] }`.
- **Errors:** `FORBIDDEN`, `NOT_FOUND`.

### get_media

- **Purpose:** full public metadata for one file, including dimensions and owning-record references.
- **Kind:** read-only. **Capability:** `media.list`. **Permission:** `media.read`.
- **Input:** `mediaId` (required).
- **Output data:** `{ asset: {...same shape as list_media items}, folderPath, references: [{ sourceType, sourceId, fieldName, url, label, detail, href }] }` (references capped at 50).
- **Errors:** `FORBIDDEN`, `NOT_FOUND` (unknown or trashed file).

### view_media

- **Purpose:** inspect a file's **actual image content**.
- **Kind:** read-only. **Capability:** `media.view`. **Permission:** `media.read`.
- **Input:** `mediaId` (required).
- **Output:** images up to 4 MB are returned as a real MCP `image` content block (base64 + MIME type) alongside the structured envelope `{ asset, imageContent: { mimeType, sizeBytes, width, height } }`. Larger images and non-images return `{ asset, imageContent: null, limitation }` — use `asset.url` to view/download those. Clients whose transport cannot render MCP image content should fall back to the URL (or external download) and say so.
- **Errors:** `FORBIDDEN`, `NOT_FOUND`.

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
- **Kind:** mutating (media library only). **Capability:** `media.folder_manage`. **Permission:** `media.folder_manage`.
- **Input (strict):** `name` (required 1–120), `parentId?`.
- **Output data:** `{ id, name, path, parentId }`.
- **Errors:** `VALIDATION_ERROR` (invalid name, duplicate sibling, trashed parent).

### upload_media

- **Purpose:** upload a file's **actual bytes** into the library through
  the existing pipeline (extension/MIME allowlists, content-signature
  verification against the real bytes — the declared MIME type is never
  trusted — and size limits from media settings). The bytes land in the
  configured storage provider (LOCAL/S3) via the Media Manager upload
  service; if the database write fails, the stored object is removed, so
  no orphans are left. Never deletes anything and never modifies a product.
- **Kind:** mutating (media library only). **Capability:** `media.upload`. **Permission:** `media.write`.
- **Input (strict):** `filename` (required ≤300), `contentBase64`
  (required, bounded — the transport encoding for the real file bytes; a
  URL is **not** accepted here), `mimeType?` (declared; corrected from
  content sniffing with a warning when it disagrees), `folderId?`
  (destination folder; absent/null = root), `altText?` (≤200),
  `description?` (≤500, stored as alt text when `altText` is absent),
  `idempotencyKey?` (≤200, echoed back; retries are deduplicated by
  content — see below).
- **Retry safety:** uploading the same bytes under the same filename into
  the same folder returns the existing asset with `deduplicated: true`
  instead of creating a `name (1).ext` duplicate — safe to retry after a
  network interruption. The same bytes under a different name/folder are
  a legitimate separate file.
- **Output data:** `{ id, filename, originalFilename, mimeType, extension, sizeBytes, folderId, url, storageProvider, checksum, altText, width, height, deduplicated, warnings: [...] }`. Use `id`/`url` in product-media proposals.
- **Errors:** `FORBIDDEN` (no `media.write`), `VALIDATION_ERROR` (empty/undecodable content, type not allowed, content mismatch, too large, unknown/trashed folder), `INTERNAL_ERROR` (storage or database failure — nothing is stored in that case; safe to retry).

### upload_media_batch

- **Purpose:** upload the actual bytes of 1–10 files in one call, into one destination folder, through the same pipeline as `upload_media`.
- **Kind:** mutating (media library only). **Capability:** `media.upload`. **Permission:** `media.write`.
- **Input (strict):** `folderId?`, `files[]` (1–10 of `{ filename, contentBase64, mimeType?, altText?, description? }`).
- **Output data:** `{ folderId, results: [{ filename, success: true, data: {...upload_media output} } | { filename, success: false, error: { code, message } }], succeeded, failed }`. Files are independent: one failure never discards the others, and nothing fails silently — call again to retry only the failed entries.
- **Errors:** `FORBIDDEN`, `VALIDATION_ERROR` (empty batch or >10 files).

### upload_media_from_url

- **Purpose:** import an external http(s) image URL via the existing
  SSRF-safe importer (DNS/private-IP blocking, redirect re-validation,
  timeouts, size and signature checks).
- **Kind:** mutating (media library only). **Capability:** `media.upload`. **Permission:** `media.write`.
- **Input (strict):** `url` (required, absolute http(s) ≤2000), `folderId?`,
  `filename?`.
- **Output data:** `{ id, filename, url, mimeType, sizeBytes, folderId, sourceUrl }`.
- **Errors:** `VALIDATION_ERROR` (unsafe URL, blocked private/reserved IP,
  oversized, bad signature, safe-fetch failures).

### move_media

- **Purpose:** move 1–50 assets to a folder (or root) through the Media
  Manager move operation (storage objects move with the records; name
  collisions in the destination are rejected before anything moves).
- **Kind:** mutating (media library only). **Capability:** `media.move`. **Permission:** `media.move`.
- **Input (strict):** `assetIds[]` (1–50), `folderId?` (null/absent = root).
- **Output data:** `{ moved: [{ id, filename, url, folderId }] }`. All-or-nothing per call: validation failures move nothing.
- **Errors:** `FORBIDDEN` (no `media.move`), `VALIDATION_ERROR` (trashed source, name collision, unknown id/folder).

### rename_media

- **Purpose:** rename an existing media file. Identity, folder, references, and product links are preserved; the physical storage object is moved by the Media Manager rename service and owner references are rewritten to the new URL.
- **Kind:** mutating (media library only). **Capability:** `media.rename`. **Permission:** `media.rename`.
- **Input (strict):** `mediaId` (required), `newFilename` (required ≤300; omitting the extension keeps the current one, a different extension must be equivalent — the file type never changes).
- **Output data:** the updated public asset (same shape as `list_media` items).
- **Errors:** `FORBIDDEN` (no `media.rename`), `NOT_FOUND`, `CONFLICT` (name already taken in the folder), `VALIDATION_ERROR` (invalid name, type-changing rename, trashed file).

### rename_folder

- **Purpose:** rename an existing media folder. The folder id and hierarchy are preserved; the whole storage prefix moves and subtree paths/references are rewritten by the Media Manager.
- **Kind:** mutating (media library only). **Capability:** `media.folder_manage`. **Permission:** `media.folder_manage`.
- **Input (strict):** `folderId` (required), `newName` (required ≤120).
- **Output data:** `{ id, name, path, parentId }`.
- **Errors:** `FORBIDDEN` (no `media.folder_manage`), `NOT_FOUND`, `CONFLICT` (sibling folder/file with that name), `VALIDATION_ERROR` (invalid name).

### media_batch

- **Purpose:** perform multiple media operations in **one** MCP call (max 25), in declared order, through the exact same handlers/services and per-operation permission checks as the individual tools — never a second business-logic path, and never a permission bypass.
- **Kind:** mutating (media library only). **Capability:** `media.batch`. **Permissions:** checked per operation (see types below).
- **Input (strict):** `{ operations: [...], stop_on_error?: boolean }`. Each operation: `{ operation_id, type, arguments?, depends_on? }` where `operation_id` is unique within the batch (`[A-Za-z0-9_-]{1,64}`) and `type` is one of `list_media`, `search_media`, `list_media_folders`, `get_media_folder`, `get_media`, `upload_media`, `create_media_folder`, `rename_media`, `rename_folder`, `move_media`. `arguments` match the corresponding individual tool (e.g. `upload_media` takes `filename`, `contentBase64`, `folderId?`, …; `move_media` takes `mediaId` or `assetIds[]` plus `folderId?`).
- **Operation references:** any whole-string argument value of the form `$operation_id` (that operation's primary id) or `$operation_id.field.path` (e.g. `$mk.id`, `$up.id`, `$mv.moved.0.id`, `$ren.filename`) is resolved from an **earlier** operation's result before that operation runs. `depends_on` declares ordering dependencies without a value reference. References to unknown, later, or self operations — and duplicate `operation_id`s — fail the whole batch with `VALIDATION_ERROR` **before anything executes**. (Argument strings starting with `$` followed by word characters are reserved for references.)
- **Execution:** the full structure is validated first; then operations run in order, each with its own permission check. `stop_on_error: true` stops after the first failure (remaining operations are `skipped` with code `SKIPPED`); `false` (default) continues with independent operations. An operation whose dependency failed or was skipped is **never** executed — it is reported `skipped` with code `DEPENDENCY_FAILED`. Batches are **not atomic** across storage+database: successful operations stand, failed uploads are cleaned up by the Media Manager services (no orphaned objects or dangling records), and upload retries are deduplicated by content, so a failed batch can be safely re-run.
- **Output data:** `{ status: "success" | "partial_success" | "failed", total, succeeded, failed, results: [{ operation_id, type, status: "success" | "failed" | "skipped", data?, error?: { code, message } }] }` (`failed` counts failed + skipped). Never trust the batch `status` alone — inspect per-operation results.
- **Errors:** whole-batch `VALIDATION_ERROR` for malformed structure (nothing executed); per-operation errors carry the same codes as the individual tools (`FORBIDDEN`, `NOT_FOUND`, `CONFLICT`, `VALIDATION_ERROR`, …).

**End-to-end batch example** (create folder → upload into it → rename → inspect):

```json
{
  "operations": [
    { "operation_id": "mk", "type": "create_media_folder", "arguments": { "name": "Summer 2026" } },
    { "operation_id": "up", "type": "upload_media", "arguments": { "filename": "hero.png", "contentBase64": "<base64 of the actual file bytes>", "mimeType": "image/png", "folderId": "$mk.id" } },
    { "operation_id": "ren", "type": "rename_media", "arguments": { "mediaId": "$up.id", "newFilename": "summer-hero.png" } },
    { "operation_id": "insp", "type": "get_media", "arguments": { "mediaId": "$up.id" } }
  ],
  "stop_on_error": false
}
```

Representative response `data`:

```json
{
  "status": "success", "total": 4, "succeeded": 4, "failed": 0,
  "results": [
    { "operation_id": "mk", "type": "create_media_folder", "status": "success", "data": { "id": "fld_123", "name": "Summer 2026", "path": "Summer 2026", "parentId": null } },
    { "operation_id": "up", "type": "upload_media", "status": "success", "data": { "id": "med_456", "filename": "hero.png", "folderId": "fld_123", "url": "https://…/media/Summer%202026/hero.png", "width": 1200, "height": 800, "deduplicated": false, "warnings": [] } },
    { "operation_id": "ren", "type": "rename_media", "status": "success", "data": { "id": "med_456", "filename": "summer-hero.png", "folderId": "fld_123" } },
    { "operation_id": "insp", "type": "get_media", "status": "success", "data": { "asset": { "id": "med_456", "filename": "summer-hero.png", "folderName": "Summer 2026" }, "folderPath": "Summer 2026", "references": [] } }
  ]
}
```

The resulting media id (`med_456`) is then used exactly like any uploaded asset: `prepare_product_media_update { productId, images: [{ url: "<asset url>", alt: "…" }] }` → human approval. Batch results are deliberately compact — use `list_media`/`search_media` pagination inside batches rather than pulling whole libraries.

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
2. Either import the candidate URL (`upload_media_from_url`, SSRF-safe), **or download the image outside BMS and upload its actual bytes**: `upload_media {filename:"red-shoe.jpg", contentBase64:<base64 of the downloaded file>, mimeType:"image/jpeg", folderId:<optional>}` → `{ id, url, width, height, ... }`. (Sending a URL to `upload_media` does not upload anything; use the bytes.)
3. `prepare_product_media_update {productId, images:[{url:<library url from step 2>, alt:"…", source:{…}}]}` → proposal + preview. Uploading alone never changes the product.
4. Administrator approves in `/approvals`; `updateProductMedia` applies it. No media is ever deleted by the agent.

**Browse & inspect before uploading:**

1. `list_media_folders {}` → folder tree with counts; `get_media_folder {folderId}` → subfolders/breadcrumbs.
2. `list_media {folderId, mimeType:"image/*", pageSize:25}` / `search_media {query:"..."}` → paginated public metadata (`id`, filenames, MIME, size, dimensions, folder, `url`).
3. `view_media {mediaId}` → actual image content (MCP image block, ≤4 MB) or metadata + URL with a stated limitation; `get_media {mediaId}` → full metadata + owning-record references.
4. Tidy up in the same call when useful: `rename_media {mediaId, newFilename}`, `rename_folder {folderId, newName}`, `move_media {assetIds, folderId}` — or chain folder creation, upload, rename, move, and inspection in one `media_batch` call (see its section).
