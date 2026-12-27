import 'server-only';

import type { Prisma } from '@prisma/client';
import type {
  StockAxis,
  StockAxisValue,
  StockBucketFigures,
  StockProductRow,
  StockStoreBreakdown,
  StockStoreBreakdownRow,
  StockVariantRow,
  ScopedQuantity,
  ProductStockItemRow,
  ProductStockVisibility,
  StockScopeLabels,
  ProductInventoryItemRow,
  ProductInventoryStoreRow,
  ProductInventoryView,
} from '../../shared';
import { prisma } from '@/lib/db';
import { resolveInventoryViewStoreIds, resolveStoreScopes, type StoreScopes } from '@/lib/auth/store-scopes';
import {
  productIdsMatchingItemFilters,
  type StockStatus,
  type VariantAttributeFilter,
} from '@/features/inventory/server';
import type { SessionUser } from '@/lib/auth/session';


/**
 * Stock page read model (`/stock` and the Inventory Products/Variants tab).
 *
 * This is deliberately NOT the inventory management read model: it never reads
 * cost, never reads movement history and never returns a mutation hook. It adds
 * one thing the inventory list does not have — two independent store scopes:
 *
 *   order scope   = the user's order-creation stores
 *   visible scope = the deduplicated union of order-creation + stock-visibility
 *
 * Every real bucket is reported as `order (visible)`: Available, Booked,
 * Incoming transit, Outgoing transit, Damaged, Complete, Lost, In air and Lost
 * in air. On hand is derived per scope from Available + Booked at display time
 * and is never read as a bucket. NULL is never selected, displayed or counted.
 * In air and Lost in air are store-owned like every other real bucket
 * (inventory policy §1): they belong to the store that ordered the stock and
 * are folded per scope exactly once.
 *
 * Balances for a page of products are read in one query over the authorized
 * union of stores; nothing is fetched per variant and no cost column is selected.
 */

export const STOCK_PAGE_SIZE = 24;

export type {
  ProductStockItemRow,
  ProductStockVisibility,
  StockScopeLabels,
  ScopedQuantity,
  StockAxis,
  StockAxisValue,
  StockBucketFigures,
  StockProductRow,
  StockStoreBreakdown,
  StockStoreBreakdownRow,
  StockVariantRow,
};

type BalanceRow = { stockItemId: string; storeId: string | null; bucket: string; quantity: number };

function emptyFigures(): StockBucketFigures {
  return {
    available: { order: 0, visible: 0 },
    booked: { order: 0, visible: 0 },
    incomingTransit: { order: 0, visible: 0 },
    outgoingTransit: { order: 0, visible: 0 },
    damaged: { order: 0, visible: 0 },
    complete: { order: 0, visible: 0 },
    lost: { order: 0, visible: 0 },
    inAir: { order: 0, visible: 0 },
    lostInAir: { order: 0, visible: 0 },
  };
}

function priceOf(candidate: { discountPrice: Prisma.Decimal | null; sellingPrice: Prisma.Decimal | null }, fallback: Prisma.Decimal): string {
  return (candidate.discountPrice ?? candidate.sellingPrice ?? fallback).toString();
}

/**
 * Buckets read per store and folded into both scopes — every real inventory
 * bucket except NULL, which is never selected, displayed or counted. In air
 * and Lost in air are store-owned like every other real bucket (inventory
 * policy §1): they belong to the store that ordered the stock, so they are
 * summed across the stores of each scope exactly once and never read
 * business-wide. On hand is not here: it is derived from Available + Booked.
 */
const SCOPED_BUCKETS = [
  'AVAILABLE',
  'BOOKED',
  'INCOMING_TRANSIT',
  'OUTGOING_TRANSIT',
  'DAMAGED',
  'COMPLETE',
  'LOST',
  'IN_AIR',
  'LOST_IN_AIR',
] as const;

/**
 * The variant-attribute rows selected for every stock read below — exactly
 * what {@link axesFromVariants} needs: which attribute each value belongs to
 * and its label/positions. Deliberately NOT the product's configured
 * attributes (`ProductAttribute`/`ProductAttributeValue`) or the global
 * active catalogue: product creation seeds every active catalogue value onto
 * each configured axis, so configuration alone says nothing about which axes
 * or values the generated variants actually use.
 */
const VARIANT_ATTRIBUTES_SELECT = {
  orderBy: [
    { attributeValue: { attribute: { position: 'asc' } } },
    { attributeValue: { position: 'asc' } },
  ],
  select: {
    attributeId: true,
    attributeValueId: true,
    attributeValue: {
      select: {
        value: true,
        position: true,
        attribute: { select: { name: true, position: true } },
      },
    },
  },
} satisfies Prisma.ProductVariant$attributesArgs;

type VariantAttributeRow = {
  attributeId: string;
  attributeValueId: string;
  attributeValue: { value: string; position: number; attribute: { name: string; position: number } };
};

