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
} from '../../shared';
import { prisma } from '@/lib/db';
import { resolveStoreScopes, type StoreScopes } from '@/lib/auth/store-scopes';
import { can } from '@/lib/auth/authorize';
import type { SessionUser } from '@/lib/auth/session';


/**
 * Stock page read model (`/stock`).
 *
 * This is deliberately NOT the inventory management read model: it never reads
 * cost, never reads movement history and never returns a mutation hook. It adds
 * one thing the inventory list does not have — two independent store scopes:
 *
 *   order scope   = the user's order-creation stores
 *   visible scope = the deduplicated union of order-creation + stock-visibility
 *
 * Every bucket is reported as `order (visible)`. `IN_AIR` is business-wide, so
 * it is read once without a store filter and reported identically in both
 * scopes — summing it per scope would make the same global figure change just
 * because a user can see a different number of stores.
 *
 * Balances for a page of products are read in two queries (one for the store
 * scopes, one for the business-wide In Air figure); nothing is fetched per
 * variant and no cost column is selected.
 */

export const STOCK_PAGE_SIZE = 24;

export type {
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

const SCOPED_BUCKETS = ['AVAILABLE', 'BOOKED', 'INCOMING_TRANSIT'] as const;

function emptyFigures(): StockBucketFigures {
  return {
    available: { order: 0, visible: 0 },
    booked: { order: 0, visible: 0 },
    inAir: { order: 0, visible: 0 },
    incomingTransit: { order: 0, visible: 0 },
  };
}

function priceOf(candidate: { discountPrice: Prisma.Decimal | null; sellingPrice: Prisma.Decimal | null }, fallback: Prisma.Decimal): string {
  return (candidate.discountPrice ?? candidate.sellingPrice ?? fallback).toString();
}

const STOCK_SELECT = {
  id: true,
  title: true,
  baseSku: true,
  primaryImage: true,
  sellingPrice: true,
  discountPrice: true,
  category: { select: { name: true } },
  attributes: {
    orderBy: [{ attribute: { position: 'asc' } }],
    select: {
      attributeId: true,
      attribute: {
        select: {
          name: true,
          values: { where: { isActive: true }, select: { id: true, value: true }, orderBy: { position: 'asc' } },
        },
      },
      // The values THIS product configured, which is what keeps one product's
      // filter chips from offering another product's options.
      values: { select: { attributeValueId: true } },
    },
  },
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
          attributes: {
            orderBy: [
              { attributeValue: { attribute: { position: 'asc' } } },
              { attributeValue: { position: 'asc' } },
            ],
            select: { attributeValueId: true },
          },
        },
      },
    },
  },
} satisfies Prisma.ProductSelect;

type StockProductRowSource = Prisma.ProductGetPayload<{ select: typeof STOCK_SELECT }>;

/** Groups balance rows per stock item and folds them into both scopes. */
function buildFigureIndex(
  balances: BalanceRow[],
  inAir: BalanceRow[],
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
            : null;
    if (!target) continue;
    if (orderStores.has(row.storeId)) target.order += row.quantity;
    if (visibleStores.has(row.storeId)) target.visible += row.quantity;
  }

  // In Air is business-wide: one global figure, reported identically in both
  // scopes so it never inflates with the number of stores a user can see.
  for (const row of inAir) {
    const figures = figuresFor(row.stockItemId);
    figures.inAir.order += row.quantity;
    figures.inAir.visible += row.quantity;
  }

  return index;
}

