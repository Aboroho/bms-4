import 'server-only';

import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { getStoresWithPermission } from '@/lib/auth/authorize';
import type { SessionUser } from '@/lib/auth/session';
import { getProductStockVisibility } from '@/features/stock/server';
import type {
  ProductCartOption,
  ProductCartOptions,
  ProductQuickView,
  ProductGridCard,
  ProductGridFilters,
  ProductStatusCounts,
  ProductStatusTab,
} from '../../domain/product-grid';
import { resolveEffectivePricing } from '../../domain/pricing';
import {
  PRODUCT_ATTRIBUTE_IMAGE_ORDER,
  PRODUCT_ATTRIBUTE_IMAGE_SELECT,
  attributeImageMap,
  resolveStockItemImage,
} from '../../domain/image-inheritance';

/**
 * Read models for the ecommerce-style Product List.
 *
 * The Product List is now a card grid with three status tabs, so it needs two
 * things the table read model (`listProducts`) did not provide: an effective
 * price *or* variant price range per card, and a count per status tab under the
 * currently applied filters. `listProducts` is unchanged and still backs the
 * internal catalogue API.
 *
 * Pricing is never re-derived here: every price goes through the existing
 * `resolveEffectivePricing`, and every variant image through the existing
 * image-inheritance rules.
 */

/** Search/category/brand conditions, shared by the grid and the tab counts. */
function baseWhere(filters: Omit<ProductGridFilters, 'status' | 'page' | 'pageSize'>): Prisma.ProductWhereInput {
  const where: Prisma.ProductWhereInput = {};
  if (filters.q) {
    where.OR = [
      { title: { contains: filters.q, mode: 'insensitive' } },
      { baseSku: { contains: filters.q, mode: 'insensitive' } },
      { variants: { some: { sku: { contains: filters.q, mode: 'insensitive' } } } },
    ];
  }
  if (filters.type && filters.type !== 'ALL') where.productType = filters.type;
  if (filters.categoryId) where.categoryId = filters.categoryId;
  if (filters.brandId) where.brandId = filters.brandId;
  return where;
}

/**
 * Status is one value per tab, and ARCHIVED is expressed exactly the way the
 * archive command writes it. `status: 'ARCHIVED'` and `archivedAt != null` are
 * always set together by `archiveProduct`, so both conditions are applied —
 * a hand-edited row can never appear in two tabs or in none.
 */
function statusWhere(status: ProductStatusTab): Prisma.ProductWhereInput {
  if (status === 'ARCHIVED') return { status: 'ARCHIVED' };
  if (status === 'INACTIVE') return { status: 'INACTIVE', archivedAt: null };
  return { status: 'ACTIVE', archivedAt: null };
}

const GRID_SELECT = {
  id: true,
  title: true,
  baseSku: true,
  productType: true,
  status: true,
  archivedAt: true,
  sellingPrice: true,
  discountPrice: true,
  primaryImage: true,
  category: { select: { name: true } },
  brand: { select: { name: true } },
  // The established attribute-image selection, so a card photo and a variant
  // photo follow exactly the same inheritance rules as everywhere else.
  attributes: {
    orderBy: PRODUCT_ATTRIBUTE_IMAGE_ORDER,
    select: {
      ...PRODUCT_ATTRIBUTE_IMAGE_SELECT,
      attribute: {
        select: {
          name: true,
          supportsImages: true,
          values: { where: { isActive: true }, select: { id: true, value: true } },
        },
      },
    },
  },
  images: { select: { url: true, position: true }, orderBy: { position: 'asc' }, take: 1 },
  /*
   * Sellability is applied by POSTGRESQL, not in Node.js.
   *
   * The relation used to be selected unfiltered, so every card loaded inactive
   * stock items and items belonging to inactive variants — together with each
   * one's variant row and its attribute links — and `isSellableItem()` then threw
   * them away in JavaScript. On a catalogue with discontinued variants that is a
   * large amount of transferred-and-discarded data per page.
   *
   * The predicate below is the SAME rule `isSellableItem()` expresses, and the
   * same one `getProductCartOptions()` already applies to this relation in this
   * very file: an item is sellable when it is active and is either a regular
   * product's default item (no variant) or belongs to an active variant. So the
   * rows that reach `toCard()` are exactly the rows it kept before.
   */
  stockItems: {
    where: {
      isActive: true,
      OR: [{ variantId: null }, { variant: { is: { isActive: true } } }],
    },
    select: {
      id: true,
      isActive: true,
      variantId: true,
      imageUrl: true,
      sellingPrice: true,
      discountPrice: true,
      listPrice: true,
      variant: {
        select: {
          id: true,
          isActive: true,
          imageUrl: true,
          sellingPrice: true,
          discountPrice: true,
          discountDisabled: true,
          attributes: { select: { attributeValueId: true } },
        },
      },
    },
  },
} satisfies Prisma.ProductSelect;

