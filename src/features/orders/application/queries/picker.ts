import 'server-only';

import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { ForbiddenError } from '@/lib/errors';
import { attributeImageMap, resolveStockItemImage } from '@/features/catalogue/shared';
import { getAvailability, getAvailabilityForStores } from '@/features/inventory/server';
import { resolveEffectivePricing } from '@/features/catalogue/domain/pricing';
import { resolveStoreScopes } from '@/lib/auth/store-scopes';
import type { SessionUser } from '@/lib/auth/session';


/**
 * Order product picker data (spec 7.4 C).
 *
 * Orders sell one variant at a time, so the picker works in two steps: base
 * products are listed first, then expanding one reveals its attribute axes
 * (Color, Size…) and the combination is resolved to exactly one variant. A
 * product with no attributes resolves straight to its single variant.
 */

export const ORDER_PICKER_PAGE_SIZE = 20;

/**
 * One attribute value as the picker shows it.
 *
 * `imageUrl` is the image attached to THIS product's own attribute value — the
 * product-specific record — and nothing else. It is null when no image is
 * attached to that value, and always null for an attribute that does not
 * support images. A value's picture is never borrowed from a variant that
 * happens to carry it: only what is genuinely attached to the value itself.
 */
export type PickerAxisValue = {
  id: string;
  value: string;
  imageUrl: string | null;
};

export type PickerAxis = {
  attributeId: string;
  name: string;
  values: PickerAxisValue[];
};

export type PickerVariant = {
  id: string;
  stockItemId: string | null;
  sku: string;
  label: string;
  sellingPrice: string;
  discountPrice: string | null;
  /** Unit price charged: the discount price when one exists. */
  unitPrice: string;
  imageUrl: string | null;
  isActive: boolean;
  /** Attribute value id per axis, used to resolve a chip combination. */
  attributeValueIds: string[];
};

export type PickerProduct = {
  id: string;
  title: string;
  baseSku: string;
  imageUrl: string | null;
  categoryName: string;
  brandName: string | null;
  /** Cheapest–dearest unit price across variants, for the list row. */
  priceRange: { min: string; max: string } | null;
  /** Product attributes and their configured active values, including non-selectable metadata. */
  attributes: PickerAxis[];
  /** Attributes that participate in resolving a selectable variant. */
  axes: PickerAxis[];
  variants: PickerVariant[];
};

const PICKER_SELECT = {
  id: true,
  title: true,
  baseSku: true,
  primaryImage: true,
  sellingPrice: true,
  discountPrice: true,
  category: { select: { name: true } },
  brand: { select: { name: true } },
  attributes: {
    // Ordered by the product's own image priority so the picker inherits photos
    // exactly the way the product page and stock items do.
    orderBy: [{ imagePriority: 'asc' }, { attributeId: 'asc' }],
    select: {
      attributeId: true,
      imagePriority: true,
      // The values carry the attribute-level photos a variant inherits from.
      values: { select: { attributeValueId: true, imageUrl: true } },
      attribute: {
        select: {
          name: true,
          supportsImages: true,
          values: { where: { isActive: true }, select: { id: true, value: true }, orderBy: { position: 'asc' } },
        },
      },
    },
  },
  variants: {
    where: { isActive: true },
    orderBy: { position: 'asc' },
    select: {
      id: true,
      sku: true,
      label: true,
      sellingPrice: true,
      discountPrice: true,
      discountDisabled: true,
      imageUrl: true,
      isActive: true,
      attributes: {
        orderBy: { attributeValue: { attribute: { position: 'asc' } } },
        select: { attributeValueId: true },
      },
    },
  },
  stockItems: {
    where: { isActive: true },
    select: { id: true, sku: true, sellingPrice: true, discountPrice: true, imageUrl: true, variantId: true, listPrice: true },
  },
} satisfies Prisma.ProductSelect;

type PickerRow = Prisma.ProductGetPayload<{ select: typeof PICKER_SELECT }>;