/**
 * The attribute axes a product's variants ACTUALLY use, derived from the
 * `ProductVariantAttribute` rows of the variants in the read model — the
 * generated variants are the source of truth for which dimensions exist.
 *
 * An axis appears only when at least one variant carries a value for it, and
 * its options are exactly the values those variants use (labelled from the
 * variant rows themselves, so a value deactivated in the catalogue after
 * generation still displays and stays filterable). Configured-but-unused
 * axes, unused catalogue values and other products' values can never appear,
 * and a REGULAR product (no variant rows) yields no axes. Axes and values
 * are ordered by catalogue position, then name/value.
 */
function axesFromVariants(
  items: ReadonlyArray<{ variant: { attributes: VariantAttributeRow[] } | null }>,
): StockAxis[] {
  const byAttribute = new Map<
    string,
    { attributeId: string; name: string; position: number; values: Map<string, { id: string; value: string; position: number }> }
  >();
  for (const item of items) {
    for (const row of item.variant?.attributes ?? []) {
      let axis = byAttribute.get(row.attributeId);
      if (!axis) {
        axis = {
          attributeId: row.attributeId,
          name: row.attributeValue.attribute.name,
          position: row.attributeValue.attribute.position,
          values: new Map(),
        };
        byAttribute.set(row.attributeId, axis);
      }
      if (!axis.values.has(row.attributeValueId)) {
        axis.values.set(row.attributeValueId, {
          id: row.attributeValueId,
          value: row.attributeValue.value,
          position: row.attributeValue.position,
        });
      }
    }
  }
  return [...byAttribute.values()]
    .sort((a, b) => a.position - b.position || a.name.localeCompare(b.name))
    .map((axis) => ({
      attributeId: axis.attributeId,
      name: axis.name,
      values: [...axis.values.values()]
        .sort((a, b) => a.position - b.position || a.value.localeCompare(b.value))
        .map(({ id, value }) => ({ id, value })),
    }))
    .filter((axis) => axis.values.length > 0);
}

const STOCK_SELECT = {
  id: true,
  title: true,
  baseSku: true,
  primaryImage: true,
  sellingPrice: true,
  discountPrice: true,
  category: { select: { name: true } },
  stockItems: {
    where: { isActive: true },
    orderBy: { sku: 'asc' },
    select: {
      id: true,
      sku: true,
      imageUrl: true,
      variantId: true,
      sellingPrice: true,
      discountPrice: true,
      variant: {
        select: {
          id: true,
          label: true,
          imageUrl: true,
          sellingPrice: true,
          discountPrice: true,
          attributes: VARIANT_ATTRIBUTES_SELECT,
        },
      },
    },
  },
} satisfies Prisma.ProductSelect;

type StockProductRowSource = Prisma.ProductGetPayload<{ select: typeof STOCK_SELECT }>;

/** Groups balance rows per stock item and folds them into both scopes. */
function buildFigureIndex(
  balances: BalanceRow[],
  scopes: StoreScopes,
): Map<string, StockBucketFigures> {
  const orderStores = new Set(scopes.orderStoreIds);
  const visibleStores = new Set(scopes.visibleStoreIds);
  const index = new Map<string, StockBucketFigures>();

  const figuresFor = (stockItemId: string) => {
    let figures = index.get(stockItemId);
    if (!figures) {
      figures = emptyFigures();
      index.set(stockItemId, figures);
    }
    return figures;
  };

  for (const row of balances) {
    if (!row.storeId) continue;
    const figures = figuresFor(row.stockItemId);
    const target =
      row.bucket === 'AVAILABLE'
        ? figures.available
        : row.bucket === 'BOOKED'
          ? figures.booked
          : row.bucket === 'INCOMING_TRANSIT'
            ? figures.incomingTransit
            : row.bucket === 'OUTGOING_TRANSIT'
              ? figures.outgoingTransit
              : row.bucket === 'DAMAGED'
                ? figures.damaged
                : row.bucket === 'COMPLETE'
                  ? figures.complete
                  : row.bucket === 'LOST'
                    ? figures.lost
                    : row.bucket === 'IN_AIR'
                      ? figures.inAir
                      : row.bucket === 'LOST_IN_AIR'
                        ? figures.lostInAir
                        : null;
    // NULL (and any unknown bucket) has no figure and is never counted.
    if (!target) continue;
    if (orderStores.has(row.storeId)) target.order += row.quantity;
    if (visibleStores.has(row.storeId)) target.visible += row.quantity;
  }

  return index;
}