export type { ProductCartOption, ProductCartOptions, ProductGridCard, ProductGridFilters, ProductStatusCounts, ProductStatusTab };

type GridProductSource = Prisma.ProductGetPayload<{ select: typeof GRID_SELECT }>;

/**
 * A stock item is sellable when it is active and either is a regular product's
 * default item or belongs to an active variant. This is the same rule the
 * order pickers apply, spelled out so an inactive variant can never reach the
 * cart.
 *
 * `GRID_SELECT` now applies this in SQL, so every row that reaches here already
 * satisfies it. The check is retained as a cheap, defensive assertion: it costs
 * nothing, and if the relation filter is ever relaxed this still guarantees an
 * inactive variant can never reach a card, a price or the cart.
 */
function isSellableItem(item: GridProductSource['stockItems'][number]): boolean {
  if (!item.isActive) return false;
  if (item.variantId === null) return true;
  return Boolean(item.variant?.isActive);
}

function money(value: Prisma.Decimal | number): string {
  return new Prisma.Decimal(value).toFixed(2);
}

/** One product's card projection. */
function toCard(product: GridProductSource): ProductGridCard {
  const attributeImages = attributeImageMap(product.attributes);
  const sellableItems = product.stockItems.filter(isSellableItem);

  /*
   * Price: the effective selling price of each sellable item, resolved through
   * the shared pricing rules so a discount, an inherited price and a
   * suppressed discount all behave exactly as they do everywhere else.
   */
  const priced = sellableItems.map((item) =>
    resolveEffectivePricing(
      { sellingPrice: item.sellingPrice ?? product.sellingPrice, discountPrice: item.discountPrice ?? product.discountPrice },
      item.variant ?? null,
    ),
  );
  // A product with no sellable item still shows its own catalogue price rather
  // than a blank, so an inactive product card remains readable.
  const fallback = resolveEffectivePricing(
    { sellingPrice: product.sellingPrice, discountPrice: product.discountPrice },
    null,
  );
  const prices = priced.length > 0 ? priced : [fallback];
  const numbers = prices.map((pricing) => Number(pricing.effectivePrice));
  const min = Math.min(...numbers);
  const max = Math.max(...numbers);

  const primaryImage =
    product.primaryImage ??
    resolveStockItemImage({
      stockItemImage: sellableItems[0]?.imageUrl ?? null,
      variant: sellableItems[0]?.variant
        ? {
            imageUrl: sellableItems[0]!.variant!.imageUrl,
            attributeValueIds: sellableItems[0]!.variant!.attributes.map((attribute) => attribute.attributeValueId),
          }
        : null,
      attributeImages,
      productImage: product.images[0]?.url ?? null,
    });

  const productIsSellable =
    product.status === 'ACTIVE' && product.archivedAt === null && sellableItems.length > 0;

  return {
    id: product.id,
    title: product.title,
    baseSku: product.baseSku,
    productType: product.productType,
    status: product.status,
    primaryImage,
    categoryName: product.category.name,
    brandName: product.brand?.name ?? null,
    price: money(min),
    priceRange: min === max ? null : { min: money(min), max: money(max) },
    hasDiscount: prices.some((pricing) => pricing.discountPrice !== null),
    sellableCount: sellableItems.length,
    sellable: productIsSellable,
  };
}

/**
 * One page of product cards for one status tab, plus the per-status counts the
 * tabs display. Search, category and brand apply to the page *and* to the
 * counts, so a tab badge always matches what opening that tab would show.
 */