/**
 * One collapsed picker row: only what the unexpanded list renders.
 *
 * The list used to return the full `PickerProduct` for every row — every
 * variant's attribute links, every attribute value with its image, and every
 * stock item — even though a collapsed row shows the base SKU, one image and a
 * price. With 20 products a page that shipped the whole variant matrix of the
 * catalogue window to the client before anyone expanded a row. The full shape
 * is still produced by `orderPickerProduct` when a row is expanded (and by
 * cart hydration); the list now carries the small summary below.
 *
 * `priceRange` and `variantCount` are computed from exactly the units
 * `mapProduct` builds (active variants plus loose stock items), so the
 * collapsed price is unchanged. `singleVariantPrice` and `imageUrl` preserve
 * the collapsed single-unit presentation: when the product has exactly one
 * sellable unit, the row shows that unit's price (and struck-through list
 * price when discounted) and its image. The attribute-image step of image
 * inheritance is the one part deferred to expansion, as §5F requires.
 */
export type PickerProductSummary = {
  id: string;
  title: string;
  baseSku: string;
  imageUrl: string | null;
  categoryName: string;
  brandName: string | null;
  /** Cheapest–dearest unit price across sellable units, for the list row. */
  priceRange: { min: string; max: string } | null;
  /** Sellable unit count (active variants + loose stock items). */
  variantCount: number;
  /** The one unit's prices when the product has exactly one sellable unit. */
  singleVariantPrice: { unitPrice: string; sellingPrice: string; discountPrice: string | null } | null;
};

const PICKER_SUMMARY_SELECT = {
  id: true,
  title: true,
  baseSku: true,
  primaryImage: true,
  sellingPrice: true,
  discountPrice: true,
  category: { select: { name: true } },
  brand: { select: { name: true } },
  // Variant prices (for the row price range) and images (for the single-unit
  // row image) only: no attribute links, labels or SKUs. The variant id is
  // kept so stock items can be matched to their variant exactly as the full
  // mapping does.
  variants: {
    where: { isActive: true },
    select: { id: true, sellingPrice: true, discountPrice: true, discountDisabled: true, imageUrl: true },
  },
  stockItems: {
    where: { isActive: true },
    select: { id: true, variantId: true, sellingPrice: true, discountPrice: true, imageUrl: true },
  },
} satisfies Prisma.ProductSelect;

type PickerSummaryRow = Prisma.ProductGetPayload<{ select: typeof PICKER_SUMMARY_SELECT }>;

function mapProductSummary(product: PickerSummaryRow): PickerProductSummary {
  const itemByVariant = new Map(product.stockItems.filter((item) => item.variantId).map((item) => [item.variantId!, item]));
  /*
   * Every unit's prices come from the one catalogue pricing policy
   * (`resolveEffectivePricing`): variant overrides, inherited product
   * selling/discount, an explicit `discountDisabled`, and the rule that a
   * discount at or above the selling price is not honoured. The picker used
   * to re-derive prices inline, which missed the inherited product discount
   * (charging full selling where the storefront charged the discount) and
   * honoured stale variant discounts at or above list.
   */
  const units = [
    ...product.variants.map((variant) => {
      const item = itemByVariant.get(variant.id);
      const pricing = resolveEffectivePricing(product, variant);
      return {
        unitPrice: pricing.effectivePrice.toString(),
        sellingPrice: pricing.sellingPrice.toString(),
        discountPrice: pricing.discountPrice?.toString() ?? null,
        imageUrl: item?.imageUrl ?? variant.imageUrl ?? product.primaryImage,
      };
    }),
    ...product.stockItems
      .filter((item) => !item.variantId)
      .map((item) => {
        const pricing = resolveEffectivePricing(product, null);
        return {
          unitPrice: pricing.effectivePrice.toString(),
          sellingPrice: pricing.sellingPrice.toString(),
          discountPrice: pricing.discountPrice?.toString() ?? null,
          imageUrl: item.imageUrl ?? product.primaryImage,
        };
      }),
  ];
  const prices = units.map((unit) => Number(unit.unitPrice)).filter((value) => Number.isFinite(value));
  const priceRange =
    prices.length > 0
      ? { min: Math.min(...prices).toFixed(2), max: Math.max(...prices).toFixed(2) }
      : { min: product.sellingPrice.toString(), max: product.sellingPrice.toString() };
  const only = units.length === 1 ? units[0]! : null;
  return {
    id: product.id,
    title: product.title,
    baseSku: product.baseSku,
    imageUrl: only ? only.imageUrl : product.primaryImage,
    categoryName: product.category.name,
    brandName: product.brand?.name ?? null,
    priceRange,
    variantCount: units.length,
    singleVariantPrice: only
      ? { unitPrice: only.unitPrice, sellingPrice: only.sellingPrice, discountPrice: only.discountPrice }
      : null,
  };
}