function mapProduct(
  product: StockProductRowSource,
  figures: Map<string, StockBucketFigures>,
  axes: StockAxis[],
): StockProductRow | null {
  const variants: StockVariantRow[] = [];
  for (const item of product.stockItems) {
    // Every attribute row of the variant is kept: the axes are derived from
    // these same rows, so filter matching and chip labels stay in agreement.
    const attributeValueIds = item.variant
      ? item.variant.attributes.map((attribute) => attribute.attributeValueId)
      : [];
    // REGULAR products have no variant row: their single stock item is the
    // sellable unit, presented as one "Default" variant.
    const price = item.variant
      ? priceOf(item.variant, product.sellingPrice)
      : priceOf(item, product.sellingPrice);
    variants.push({
      stockItemId: item.id,
      sku: item.sku,
      label: item.variant?.label ?? null,
      imageUrl: item.variant?.imageUrl ?? item.imageUrl ?? product.primaryImage,
      attributeValueIds,
      price,
      figures: figures.get(item.id) ?? emptyFigures(),
    });
  }
  if (variants.length === 0) return null;

  const prices = variants.map((variant) => Number(variant.price)).filter((value) => Number.isFinite(value));
  const min = prices.length > 0 ? Math.min(...prices) : Number(product.sellingPrice);
  const max = prices.length > 0 ? Math.max(...prices) : Number(product.sellingPrice);

  const totals = emptyFigures();
  for (const variant of variants) {
    totals.available.order += variant.figures.available.order;
    totals.available.visible += variant.figures.available.visible;
    totals.booked.order += variant.figures.booked.order;
    totals.booked.visible += variant.figures.booked.visible;
    totals.incomingTransit.order += variant.figures.incomingTransit.order;
    totals.incomingTransit.visible += variant.figures.incomingTransit.visible;
    totals.outgoingTransit.order += variant.figures.outgoingTransit.order;
    totals.outgoingTransit.visible += variant.figures.outgoingTransit.visible;
    totals.damaged.order += variant.figures.damaged.order;
    totals.damaged.visible += variant.figures.damaged.visible;
    totals.complete.order += variant.figures.complete.order;
    totals.complete.visible += variant.figures.complete.visible;
    totals.lost.order += variant.figures.lost.order;
    totals.lost.visible += variant.figures.lost.visible;
    totals.inAir.order += variant.figures.inAir.order;
    totals.inAir.visible += variant.figures.inAir.visible;
    totals.lostInAir.order += variant.figures.lostInAir.order;
    totals.lostInAir.visible += variant.figures.lostInAir.visible;
  }

  return {
    productId: product.id,
    title: product.title,
    baseSku: product.baseSku,
    imageUrl: product.primaryImage ?? variants[0]?.imageUrl ?? null,
    categoryName: product.category.name,
    price: min === max ? min.toFixed(2) : min.toFixed(2),
    priceRange: min === max ? null : { min: min.toFixed(2), max: max.toFixed(2) },
    figures: totals,
    axes,
    variants,
  };
}

/**
 * Filter axes for a page of products when the page query's item filters have
 * already narrowed each product's variants (search / variant-attribute
 * filters): the axes must still describe ALL of the product's active
 * variants, or selecting a chip would make the other chips vanish. One
 * batched query over the page's products — never per product.
 */
async function fetchVariantAxesByProduct(productIds: string[]): Promise<Map<string, StockAxis[]>> {
  const byProduct = new Map<string, StockAxis[]>();
  if (productIds.length === 0) return byProduct;
  const rows = await prisma.productVariantAttribute.findMany({
    where: {
      variant: {
        productId: { in: productIds },
        stockItem: { is: { isActive: true } },
      },
    },
    select: {
      attributeId: true,
      attributeValueId: true,
      attributeValue: {
        select: {
          value: true,
          position: true,
          attribute: { select: { name: true, position: true } },
        },
      },
      variant: { select: { productId: true } },
    },
  });
  const rowsByProduct = new Map<string, VariantAttributeRow[]>();
  for (const row of rows) {
    const list = rowsByProduct.get(row.variant.productId) ?? [];
    list.push(row);
    rowsByProduct.set(row.variant.productId, list);
  }
  for (const [productId, productRows] of rowsByProduct) {
    byProduct.set(productId, axesFromVariants([{ variant: { attributes: productRows } }]));
  }
  return byProduct;
}

/**
 * One page of base products with variant-level figures in both scopes.
 * Store scopes are resolved server-side from the session — a client-supplied
 * store id is never part of this query.
 */