export async function listProductGrid(filters: ProductGridFilters): Promise<{
  rows: ProductGridCard[];
  total: number;
  counts: Record<ProductStatusTab, number>;
}> {
  const shared = baseWhere(filters);
  const where: Prisma.ProductWhereInput = { AND: [shared, statusWhere(filters.status)] };

  const [products, activeCount, inactiveCount, archivedCount] = await Promise.all([
    prisma.product.findMany({
      where,
      orderBy: { title: 'asc' },
      skip: (Math.max(filters.page, 1) - 1) * filters.pageSize,
      take: filters.pageSize,
      select: GRID_SELECT,
    }),
    prisma.product.count({ where: { AND: [shared, statusWhere('ACTIVE')] } }),
    prisma.product.count({ where: { AND: [shared, statusWhere('INACTIVE')] } }),
    prisma.product.count({ where: { AND: [shared, statusWhere('ARCHIVED')] } }),
  ]);

  /*
   * `total` is the count of the CURRENTLY SELECTED tab, and one of the three
   * counts above is computed with a byte-for-byte identical predicate — `where`
   * is `AND[shared, statusWhere(filters.status)]`, which is exactly the shape
   * each count uses. It used to be issued as a fourth `count()` running the same
   * query as one of the other three, so every product-list page paid for a
   * duplicate round trip. Reading it out of the counts cannot disagree with the
   * tab badge, which is the invariant the grid documents.
   *
   * The three status counts themselves are deliberately still three separate
   * `count()` calls rather than one hand-written grouped statement. They share
   * `baseWhere()`, whose search terms use Prisma's case-insensitive `contains`;
   * Prisma escapes LIKE wildcards inside that term, so re-expressing it as a
   * raw `ILIKE '%' || $1 || '%'` would silently change results for a query
   * containing `%` or `_`. The exact ACTIVE/INACTIVE/ARCHIVED classification
   * (ARCHIVED keys off `status` alone, the other two also require
   * `archivedAt: null`) is a business rule, so it is preserved verbatim.
   */
  const counts: Record<ProductStatusTab, number> = { ACTIVE: activeCount, INACTIVE: inactiveCount, ARCHIVED: archivedCount };

  return {
    rows: products.map(toCard),
    total: counts[filters.status] ?? 0,
    counts,
  };
}

/* -------------------------------------------------------------------------- */
/* Add to Cart                                                                */
/* -------------------------------------------------------------------------- */

/**
 * The sellable stock items of one product, for the Add to Cart dialog.
 *
 * Only rows that actually exist in the database are returned — this reads
 * `StockItem` joined to its `ProductVariant`, it never synthesises attribute
 * combinations. Inactive products, archived products and inactive variants are
 * excluded here on the server, so the dialog cannot offer them and a crafted
 * request cannot obtain them.
 *
 * Read-only. Nothing here reserves, books or mutates stock.
 */