function mapProduct(product: PickerRow): PickerProduct {
  const itemByVariant = new Map(product.stockItems.filter((item) => item.variantId).map((item) => [item.variantId!, item]));
  // Inheritance is applied here, once, so the picker, the order line and the
  // printed paperwork all show the same picture: variant -> attribute -> product.
  const attributeImages = attributeImageMap(product.attributes);
  const productImage = product.primaryImage;

  const variantRows: PickerVariant[] = product.variants.map((variant) => {
    const item = itemByVariant.get(variant.id);
    // Canonical catalogue pricing — the same resolution the StockItem price
    // projection is synced from, so picker, storefront and order creation can
    // never disagree about what a variant costs.
    const pricing = resolveEffectivePricing(product, variant);
    return {
      // The variant id is the line identity; the stock item is what gets reserved.
      id: variant.id,
      stockItemId: item?.id ?? null,
      sku: variant.sku,
      label: variant.label,
      sellingPrice: pricing.sellingPrice.toString(),
      discountPrice: pricing.discountPrice?.toString() ?? null,
      unitPrice: pricing.effectivePrice.toString(),
      imageUrl: resolveStockItemImage({
        stockItemImage: item?.imageUrl,
        variant: {
          imageUrl: variant.imageUrl,
          attributeValueIds: variant.attributes.map((attribute) => attribute.attributeValueId),
        },
        attributeImages,
        productImage,
      }),
      isActive: variant.isActive,
      attributeValueIds: variant.attributes.map((attribute) => attribute.attributeValueId),
    };
  });

  // REGULAR products have no ProductVariant row: their single stock item is the
  // sellable unit, presented here as a "Default" variant so the picker has one
  // uniform shape.
  const looseItems = product.stockItems.filter((item) => !item.variantId);
  const loosePricing = resolveEffectivePricing(product, null);
  const variants: PickerVariant[] = [
    ...variantRows,
    ...looseItems.map((item) => ({
      id: `stock-${item.id}`,
      stockItemId: item.id,
      sku: item.sku,
      label: 'Default',
      sellingPrice: loosePricing.sellingPrice.toString(),
      discountPrice: loosePricing.discountPrice?.toString() ?? null,
      unitPrice: loosePricing.effectivePrice.toString(),
      imageUrl: item.imageUrl ?? productImage,
      isActive: true,
      attributeValueIds: [],
    })),
  ];

  const prices = variants.map((variant) => Number(variant.unitPrice)).filter((value) => Number.isFinite(value));
  // Products always have at least one variant row (REGULAR products own a
  // Default variant), so the range is simply min..max of the unit prices.
  const priceRange =
    prices.length > 0
      ? { min: Math.min(...prices).toFixed(2), max: Math.max(...prices).toFixed(2) }
      : { min: product.sellingPrice.toString(), max: product.sellingPrice.toString() };
  /*
   * The image attached to one of this product's attribute values. The
   * product-specific records (`attribute.values`) already carry the URL — it was
   * simply dropped on the way to the client. An attribute that does not support
   * images never reports one, whatever happens to be stored against it, and a
   * value with no image of its own reports null so the option renders with no
   * swatch at all. Nothing here reads a variant's picture.
   */
  const valueImageOf = (attribute: PickerRow['attributes'][number], attributeValueId: string): string | null => {
    if (!attribute.attribute.supportsImages) return null;
    return attribute.values.find((entry) => entry.attributeValueId === attributeValueId)?.imageUrl ?? null;
  };

  /*
   * Only the values a real, active, sellable variant actually uses are offered.
   *
   * The axes used to be built from every active value of the attribute's GLOBAL
   * definition, so a product whose real variants are only Black and Red still
   * offered Blue and Orange simply because those exist in the shared attribute
   * list — and picking one led nowhere. Filtering happens here, in the read
   * model, rather than by hiding options in CSS, so the client is never sent a
   * value it must not show. A retired variant, and one with no active stock
   * item, cannot be sold and so contributes nothing.
   */
  const sellableValueIds = new Set(
    variants.filter((variant) => variant.isActive && variant.stockItemId).flatMap((variant) => variant.attributeValueIds),
  );
  const axes = product.attributes
    .map((attribute) => ({
      attributeId: attribute.attributeId,
      name: attribute.attribute.name,
      values: attribute.attribute.values
        .filter((value) => sellableValueIds.has(value.id))
        .map((value) => ({ ...value, imageUrl: valueImageOf(attribute, value.id) })),
    }))
    .filter((axis) => axis.values.length > 0);
  // The picker cards need every value configured for THIS product, including
  // descriptive attributes that are not used to resolve a variant.
  const attributes = product.attributes.map((attribute) => ({
    attributeId: attribute.attributeId,
    name: attribute.attribute.name,
    values: attribute.attribute.values
      .filter((value) => attribute.values.some(({ attributeValueId }) => attributeValueId === value.id))
      .map((value) => ({ ...value, imageUrl: valueImageOf(attribute, value.id) })),
  }));

  return {
    id: product.id,
    title: product.title,
    baseSku: product.baseSku,
    imageUrl: product.primaryImage,
    categoryName: product.category.name,
    brandName: product.brand?.name ?? null,
    priceRange,
    attributes,
    // Axes only make sense when variants actually vary by them. Keep the
    // established all-active-value axis data for selection; `attributes` above
    // is the product-specific list rendered on the mobile card.
    axes: axes.length > 0 && variants.length > 1 ? axes : [],
    variants,
  };
}