export async function getStockVisibilityPage(
  user: SessionUser,
  params: {
    q?: string;
    categoryId?: string;
    brandId?: string;
    /**
     * Narrow both scopes to one store (the Inventory page's selector). Callers
     * validate the id against the user's permitted stores first; at query level
     * an id outside a scope simply empties that scope, so a URL can never widen
     * the read.
     */
    storeId?: string | null;
    /** Normal | Low | Out | Negative — worst-variant status over the visible scope. */
    stockStatus?: string;
    /** OR within one attribute, AND across attributes. Applies to variants. */
    variantAttributeFilters?: VariantAttributeFilter[];
    page: number;
    pageSize?: number;
  },
): Promise<{
  rows: StockProductRow[];
  total: number;
  page: number;
  pageCount: number;
  scopes: StoreScopes;
  scopeLabels: StockScopeLabels;
}> {
  const resolved = await resolveStoreScopes(user);
  const scopes: StoreScopes = params.storeId
    ? {
        orderStoreIds: resolved.orderStoreIds.filter((id) => id === params.storeId),
        stockViewStoreIds: resolved.stockViewStoreIds.filter((id) => id === params.storeId),
        visibleStoreIds: resolved.visibleStoreIds.filter((id) => id === params.storeId),
      }
    : resolved;
  const pageSize = Math.min(Math.max(params.pageSize ?? STOCK_PAGE_SIZE, 1), 50);

  const itemFilters: Prisma.StockItemWhereInput[] = [];
  if (params.q) {
    itemFilters.push({
      OR: [
        { sku: { contains: params.q, mode: 'insensitive' } },
        { title: { contains: params.q, mode: 'insensitive' } },
        { product: { is: { title: { contains: params.q, mode: 'insensitive' } } } },
        { product: { is: { baseSku: { contains: params.q, mode: 'insensitive' } } } },
      ],
    });
  }
  if (params.categoryId || params.brandId) {
    itemFilters.push({
      product: {
        is: {
          ...(params.categoryId ? { categoryId: params.categoryId } : {}),
          ...(params.brandId ? { brandId: params.brandId } : {}),
        },
      },
    });
  }
  const attributeGroups = (params.variantAttributeFilters ?? []).filter((group) => group.valueIds.length > 0);
  if (attributeGroups.length > 0) {
    itemFilters.push({
      variant: {
        is: {
          AND: attributeGroups.map((group) => ({
            attributes: { some: { attributeValueId: { in: group.valueIds } } },
          })),
        },
      },
    });
  }

  const where: Prisma.ProductWhereInput = {
    archivedAt: null,
    // Inactive products appear ONLY on the Product List — never in stock views.
    status: 'ACTIVE',
    stockItems: { some: itemFilters.length ? { AND: itemFilters } : {} },
  };

  // The status filter is applied BEFORE pagination: the matching product set
  // is folded in SQL from the candidates' worst variant status over the
  // visible scope, so `total` always equals the filtered set.
  const statusFilter = params.stockStatus && params.stockStatus !== 'ALL' ? (params.stockStatus as StockStatus) : null;
  if (statusFilter) {
    // Candidate selection and the worst-variant fold run in ONE statement:
    // previously every candidate item id was read into Node.js and submitted
    // back as an IN list for the fold.
    const matchingIds = await productIdsMatchingItemFilters(
      {
        q: params.q,
        categoryId: params.categoryId,
        brandId: params.brandId,
        attributeValueGroups: attributeGroups.map((group) => group.valueIds),
      },
      scopes.visibleStoreIds,
      statusFilter,
    );
    where.id = { in: matchingIds };
  }

  const [products, total] = await Promise.all([
    prisma.product.findMany({
      where,
      orderBy: { title: 'asc' },
      skip: (Math.max(params.page, 1) - 1) * pageSize,
      take: pageSize,
      select: {
        ...STOCK_SELECT,
        // Variant-level filters (attribute values, a SKU hit) apply to the
        // variants shown, not only to which products match.
        stockItems: {
          ...STOCK_SELECT.stockItems,
          where: { isActive: true, ...(itemFilters.length ? { AND: itemFilters } : {}) },
        },
      },
    }),
    prisma.product.count({ where }),
  ]);

  const stockItemIds = products.flatMap((product) => product.stockItems.map((item) => item.id));
  let figures = new Map<string, StockBucketFigures>();
  if (stockItemIds.length > 0 && scopes.visibleStoreIds.length > 0) {
    const storeBalances = await prisma.inventoryBalance.findMany({
      where: { stockItemId: { in: stockItemIds }, storeId: { in: scopes.visibleStoreIds }, bucket: { in: [...SCOPED_BUCKETS] } },
      select: { stockItemId: true, storeId: true, bucket: true, quantity: true },
    });
    figures = buildFigureIndex(storeBalances, scopes);
  }

  // Filter axes describe the product's variants as generated, not the
  // currently narrowed subset: with no item filters they come straight from
  // the payload; with filters, one batched query over the page's products
  // (see fetchVariantAxesByProduct).
  const axesByProduct =
    itemFilters.length > 0
      ? await fetchVariantAxesByProduct(products.map((product) => product.id))
      : new Map(products.map((product) => [product.id, axesFromVariants(product.stockItems)]));

  const rows = products
    .map((product) => mapProduct(product, figures, axesByProduct.get(product.id) ?? []))
    .filter((row): row is StockProductRow => row !== null);

  const union = scopes.visibleStoreIds;
  const storeRows = union.length
    ? await prisma.store.findMany({ where: { id: { in: union } }, orderBy: { name: 'asc' }, select: { id: true, name: true } })
    : [];
  const nameOf = new Map(storeRows.map((store) => [store.id, store.name]));

  return {
    rows,
    total,
    page: Math.max(params.page, 1),
    pageCount: Math.max(1, Math.ceil(total / pageSize)),
    scopes,
    scopeLabels: {
      order: scopes.orderStoreIds.map((id) => nameOf.get(id) ?? id),
      stockView: scopes.stockViewStoreIds.map((id) => nameOf.get(id) ?? id),
    },
  };
}