export async function getProductCartOptions(productId: string): Promise<ProductCartOptions | null> {
  const product = await prisma.product.findUnique({ where: { id: productId }, select: GRID_SELECT });
  if (!product) return null;

  const attributeImages = attributeImageMap(product.attributes);
  const attributeNames = new Map(product.attributes.map((attribute) => [attribute.attributeId, attribute.attribute.name]));
  const valueLabels = new Map<string, { value: string; attributeName: string }>(
    product.attributes.flatMap((attribute) =>
      attribute.values.map((row) => [
        row.attributeValueId,
        { value: row.attributeValue.value, attributeName: attribute.attribute.name },
      ] as const),
    ),
  );

  if (product.archivedAt !== null || product.status !== 'ACTIVE') {
    return {
      productId: product.id,
      title: product.title,
      baseSku: product.baseSku,
      productType: product.productType,
      imageUrl: product.primaryImage ?? product.images[0]?.url ?? null,
      sellable: false,
      reason:
        product.archivedAt !== null || product.status === 'ARCHIVED'
          ? 'Archived products cannot be added to the cart.'
          : 'Inactive products cannot be added to the cart.',
      axes: [],
      options: [],
    };
  }

  const items = await prisma.stockItem.findMany({
    where: {
      productId: product.id,
      isActive: true,
      // A regular product's default item has no variant; a variable product's
      // item must belong to an active variant. Nothing else is sellable.
      OR: [{ variantId: null }, { variant: { is: { isActive: true } } }],
    },
    orderBy: { sku: 'asc' },
    select: {
      id: true,
      sku: true,
      isActive: true,
      variantId: true,
      imageUrl: true,
      sellingPrice: true,
      discountPrice: true,
      listPrice: true,
      variant: {
        select: {
          id: true,
          isActive: true,
          label: true,
          imageUrl: true,
          sellingPrice: true,
          discountPrice: true,
          discountDisabled: true,
          attributes: {
            orderBy: [
              { attributeValue: { attribute: { position: 'asc' } } },
              { attributeValue: { position: 'asc' } },
            ],
            select: { attributeId: true, attributeValueId: true },
          },
        },
      },
      balances: { where: { bucket: 'AVAILABLE' }, select: { quantity: true } },
    },
  });

  const options: ProductCartOption[] = items.map((item) => {
    const pricing = resolveEffectivePricing(
      { sellingPrice: item.sellingPrice ?? product.sellingPrice, discountPrice: item.discountPrice ?? product.discountPrice },
      item.variant ?? null,
    );
    const attributeValues = (item.variant?.attributes ?? []).flatMap((attribute) => {
      const label = valueLabels.get(attribute.attributeValueId);
      return label ? [{ attributeName: attributeNames.get(attribute.attributeId) ?? label.attributeName, value: label.value }] : [];
    });
    const imageUrl = resolveStockItemImage({
      stockItemImage: item.imageUrl,
      variant: item.variant
        ? { imageUrl: item.variant.imageUrl, attributeValueIds: item.variant.attributes.map((attribute) => attribute.attributeValueId) }
        : null,
      attributeImages,
      productImage: product.primaryImage ?? product.images[0]?.url ?? null,
    });
    const available = item.balances.reduce((total, balance) => total + balance.quantity, 0);

    return {
      stockItemId: item.id,
      sku: item.sku,
      variantId: item.variant?.id ?? null,
      attributeValueIds: (item.variant?.attributes ?? []).map((attribute) => attribute.attributeValueId),
      attributeValues,
      variantLabel: item.variant?.label ?? null,
      imageUrl,
      price: pricing.effectivePrice.toFixed(2),
      listPrice: pricing.discountPrice ? pricing.sellingPrice.toFixed(2) : null,
      inStock: available > 0,
    };
  });

  /*
   * The attribute selector's axes.
   *
   * Only values carried by a real, active, sellable option are offered — a
   * value that exists in the shared attribute definition but in none of this
   * product's buyable variants is never sent, so the dialog cannot render a
   * choice that leads nowhere. An axis left with no values is dropped entirely.
   * An attribute that does not support images never reports a swatch.
   */
  const usedValueIds = new Set(options.flatMap((option) => option.attributeValueIds));
  const axes = product.attributes
    .map((attribute) => ({
      attributeId: attribute.attributeId,
      name: attribute.attribute.name,
      values: attribute.attribute.values
        .filter((row) => usedValueIds.has(row.id))
        .map((row) => ({
          id: row.id,
          value: row.value,
          imageUrl: attribute.attribute.supportsImages
            ? attribute.values.find((entry) => entry.attributeValueId === row.id)?.imageUrl ?? null
            : null,
        })),
    }))
    .filter((axis) => axis.values.length > 0);

  return {
    productId: product.id,
    title: product.title,
    baseSku: product.baseSku,
    productType: product.productType,
    imageUrl: product.primaryImage ?? product.images[0]?.url ?? null,
    sellable: options.length > 0,
    reason: options.length > 0 ? null : 'This product has no active sellable variant.',
    axes,
    options,
  };
}

/**
 * One product's quick view for the Product List: the same sellable-variant
 * read the Add to Cart dialog uses (real combinations only; inactive or
 * archived products contribute no variants, never invented ones), plus the
 * Stock page's Available figures in both scopes when the viewer holds
 * `inventory.stock.view` in at least one assigned store.
 *
 * Stock is read through `getProductStockVisibility` — the existing scoped
 * Stock read model, which resolves the order/visible store union from the
 * session — and ONLY under that permission. Without it the result carries
 * `availableByStockItemId: null` (not queried), so the UI shows product and
 * variant information without quantities instead of implying zero stock.
 * A forged direct action call cannot widen either scope: the store union
 * never comes from the client.
 */
export async function getProductQuickView(user: SessionUser, productId: string): Promise<ProductQuickView | null> {
  const cart = await getProductCartOptions(productId);
  if (!cart) return null;

  let availableByStockItemId: ProductQuickView['availableByStockItemId'] = null;
  const mayViewStock = user.isSuperAdmin || getStoresWithPermission(user, 'inventory.stock.view').length > 0;
  if (mayViewStock) {
    const visibility = await getProductStockVisibility(user, productId);
    if (visibility) {
      availableByStockItemId = {};
      for (const item of visibility.items) {
        availableByStockItemId[item.stockItemId] = item.figures.available;
      }
    }
  }

  return {
    productId: cart.productId,
    title: cart.title,
    baseSku: cart.baseSku,
    productType: cart.productType,
    imageUrl: cart.imageUrl,
    sellable: cart.sellable,
    reason: cart.reason,
    axes: cart.axes,
    variants: cart.options.map((option) => ({
      stockItemId: option.stockItemId,
      sku: option.sku,
      variantId: option.variantId,
      label: option.variantLabel,
      attributeValueIds: option.attributeValueIds,
      imageUrl: option.imageUrl,
      price: option.price,
      listPrice: option.listPrice,
    })),
    availableByStockItemId,
  };
}