export async function listOrderPickerProducts(params: {
  q?: string;
  categoryId?: string;
  brandId?: string;
  availability?: 'IN_STOCK' | 'OUT_OF_STOCK';
  storeId: string | null;
  page: number;
  pageSize?: number;
}): Promise<{ rows: PickerProductSummary[]; total: number; page: number; pageCount: number }> {
  const pageSize = Math.min(Math.max(params.pageSize ?? ORDER_PICKER_PAGE_SIZE, 1), 50);
  /*
   * Availability is part of the database predicate, applied BEFORE pagination
   * and counting — it used to filter only the returned page, so an
   * "In stock" search returned short pages and a total that included the
   * out-of-stock products it had just hidden. The sellable units are exactly
   * the ones the full mapping builds: active loose stock items plus items of
   * ACTIVE variants. Only the selected store's AVAILABLE balance counts —
   * never a cross-store sum — and only a positive balance is "in stock".
   * Without a selected store availability cannot be judged, so the filter is
   * not applied (and never silently treated as zero stock everywhere).
   */
  const availableSellableItem: Prisma.StockItemWhereInput | null =
    params.availability && params.storeId
      ? {
          isActive: true,
          balances: { some: { storeId: params.storeId, bucket: 'AVAILABLE', quantity: { gt: 0 } } },
          OR: [{ variantId: null }, { variant: { isActive: true } }],
        }
      : null;
  const where: Prisma.ProductWhereInput = {
    status: 'ACTIVE',
    // A product is sellable when it has an active stock item either through a
    // variant (VARIANT products) or directly (REGULAR products). With an
    // availability filter the same relation also carries the stock predicate:
    // IN_STOCK needs an available sellable item; OUT_OF_STOCK needs a sellable
    // product with none.
    ...(availableSellableItem && params.availability === 'IN_STOCK'
      ? { stockItems: { some: availableSellableItem } }
      : availableSellableItem
        ? {
            AND: [
              { stockItems: { some: { isActive: true } } },
              { NOT: { stockItems: { some: availableSellableItem } } },
            ],
          }
        : { stockItems: { some: { isActive: true } } }),
    /*
     * One search vocabulary on every layout: product title, base SKU, variant
     * SKU and stock-item SKU. The desktop picker used to match only title and
     * base SKU — so its "Search by product name or SKU" box silently found
     * nothing for a variant SKU — while the phone picker matched SKUs only and
     * could not find a product by name at all. Both now run this predicate.
     */
    ...(params.q
      ? {
          OR: [
            { title: { contains: params.q, mode: 'insensitive' } },
            { baseSku: { contains: params.q, mode: 'insensitive' } },
            { variants: { some: { isActive: true, sku: { contains: params.q, mode: 'insensitive' } } } },
            { stockItems: { some: { isActive: true, sku: { contains: params.q, mode: 'insensitive' } } } },
          ],
        }
      : {}),
    ...(params.categoryId ? { categoryId: params.categoryId } : {}),
    ...(params.brandId ? { brandId: params.brandId } : {}),
  };

  // Collapsed rows only: the full variant/attribute detail is loaded by
  // `orderPickerProduct` when a row is expanded (see PickerProductSummary).
  const [products, total] = await Promise.all([
    prisma.product.findMany({
      where,
      skip: (Math.max(params.page, 1) - 1) * pageSize,
      take: pageSize,
      orderBy: { title: 'asc' },
      select: PICKER_SUMMARY_SELECT,
    }),
    prisma.product.count({ where }),
  ]);

  const rows = products.map(mapProductSummary);

  return {
    page: Math.max(params.page, 1),
    pageCount: Math.max(1, Math.ceil(total / pageSize)),
    total,
    rows,
  };
}