/**
 * One product's stock, for the Product Detail Inventory tab.
 *
 * This is the SAME read model as `getStockVisibilityPage` — identical store
 * scope resolution, identical bucket folding through `buildFigureIndex`,
 * identical `order (visible)` figures — narrowed to a single product, so the
 * two surfaces can never report different numbers for the same stock item
 * under the same permission scope. It is deliberately not the product-detail
 * balance query, which reports different figures and a different scope.
 *
 * One deliberate difference from the Stock page: **nothing here is filtered by
 * active status.** The Stock page hides inactive products and inactive stock
 * items because it is a selling surface, but this is a product's own inventory
 * history, and deactivating or archiving a product must never hide the stock
 * that already exists. Every stock item of the product is returned with its
 * `isActive` flag and the product's status so the UI can mark it, and the
 * figures are computed exactly as they are for an active item.
 *
 * Store authorization is unchanged: balances are read only across
 * `scopes.visibleStoreIds`, resolved server-side from the session. A store the
 * user may not see is never read, so it can never be shown.
 */
const PRODUCT_STOCK_SELECT = {
  id: true,
  title: true,
  baseSku: true,
  status: true,
  archivedAt: true,
  primaryImage: true,
  sellingPrice: true,
  discountPrice: true,
  // No `isActive` filter: historical stock stays visible whatever its status.
  stockItems: {
    orderBy: [{ sku: 'asc' }],
    select: {
      id: true,
      sku: true,
      imageUrl: true,
      isActive: true,
      variantId: true,
      sellingPrice: true,
      discountPrice: true,
      variant: {
        select: {
          id: true,
          label: true,
          imageUrl: true,
          sellingPrice: true,
          discountPrice: true,
          attributes: VARIANT_ATTRIBUTES_SELECT,
        },
      },
    },
  },
} satisfies Prisma.ProductSelect;

/**
 * One product's stock items with their figures in both scopes. Returns null
 * when the product does not exist. Callers must already have checked
 * `products.view` — this function resolves store scope from the session but
 * does not itself gate product visibility.
 */
export async function getProductStockVisibility(
  user: SessionUser,
  productId: string,
): Promise<ProductStockVisibility | null> {
  const scopes = await resolveStoreScopes(user);
  const product = await prisma.product.findUnique({ where: { id: productId }, select: PRODUCT_STOCK_SELECT });
  if (!product) return null;

  const stockItemIds = product.stockItems.map((item) => item.id);
  let figures = new Map<string, StockBucketFigures>();
  if (stockItemIds.length > 0 && scopes.visibleStoreIds.length > 0) {
    const storeBalances = await prisma.inventoryBalance.findMany({
      where: { stockItemId: { in: stockItemIds }, storeId: { in: scopes.visibleStoreIds }, bucket: { in: [...SCOPED_BUCKETS] } },
      select: { stockItemId: true, storeId: true, bucket: true, quantity: true },
    });
    // The same folding function the Stock page uses — this is what guarantees
    // the two surfaces agree on every figure.
    figures = buildFigureIndex(storeBalances, scopes);
  }

  const axes = axesFromVariants(product.stockItems);

  const items: ProductStockItemRow[] = product.stockItems.map((item) => {
    const attributeValueIds = item.variant
      ? item.variant.attributes.map((attribute) => attribute.attributeValueId)
      : [];
    const price = item.variant ? priceOf(item.variant, product.sellingPrice) : priceOf(item, product.sellingPrice);
    return {
      stockItemId: item.id,
      sku: item.sku,
      label: item.variant?.label ?? null,
      imageUrl: item.variant?.imageUrl ?? item.imageUrl ?? product.primaryImage,
      attributeValueIds,
      price,
      figures: figures.get(item.id) ?? emptyFigures(),
      isActive: item.isActive,
      variantId: item.variantId,
    };
  });

  const totals = emptyFigures();
  for (const item of items) {
    for (const key of Object.keys(totals) as Array<keyof StockBucketFigures>) {
      totals[key].order += item.figures[key].order;
      totals[key].visible += item.figures[key].visible;
    }
  }

  const union = scopes.visibleStoreIds;
  const storeRows = union.length
    ? await prisma.store.findMany({ where: { id: { in: union } }, orderBy: { name: 'asc' }, select: { id: true, name: true } })
    : [];
  const nameOf = new Map(storeRows.map((store) => [store.id, store.name]));

  return {
    productId: product.id,
    title: product.title,
    baseSku: product.baseSku,
    status: product.status,
    productIsArchived: product.archivedAt !== null,
    axes,
    items,
    figures: totals,
    scopeLabels: {
      order: scopes.orderStoreIds.map((id) => nameOf.get(id) ?? id),
      stockView: scopes.stockViewStoreIds.map((id) => nameOf.get(id) ?? id),
    },
    hasStockScope: scopes.visibleStoreIds.length > 0,
  };
}

