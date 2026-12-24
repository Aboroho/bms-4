# Catalogue module

How a product is stored, priced, pictured and edited. This is the reference for
anyone touching `src/features/catalogue`, the two product pages, or the public
catalogue the ecommerce storefront reads.

## A. Data model

`Product` is the catalogue record. A `REGULAR` product owns exactly one implicit
`StockItem` (no `ProductVariant` row); a `VARIANT` product owns one variant per
attribute combination, and each variant owns exactly one `StockItem`.

That stock item is the sellable unit — the thing an order line, purchase line,
transfer line or price tag points at — and it holds two kinds of data:

- **Projections**: `listPrice`, `sellingPrice`, `discountPrice`, `imageUrl`.
  Never written by hand. They are derived from the product and its variant by
  `application/pricing-sync.ts`.
- **Facts**: `currentCost` and `lowStockThreshold`. Set deliberately, one writer
  each, and never derived.

Variant columns (`sellingPrice`, `discountPrice`, `discountDisabled`,
`lowStockThreshold`, `imageUrl`) hold **overrides only**. `NULL` means "inherit
from the product"; the form and the quick-edit dialogs submit an empty field as
`null`, never as `0`, so a variant cannot accidentally freeze an old price.

### Migration `20261219100000_catalogue_module`

Applied to existing data, in this order:

1. `ProductVariant.cost` → the variant's `StockItem.currentCost` (only when the
   stock item has no cost yet), then the column is dropped.
2. `Product.shortDescription` = `LEFT(BTRIM(description), 200)` when the product
   has a description and no short one.
3. `Attribute.supportsImages` = true **only** for attributes that already have
   at least one value photo. A size never contributes a photo retroactively.
4. `ProductAttribute.imagePriority` from the global attribute `position`, so the
   photo a product shows today is the photo it keeps showing.

Timestamps (`archivedAt`), identity (`baseSku`, `barcode`) and history are
untouched. Statement separators inside `--` comments are commas, because the
repository's migration adapter splits on `;`.

## B. Commands and permissions

| Concern | Single writer | Gate |
| --- | --- | --- |
| List / selling / discount price, inherited image | `application/pricing-sync.ts` → `syncStockItemProjections` | — |
| `StockItem.currentCost` | `commands/set-stock-item-cost.ts` | `costs.edit` |
| Whole form | `commands/update-product.ts` (version-checked) | `products.edit` |
| Whole form, create | `commands/create-product.ts` | `products.create` |

`costs.view` and `costs.edit` are separate rights: a storekeeper may read what an
item cost without being able to rewrite the number every future order snapshots.
`redactCosts` strips `currentCost` from both `stockItems` and each
`variants[].stockItem`; hiding a button is never the protection.

Focused editors (`update-product-pricing`, `update-variant-pricing`,
`update-variant-bulk`, `update-product-classification`,
`update-product-stock-policy`, `update-product-content`, `update-product-media`,
`update-variant-media`, `set-attribute-image-priority`) all:

- load through `loadProductForQuickEdit` and bump `version` (`bumpProductVersion`),
  so a stale full form cannot silently undo them;
- treat `undefined` as "leave this field alone" and `null` as "clear it";
- record an activity entry with a reason for anything a person would ask about
  later (price, cost, classification, publication).

## C. Pricing and stock policy

`domain/pricing.ts` resolves one price pair from a product and an optional
variant:

- `sellingPrice = variant.sellingPrice ?? product.sellingPrice`
- `discountPrice = discountDisabled ? null : variant.discountPrice ?? product.discountPrice`
- the discount is honoured only when it is **below** the selling price it would
  apply to; otherwise the item sells at the selling price.
- a blank string is "not set", never zero.

`domain/stock-policy.ts` resolves the low-stock threshold the same way: the item
override wins, the product default is the fallback, and neither means no warning.

## D. Images and the public catalogue

`domain/image-inheritance.ts` is the only place that decides which photo an item
shows:

1. the variant's own image;
2. else a photo on one of its attribute values, ordered by the **product's**
   `imagePriority` (not the global attribute order), and only for attributes with
   `supportsImages`;
3. else the product's primary image;
4. else the legacy stock-item image, if one was saved before attribute photos
   existed. The projection never writes `null` over it.

The same module feeds the product page, the order picker, the purchase picker,
the flat SKU search and the ecommerce API (`toCatalogueItem`, with a strict cache
schema; 30 s for products, 300 s for categories and brands). The meta feed CSV
is `id,title,description,availability,condition,price,link,image_link,additional_image_link,brand`,
with `description = shortDescription ?? description`.

## E. Screens and verification

- `/products` — list with status/type/stock filters.
- `/products/new`, `/products/[id]/edit` — sectioned form (`FormSection`), variant
  matrix generated from the selected attributes, prices left blank to inherit,
  cost fields only for `costs.edit`.
- `/products/[id]` — tabs: Overview, Variants & pricing, Inventory,
  Content & media, Ecommerce, Activity. Variants render as a table from `md` up
  and as cards on phones; the table keeps identifiers on one line and carries the
  price source under the variant name so every column fits its card.