/** One product with its axes and variants, used when a row is expanded. */
export async function orderPickerProduct(productId: string): Promise<PickerProduct | null> {
  const product = await prisma.product.findFirst({
    where: { id: productId, status: 'ACTIVE' },
    select: PICKER_SELECT,
  });
  return product ? mapProduct(product) : null;
}

/** Available stock per stock item at the order's store, for stepper limits. */
export async function pickerAvailability(user: SessionUser, stockItemIds: string[], storeId: string | null): Promise<Record<string, number>> {
  if (stockItemIds.length === 0) return {};
  /*
   * The store is validated against the caller's stock-visibility scope
   * (order-creation ∪ stock-view, active stores only) before any figure is
   * read: a client-supplied store id is never trusted, even from a direct
   * server-action call. Inactive/deleted stores are absent from both scopes.
   */
  if (storeId) {
    const scopes = await resolveStoreScopes(user);
    if (!scopes.visibleStoreIds.includes(storeId)) {
      throw new ForbiddenError('You are not assigned to that store for stock viewing.');
    }
  }
  /*
   * Every requested id gets an entry, zero included. Returning only the ids that
   * happen to own a balance row left the rest absent, and an absent id is
   * indistinguishable from an unanswered one — the picker then rendered
   * "Pre-order" for items it simply had not heard back about. An explicit zero
   * means "asked and answered".
   */
  const result: Record<string, number> = {};
  for (const id of stockItemIds) result[id] = 0;
  if (!storeId) return result;
  const availability = await getAvailability(storeId, stockItemIds);
  for (const id of stockItemIds) result[id] = availability.get(id)?.available ?? 0;
  return result;
}

/** Availability for one stock item in both scopes the order picker reports. */
export type PickerStockScope = {
  /** AVAILABLE in the currently selected order-creation store only. */
  store: number;
  /** AVAILABLE across the deduplicated order-creation + stock-visibility union. */
  visible: number;
};

/**
 * Two availability figures per stock item for the order picker.
 *
 * The first number is the selected store alone — deliberately NOT the sum of
 * every order-creation store, because that is the shelf the goods will be
 * picked from. The second is the combined visible scope the user is permitted
 * to draw from. Both are resolved and authorized on the server; only AVAILABLE
 * counts as fulfillable, so booked, in-air and incoming transit never inflate
 * either figure.
 */
export async function pickerStockScopes(
  user: SessionUser,
  stockItemIds: string[],
  storeId: string | null,
): Promise<Record<string, PickerStockScope>> {
  const ids = [...new Set(stockItemIds.filter(Boolean))];
  const result: Record<string, PickerStockScope> = {};
  if (ids.length === 0) return result;
  for (const id of ids) result[id] = { store: 0, visible: 0 };

  const scopes = await resolveStoreScopes(user);
  if (storeId) {
    // The selected store must be one this user may actually take orders from.
    if (!scopes.orderStoreIds.includes(storeId)) {
      throw new ForbiddenError('You are not assigned to that store for order creation.');
    }
    const lookup = await getAvailability(storeId, ids);
    for (const id of ids) result[id]!.store = lookup.get(id)?.available ?? 0;
  }
  if (scopes.visibleStoreIds.length > 0) {
    const lookup = await getAvailabilityForStores(scopes.visibleStoreIds, ids);
    for (const scopeStoreId of scopes.visibleStoreIds) {
      for (const id of ids) result[id]!.visible += lookup.get(scopeStoreId, id).available;
    }
  }
  return result;
}

/** Most cart items one batched hydration call will look at. */
export const CART_HYDRATION_LIMIT = 100;