/** Which assignment(s) put a store in this user's visible scope. */
function scopeLabelFor(scopes: StoreScopes, storeId: string): 'ORDER' | 'STOCK_VIEW' | 'BOTH' {
  const inOrder = scopes.orderStoreIds.includes(storeId);
  const inStock = scopes.stockViewStoreIds.includes(storeId);
  if (inOrder && inStock) return 'BOTH';
  if (inOrder) return 'ORDER';
  return 'STOCK_VIEW';
}

/**
 * Store-wise breakdown for one or more stock items (a single variant, or every
 * active variant of a product), limited to the user's authorized union.
 * Read-only: this returns quantities and nothing else. Every store carries the
 * ten displayed figures — the nine real buckets plus On hand derived from
 * Available + Booked — and keeps its scope label (Order creation, Stock
 * visibility or Both). Store scope resolution and permissions stay server-side.
 */
export async function getStockStoreBreakdown(
  user: SessionUser,
  params: { stockItemIds: string[] },
): Promise<StockStoreBreakdown | null> {
  const stockItemIds = [...new Set(params.stockItemIds)].filter(Boolean);
  if (stockItemIds.length === 0) return null;
  const scopes = await resolveStoreScopes(user);
  const items = await prisma.stockItem.findMany({
    where: { id: { in: stockItemIds }, isActive: true },
    select: { id: true, sku: true },
    orderBy: { sku: 'asc' },
  });
  if (items.length === 0) return null;
  const primary = items[0]!;
  const sku = items.length === 1 ? primary.sku : `${primary.sku} +${items.length - 1} more`;

  const storeBalances = await prisma.inventoryBalance.findMany({
    where: { stockItemId: { in: items.map((item) => item.id) }, storeId: { in: scopes.visibleStoreIds }, bucket: { in: [...SCOPED_BUCKETS] } },
    select: { stockItemId: true, storeId: true, bucket: true, quantity: true },
  });

  const stores = scopes.visibleStoreIds.length
    ? await prisma.store.findMany({
        where: { id: { in: scopes.visibleStoreIds }, deletedAt: null },
        orderBy: { name: 'asc' },
        select: { id: true, name: true },
      })
    : [];

  type StoreBuckets = {
    available: number;
    booked: number;
    incomingTransit: number;
    outgoingTransit: number;
    damaged: number;
    complete: number;
    lost: number;
    inAir: number;
    lostInAir: number;
  };
  const emptyStoreBuckets = (): StoreBuckets => ({
    available: 0,
    booked: 0,
    incomingTransit: 0,
    outgoingTransit: 0,
    damaged: 0,
    complete: 0,
    lost: 0,
    inAir: 0,
    lostInAir: 0,
  });
  const byStore = new Map<string, StoreBuckets>();
  for (const store of stores) byStore.set(store.id, emptyStoreBuckets());
  for (const row of storeBalances) {
    if (!row.storeId) continue;
    const entry = byStore.get(row.storeId);
    if (!entry) continue;
    // NULL is never counted, and each real bucket is summed into the store
    // that owns it — including In air and Lost in air.
    if (row.bucket === 'AVAILABLE') entry.available += row.quantity;
    if (row.bucket === 'BOOKED') entry.booked += row.quantity;
    if (row.bucket === 'INCOMING_TRANSIT') entry.incomingTransit += row.quantity;
    if (row.bucket === 'OUTGOING_TRANSIT') entry.outgoingTransit += row.quantity;
    if (row.bucket === 'DAMAGED') entry.damaged += row.quantity;
    if (row.bucket === 'COMPLETE') entry.complete += row.quantity;
    if (row.bucket === 'LOST') entry.lost += row.quantity;
    if (row.bucket === 'IN_AIR') entry.inAir += row.quantity;
    if (row.bucket === 'LOST_IN_AIR') entry.lostInAir += row.quantity;
  }
  // No store rows at all still deserves a readable "nothing here" answer rather
  // than an error: a brand-new product has a SKU before it has balances.

  const rows: StockStoreBreakdownRow[] = stores.map((store) => {
    const entry = byStore.get(store.id)!;
    return {
      storeId: store.id,
      storeName: store.name,
      scope: scopeLabelFor(scopes, store.id),
      // On hand is derived for display (Available + Booked) — never a bucket.
      onHand: entry.available + entry.booked,
      ...entry,
    };
  });

  return { stockItemId: primary.id, sku, rows };
}

/** Active stock item ids behind a base product, used for a product-level breakdown. */
export async function productStockItemIds(productId: string): Promise<string[]> {
  const items = await prisma.stockItem.findMany({
    where: { productId, isActive: true },
    select: { id: true },
    orderBy: { sku: 'asc' },
  });
  return items.map((item) => item.id);
}


/* -------------------------------------------------------------------------- */
/* Product-scoped INVENTORY (Product Detail -> Inventory tab)                 */
/* -------------------------------------------------------------------------- */