- `/catalogue/setting` (formerly `/settings/catalog`, now redirecting) — Categories / Brands / Attributes tabs: an expandable category tree with cycle-safe moves, brand management, and attribute/value management with image support per attribute. Attribute values delete only when no product variant is built from them; automatically propagated product option links are removed together with the value.

Verified on a production build in a real browser at 320, 390, 768 and 1280 px:
zero horizontal overflow, no text below 12 px, no error boundary on any catalogue
route. Test suites: 427 unit (1 skipped), 398 integration, 90 UI, 83 browser E2E
(1 skipped) plus 2 courier specs.

## F. Catalogue improvements (rich content, media rules, attributes, size guides, site-scoped reviews)

### Rich descriptions

- `Product.descriptionContent` (Json) stores the structured TipTap document the
  editor produces; `Product.descriptionHtml` (Text) stores the HTML rendered
  **server-side** by `features/catalogue/domain/rich-content.ts` from an
  allowlist of nodes/marks and passed through `src/lib/rich-text/sanitize.ts`.
  Clients never send HTML and the sanitized `descriptionHtml` is the only HTML
  ever rendered (product detail page and the public API).
- The legacy plain-text `Product.description` is preserved: updates that omit
  it leave it untouched, and when rich content is saved without one, a
  plain-text projection is derived into it. Storefronts render
  `descriptionHtml` when present, else fall back to `description`.
- Images inside rich content are regular uploaded assets (`/api/uploads/…`)
  or http(s) URLs. `data:` URLs are rejected — base64 is never embedded.

### Primary image and gallery

`features/catalogue/domain/media.ts` owns one rule, applied by every write
path (`createProduct`, `updateProduct`, `updateProductMedia`): the primary
image is explicit and always a member of the gallery. An explicit primary
missing from the gallery is added to it; `null` removes the primary; an
**absent** primary keeps the stored one only while it remains in the gallery.
A gallery image is **never** silently promoted to primary. The gallery order is
the submitted array order and the shared limit is `MAX_IMAGES_PER_PRODUCT` (12,
`domain/constants.ts`) — the same constant the zod schema and the form use.
Variant → attribute → product image inheritance is unchanged.

### Category-scoped product attributes

Separate concepts, deliberately:

1. **Variant attributes** (`Attribute`/`AttributeValue`) — purchasable axes.
2. **Product attributes** (`CategoryAttribute` + `CategoryAttributeOption` +
   `ProductCategoryAttribute`) — reusable, category-specific, filterable fields
   like Material/Closure/Sole, managed with `catalog.attributes.manage` (the
   product form has a "Manage fields" dialog) and validated server-side against
   the product's own category. Moving a product to another category prunes the
   old category's values.
3. **Specifications** (`ProductSpecification`) — free-form label/value, not
   filterable.

### Size guides

`CategorySizeGuide` holds a reusable chart (`{columns, rows}` JSON) per
category (`catalog.categories.manage`); `Product.sizeGuideOverride` overrides
it per product with the same validated shape (`domain/size-guide.ts`, incl. a
footwear EU/UK/US/foot-length-cm preset). Guides are informational — the
purchasable sizes remain variant attributes and are never affected.
`resolveEffectiveSizeGuide` resolves override → category → none and tolerates
invalid stored JSON.

### Additional product information

Customer-facing dimensions (`productLengthMm/WidthMm/HeightMm`, `capacityMl`,
`strapDropMm`) are separate from the shipping package dimensions;
`countryOfOrigin` (made-in, distinct from brand country and supplier) and
optional warranty (`warrantyMonths`, `warrantyDetails`) are informational — no
tax rates or statutory policy are stored on products.

### Site-scoped product reviews (BMS)

The product details page has a **Reviews** tab (`ecommerce.view`, enforced
server-side in `getProductReviewsAcrossSites`). It reuses the existing
`EcommerceProductReview` system and renders one fully separated section per
storefront: figures (average, approved count, distribution) are scoped to the
(product, site) pair and computed from **approved reviews only**, never
combined across sites. Pending/rejected entries and per-status counts are
staff-only moderation state; each section links to the existing per-site
moderation page `/ecommerce/site/[siteId]/reviews`. The public API keeps its
approved-only summaries and rejects products not published on the requesting
site.

### Form organization

The product form is organized into seven numbered, individually collapsible
sections rendered through one shared `FormSection` component, with a sticky
desktop section navigation (hidden on phones): 1 Basic information, 2 Primary
image and gallery, 3 Short and long descriptions (both rich text, the short
one capped at 400 plain-text characters), 4 Variants and options (including
the Stock alert subsection with the default low-stock threshold), 5 Pricing,
6 Product attributes, specifications and size guide (plus the Additional
information subsection with the actual product weight in grams), 7 SEO and
social metadata with a live search-result-style preview. The old
product-level inventory, purchasing and shipping fields were removed — stock
and supplier concerns live in the inventory and purchasing modules, not on
the product.