/** Current, server-authoritative information for one cart stock item. */
export type HydratedCartPickerItem = {
  stockItemId: string;
  /**
   * OK: orderable line data. INACTIVE: the stock item, its variant or its
   * product is no longer sellable. INVALID: the id does not exist at all.
   */
  status: 'OK' | 'INACTIVE' | 'INVALID';
  /** Line identity for the order form (the variant id, or `stock-<id>` for regular products). */
  variantId: string | null;
  sku: string | null;
  productTitle: string | null;
  variantLabel: string | null;
  imageUrl: string | null;
  /** Current unit price — what the order line will actually charge. */
  unitPrice: string | null;
  listPrice: string | null;
  chips: string[];
  /** Owning product, so the form can load variant axes for in-place attribute editing. */
  productId: string | null;
  /** Selectable-axis selection (attributeId → attributeValueId) for this variant, when the product has axes. */
  attributeSelection: Record<string, string> | null;
};

/**
 * Batched hydration of cart items for order creation.
 *
 * One pass over the existing picker query logic — the same `PICKER_SELECT`
 * and `mapProduct` the picker itself uses — instead of one request per cart
 * item. Read-only: nothing is reserved and nothing is stored. Display
 * snapshots in the cart are ignored entirely; every price, title and image in
 * the answer is the CURRENT catalogue value, and unavailable ids come back
 * explicitly flagged so the form can surface them.
 */
export async function hydrateOrderCartItems(stockItemIds: string[]): Promise<HydratedCartPickerItem[]> {
  const ids = [...new Set(stockItemIds.filter(Boolean))].slice(0, CART_HYDRATION_LIMIT);
  if (ids.length === 0) return [];

  const items = await prisma.stockItem.findMany({
    where: { id: { in: ids } },
    select: {
      id: true,
      isActive: true,
      variantId: true,
      variant: { select: { isActive: true } },
      product: { select: { id: true, status: true, archivedAt: true } },
    },
  });
  const itemById = new Map(items.map((item) => [item.id, item]));

  const isSellable = (item: (typeof items)[number]) =>
    item.isActive &&
    item.product.status === 'ACTIVE' &&
    item.product.archivedAt === null &&
    (item.variantId === null || (item.variant?.isActive ?? false));

  const productIds = [...new Set(items.filter(isSellable).map((item) => item.product.id))];
  const products = productIds.length
    ? await prisma.product.findMany({ where: { id: { in: productIds } }, select: PICKER_SELECT })
    : [];
  const variantByStockItem = new Map<string, { product: PickerProduct; variant: PickerVariant }>();
  for (const row of products) {
    const mapped = mapProduct(row);
    for (const variant of mapped.variants) {
      if (variant.stockItemId) variantByStockItem.set(variant.stockItemId, { product: mapped, variant });
    }
  }

  return ids.map((stockItemId): HydratedCartPickerItem => {
    const item = itemById.get(stockItemId);
    if (!item) {
      return { stockItemId, status: 'INVALID', variantId: null, sku: null, productTitle: null, variantLabel: null, imageUrl: null, unitPrice: null, listPrice: null, chips: [], productId: null, attributeSelection: null };
    }
    if (!isSellable(item)) {
      return { stockItemId, status: 'INACTIVE', variantId: null, sku: null, productTitle: null, variantLabel: null, imageUrl: null, unitPrice: null, listPrice: null, chips: [], productId: null, attributeSelection: null };
    }
    const found = variantByStockItem.get(stockItemId);
    if (!found) {
      return { stockItemId, status: 'INACTIVE', variantId: null, sku: null, productTitle: null, variantLabel: null, imageUrl: null, unitPrice: null, listPrice: null, chips: [], productId: null, attributeSelection: null };
    }
    const { product, variant } = found;
    const chips = product.axes.flatMap((axis) =>
      axis.values.filter((value) => variant.attributeValueIds.includes(value.id)).map((value) => value.value),
    );
    const attributeSelection: Record<string, string> = {};
    for (const axis of product.axes) {
      const hit = axis.values.find((value) => variant.attributeValueIds.includes(value.id));
      if (hit) attributeSelection[axis.attributeId] = hit.id;
    }
    return {
      stockItemId,
      status: 'OK',
      variantId: variant.id,
      sku: variant.sku,
      productTitle: product.title,
      variantLabel: variant.label === 'Default' ? null : variant.label,
      imageUrl: variant.imageUrl ?? product.imageUrl,
      unitPrice: variant.unitPrice,
      listPrice: variant.sellingPrice,
      chips,
      productId: product.id,
      attributeSelection: product.axes.length > 0 ? attributeSelection : null,
    };
  });
}