/**
 * One product's inventory, authorised by `inventory.view` in each store.
 *
 * This is NOT `getProductStockVisibility` and deliberately does not call
 * `resolveStoreScopes`. That function derives its store set from `orders.create`
 * and `inventory.stock.view`, which is the right answer for the Stock page and
 * the order picker and the wrong one here: a user holding `inventory.view` in a
 * store was told there was no store to view, while a user holding only
 * `inventory.stock.view` — a permission about selling, not about reading
 * balances — could see figures the Inventory page would have refused them.
 *
 * The two permissions stay separate in both directions: this path grants nothing
 * on the strength of `inventory.stock.view`, and the Stock page and order picker
 * are untouched by it.
 *
 * The bucket calculations, the "on hand is derived" rule and the visibility of
 * historical and inactive stock are the existing ones, reused from the same
 * helpers the Stock page folds with. Nothing about the figures changes — only
 * which stores are summed, and therefore which stores the caller may see.
 *
 * Returns null when the product does not exist. Callers must already have
 * checked `products.view`: seeing a product never on its own exposes a single
 * balance, because an empty inventory scope yields `hasInventoryScope: false`
 * and no store rows at all.
 */
export async function getProductInventoryView(
  user: SessionUser,
  productId: string,
): Promise<ProductInventoryView | null> {
  const inventoryStoreIds = await resolveInventoryViewStoreIds(user);
  const product = await prisma.product.findUnique({ where: { id: productId }, select: PRODUCT_STOCK_SELECT });
  if (!product) return null;

  const axes = axesFromVariants(product.stockItems);
  const storeRows = inventoryStoreIds.length
    ? await prisma.store.findMany({
        where: { id: { in: inventoryStoreIds }, deletedAt: null },
        orderBy: { name: 'asc' },
        select: { id: true, name: true },
      })
    : [];
  const storeNameById = new Map(storeRows.map((store) => [store.id, store.name]));
  const allowedStoreIds = storeRows.map((store) => store.id);

  const stockItemIds = product.stockItems.map((item) => item.id);
  const balances =
    stockItemIds.length > 0 && allowedStoreIds.length > 0
      ? await prisma.inventoryBalance.findMany({
          where: { stockItemId: { in: stockItemIds }, storeId: { in: allowedStoreIds }, bucket: { in: [...SCOPED_BUCKETS] } },
          select: { stockItemId: true, storeId: true, bucket: true, quantity: true },
        })
      : [];

  /*
   * Fold the same rows twice, with one scope for both halves of each figure:
   * this tab has a single authorised store set, so `order` and `visible` carry
   * the same total and the existing bucket shape is preserved unchanged.
   */
  const scope: StoreScopes = {
    orderStoreIds: allowedStoreIds,
    stockViewStoreIds: allowedStoreIds,
    visibleStoreIds: allowedStoreIds,
  };
  const figures = buildFigureIndex(balances, scope);

  const emptyStoreBuckets = (storeId: string): ProductInventoryStoreRow => ({
    storeId,
    storeName: storeNameById.get(storeId) ?? storeId,
    available: 0,
    booked: 0,
    incomingTransit: 0,
    outgoingTransit: 0,
    damaged: 0,
    complete: 0,
    lost: 0,
    inAir: 0,
    lostInAir: 0,
  });
  const bucketField: Record<string, keyof Omit<ProductInventoryStoreRow, 'storeId' | 'storeName'>> = {
    AVAILABLE: 'available',
    BOOKED: 'booked',
    INCOMING_TRANSIT: 'incomingTransit',
    OUTGOING_TRANSIT: 'outgoingTransit',
    DAMAGED: 'damaged',
    COMPLETE: 'complete',
    LOST: 'lost',
    IN_AIR: 'inAir',
    LOST_IN_AIR: 'lostInAir',
  };

  const byStoreItemId = new Map<string, Map<string, ProductInventoryStoreRow>>();
  for (const stockItemId of stockItemIds) {
    const perStore = new Map<string, ProductInventoryStoreRow>();
    for (const storeId of allowedStoreIds) perStore.set(storeId, emptyStoreBuckets(storeId));
    byStoreItemId.set(stockItemId, perStore);
  }
  for (const row of balances) {
    if (!row.storeId) continue;
    // Defence in depth: a balance in a store outside the authorised set can
    // never reach the response, whatever the query above returned.
    if (!storeNameById.has(row.storeId)) continue;
    const entry = byStoreItemId.get(row.stockItemId)?.get(row.storeId);
    const field = bucketField[row.bucket];
    if (!entry || !field) continue;
    entry[field] += row.quantity;
  }

  const items: ProductInventoryItemRow[] = product.stockItems.map((item) => {
    const attributeValueIds = item.variant
      ? item.variant.attributes.map((attribute) => attribute.attributeValueId)
      : [];
    const price = item.variant ? priceOf(item.variant, product.sellingPrice) : priceOf(item, product.sellingPrice);
    return {
      stockItemId: item.id,
      sku: item.sku,
      label: item.variant?.label ?? null,
      imageUrl: item.variant?.imageUrl ?? item.imageUrl ?? product.primaryImage,
      attributeValueIds,
      price,
      figures: figures.get(item.id) ?? emptyFigures(),
      isActive: item.isActive,
      variantId: item.variantId,
      byStore: allowedStoreIds.map((storeId) => byStoreItemId.get(item.id)!.get(storeId)!),
    };
  });

  const totals = emptyFigures();
  for (const item of items) {
    for (const key of Object.keys(totals) as Array<keyof StockBucketFigures>) {
      totals[key].order += item.figures[key].order;
      totals[key].visible += item.figures[key].visible;
    }
  }

  return {
    productId: product.id,
    title: product.title,
    baseSku: product.baseSku,
    status: product.status,
    productIsArchived: product.archivedAt !== null,
    axes,
    items,
    figures: totals,
    storeNames: storeRows.map((store) => store.name),
    hasInventoryScope: allowedStoreIds.length > 0,
  };
}