function mapProduct(product: StockProductRowSource, figures: Map<string, StockBucketFigures>): StockProductRow | null {
  const axes: StockAxis[] = product.attributes
    .map((attribute) => {
      const configured = new Set(attribute.values.map((value) => value.attributeValueId));
      return {
        attributeId: attribute.attributeId,
        name: attribute.attribute.name,
        values: attribute.attribute.values
          .filter((value) => configured.has(value.id))
          .map((value) => ({ id: value.id, value: value.value })),
      };
    })
    .filter((axis) => axis.values.length > 0);

  const configuredValueIds = new Set(axes.flatMap((axis) => axis.values.map((value) => value.id)));

  const variants: StockVariantRow[] = [];
  for (const item of product.stockItems) {
    const attributeValueIds = item.variant
      ? item.variant.attributes.map((attribute) => attribute.attributeValueId).filter((id) => configuredValueIds.has(id))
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
    totals.inAir.order += variant.figures.inAir.order;
    totals.inAir.visible += variant.figures.inAir.visible;
    totals.incomingTransit.order += variant.figures.incomingTransit.order;
    totals.incomingTransit.visible += variant.figures.incomingTransit.visible;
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
 * One page of base products with variant-level figures in both scopes.
 * Store scopes are resolved server-side from the session — a client-supplied
 * store id is never part of this query.
 */
export type StockScopeLabels = {
  order: string[];
  stockView: string[];
};

export async function getStockVisibilityPage(
  user: SessionUser,
  params: { q?: string; categoryId?: string; brandId?: string; page: number; pageSize?: number },
): Promise<{
  rows: StockProductRow[];
  total: number;
  page: number;
  pageCount: number;
  scopes: StoreScopes;
  scopeLabels: StockScopeLabels;
}> {
  const scopes = await resolveStoreScopes(user);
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

  const where: Prisma.ProductWhereInput = {
    archivedAt: null,
    stockItems: { some: itemFilters.length ? { AND: itemFilters } : {} },
  };

  const [products, total] = await Promise.all([
    prisma.product.findMany({
      where,
      orderBy: { title: 'asc' },
      skip: (Math.max(params.page, 1) - 1) * pageSize,
      take: pageSize,
      select: STOCK_SELECT,
    }),
    prisma.product.count({ where }),
  ]);

  const stockItemIds = products.flatMap((product) => product.stockItems.map((item) => item.id));
  let figures = new Map<string, StockBucketFigures>();
  if (stockItemIds.length > 0 && scopes.visibleStoreIds.length > 0) {
    const [storeBalances, inAirBalances] = await Promise.all([
      prisma.inventoryBalance.findMany({
        where: { stockItemId: { in: stockItemIds }, storeId: { in: scopes.visibleStoreIds }, bucket: { in: [...SCOPED_BUCKETS] } },
        select: { stockItemId: true, storeId: true, bucket: true, quantity: true },
      }),
      // No store filter: In Air is read business-wide, once.
      prisma.inventoryBalance.findMany({
        where: { stockItemId: { in: stockItemIds }, bucket: 'IN_AIR' },
        select: { stockItemId: true, storeId: true, bucket: true, quantity: true },
      }),
    ]);
    figures = buildFigureIndex(storeBalances, inAirBalances, scopes);
  }

  const rows = products
    .map((product) => mapProduct(product, figures))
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
 * Read-only: this returns quantities and nothing else.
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

  const [storeBalances, inAirBalances] = await Promise.all([
    prisma.inventoryBalance.findMany({
      where: { stockItemId: { in: items.map((item) => item.id) }, storeId: { in: scopes.visibleStoreIds }, bucket: { in: [...SCOPED_BUCKETS] } },
      select: { stockItemId: true, storeId: true, bucket: true, quantity: true },
    }),
    prisma.inventoryBalance.findMany({
      where: { stockItemId: { in: items.map((item) => item.id) }, bucket: 'IN_AIR' },
      select: { stockItemId: true, storeId: true, bucket: true, quantity: true },
    }),
  ]);

  const stores = scopes.visibleStoreIds.length
    ? await prisma.store.findMany({
        where: { id: { in: scopes.visibleStoreIds } },
        orderBy: { name: 'asc' },
        select: { id: true, name: true },
      })
    : [];

  const byStore = new Map<string, { available: number; booked: number; inAir: number; incomingTransit: number }>();
  for (const store of stores) byStore.set(store.id, { available: 0, booked: 0, inAir: 0, incomingTransit: 0 });
  for (const row of storeBalances) {
    if (!row.storeId) continue;
    const entry = byStore.get(row.storeId);
    if (!entry) continue;
    if (row.bucket === 'AVAILABLE') entry.available += row.quantity;
    if (row.bucket === 'BOOKED') entry.booked += row.quantity;
    if (row.bucket === 'INCOMING_TRANSIT') entry.incomingTransit += row.quantity;
    if (row.bucket === 'IN_AIR') entry.inAir += row.quantity;
  }
  // No store rows at all still deserves a readable "nothing here" answer rather
  // than an error: a brand-new product has a SKU before it has balances.

  const rows: StockStoreBreakdownRow[] = stores.map((store) => {
    const entry = byStore.get(store.id)!;
    return {
      storeId: store.id,
      storeName: store.name,
      scope: scopeLabelFor(scopes, store.id),
      ...entry,
    };
  });

  const inAirBusinessWide = inAirBalances.reduce((total, row) => total + row.quantity, 0);

  return { stockItemId: primary.id, sku, rows, inAirBusinessWide };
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