/**
 * The store-wise breakdown behind one stock item, for the Product Detail
 * Inventory tab — authorised by `inventory.view`, never by `inventory.stock.view`.
 *
 * The Stock page's `stockStoreBreakdownAction` answers the same shape of question
 * under a different permission, so this tab does not reuse it. Only stores the
 * user may view inventory in are returned; a store they may not read is absent
 * from the response rather than zeroed, so its existence is not disclosed either.
 */
export async function getProductInventoryStoreBreakdown(
  user: SessionUser,
  params: { stockItemIds: string[] },
): Promise<StockStoreBreakdown | null> {
  const stockItemIds = [...new Set(params.stockItemIds)].filter(Boolean);
  if (stockItemIds.length === 0) return null;
  const inventoryStoreIds = await resolveInventoryViewStoreIds(user);
  if (inventoryStoreIds.length === 0) return null;

  const items = await prisma.stockItem.findMany({
    where: { id: { in: stockItemIds } },
    select: { id: true, sku: true },
    orderBy: { sku: 'asc' },
  });
  if (items.length === 0) return null;
  const primary = items[0]!;
  const sku = items.length === 1 ? primary.sku : `${primary.sku} +${items.length - 1} more`;

  const stores = await prisma.store.findMany({
    where: { id: { in: inventoryStoreIds }, deletedAt: null },
    orderBy: { name: 'asc' },
    select: { id: true, name: true },
  });
  const allowedIds = stores.map((store) => store.id);
  const storeNameById = new Map(stores.map((store) => [store.id, store.name]));

  const storeBalances = allowedIds.length
    ? await prisma.inventoryBalance.findMany({
        where: { stockItemId: { in: items.map((item) => item.id) }, storeId: { in: allowedIds }, bucket: { in: [...SCOPED_BUCKETS] } },
        select: { stockItemId: true, storeId: true, bucket: true, quantity: true },
      })
    : [];

  type StoreBuckets = {
    available: number;
    booked: number;
    incomingTransit: number;
    outgoingTransit: number;
    damaged: number;
    complete: number;
    lost: number;
    inAir: number;
    lostInAir: number;
  };
  const emptyStoreBuckets = (): StoreBuckets => ({
    available: 0,
    booked: 0,
    incomingTransit: 0,
    outgoingTransit: 0,
    damaged: 0,
    complete: 0,
    lost: 0,
    inAir: 0,
    lostInAir: 0,
  });
  const byStore = new Map<string, StoreBuckets>();
  for (const store of stores) byStore.set(store.id, emptyStoreBuckets());
  for (const row of storeBalances) {
    if (!row.storeId) continue;
    if (!storeNameById.has(row.storeId)) continue;
    const entry = byStore.get(row.storeId);
    if (!entry) continue;
    if (row.bucket === 'AVAILABLE') entry.available += row.quantity;
    if (row.bucket === 'BOOKED') entry.booked += row.quantity;
    if (row.bucket === 'INCOMING_TRANSIT') entry.incomingTransit += row.quantity;
    if (row.bucket === 'OUTGOING_TRANSIT') entry.outgoingTransit += row.quantity;
    if (row.bucket === 'DAMAGED') entry.damaged += row.quantity;
    if (row.bucket === 'COMPLETE') entry.complete += row.quantity;
    if (row.bucket === 'LOST') entry.lost += row.quantity;
    if (row.bucket === 'IN_AIR') entry.inAir += row.quantity;
    if (row.bucket === 'LOST_IN_AIR') entry.lostInAir += row.quantity;
  }

  const rows: StockStoreBreakdownRow[] = stores.map((store) => {
    const entry = byStore.get(store.id)!;
    return {
      storeId: store.id,
      storeName: store.name,
      // Every store listed here is one the user may view inventory in, so the
      // scope label is always the inventory one.
      scope: 'STOCK_VIEW',
      // On hand is derived for display (Available + Booked) — never a bucket.
      onHand: entry.available + entry.booked,
      ...entry,
    };
  });

  return { stockItemId: primary.id, sku, rows };
}
