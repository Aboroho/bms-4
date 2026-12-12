import 'server-only';

import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { dec } from '@/lib/money';
import { PRODUCT_ATTRIBUTE_IMAGE_SELECT, attributeImageMap, resolveStockItemImage } from '@/features/catalogue/image-inheritance';

/**
 * Inventory list read model (spec 4.1).
 *
 * Stock items are the root of this read model rather than balance rows: a new
 * product has a sellable SKU before it has any balance rows, and still needs to
 * appear as zero / out of stock. Per-store balances are zero-filled for every
 * visible store, while the main quantity columns follow the selected store (or
 * the consolidated all-stores scope).
 */
export type StockStatus = 'NEGATIVE' | 'OUT' | 'LOW' | 'NORMAL';

export type StoreStock = {
  storeId: string;
  storeName: string;
  onHand: number;
  reserved: number;
  available: number;
};

export type VariantStock = {
  stockItemId: string;
  sku: string;
  variantLabel: string | null;
  attributes: string[];
  onHand: number;
  reserved: number;
  available: number;
  pendingInspection: number;
  damaged: number;
  threshold: number | null;
  status: StockStatus;
  /** Variant -> attribute value -> product image. */
  imageUrl: string | null;
  /** Average-cost value of on-hand, pending-inspection, and visible in-transit units. */
  stockValue: number;
  /** Every visible store, including stores with no balance row. */
  byStore: StoreStock[];
  /** Sum of the visible-store split, independent of the selected-store filter. */
  byStoreTotal: Omit<StoreStock, 'storeId' | 'storeName'>;
  byStoreTotalLabel: string;
};

export type ProductStockRow = {
  productId: string;
  title: string;
  baseSku: string;
  imageUrl: string | null;
  onHand: number;
  reserved: number;
  available: number;
  pendingInspection: number;
  damaged: number;
  inTransit: number;
  status: StockStatus;
  statusCounts: Record<StockStatus, number>;
  /** Average-cost value of the whole product, damaged units excluded. */
  stockValue: number;
  variants: VariantStock[];
};

export type InventorySummary = {
  onHand: number;
  reserved: number;
  available: number;
  lowStockVariants: number;
  outOfStockVariants: number;
  pendingInspection: number;
  damaged: number;
  inTransit: number;
  /** Cost of sellable + inspection + in-transit units; damaged is excluded. */
  inventoryValue: number;
};

/** No status threshold configured anywhere: treat "low" as at or below this. */
const FALLBACK_LOW_THRESHOLD = 5;

function statusOf(available: number, threshold: number | null): StockStatus {
  if (available < 0) return 'NEGATIVE';
  if (available === 0) return 'OUT';
  const limit = threshold ?? FALLBACK_LOW_THRESHOLD;
  return available <= limit ? 'LOW' : 'NORMAL';
}

const STATUS_RANK: Record<StockStatus, number> = { NEGATIVE: 0, OUT: 1, LOW: 2, NORMAL: 3 };

/** The worst variant decides the product's indicator. */
function worstStatus(statuses: StockStatus[]): StockStatus {
  return statuses.reduce<StockStatus>((worst, current) => (STATUS_RANK[current] < STATUS_RANK[worst] ? current : worst), 'NORMAL');
}

/** Units sitting between stores: deducted at the source, not yet received. */
async function inTransitByStockItem(stockItemIds: string[], storeIds: string[]): Promise<Map<string, number>> {
  const result = new Map<string, number>();
  if (stockItemIds.length === 0 || storeIds.length === 0) return result;
  const lines = await prisma.transferLine.findMany({
    where: {
      stockItemId: { in: stockItemIds },
      transfer: { status: 'IN_TRANSIT', fromStoreId: { in: storeIds } },
    },
    select: { stockItemId: true, quantity: true },
  });
  for (const line of lines) result.set(line.stockItemId, (result.get(line.stockItemId) ?? 0) + line.quantity);
  return result;
}

export async function getInventoryOverview(params: {
  /** null = consolidated across the stores supplied below. */
  storeId: string | null;
  /** Stores the signed-in user may see; used to zero-fill the breakdown. */
  stores: Array<{ id: string; name: string }>;
  /** Label for the sum of those stores (business-wide for administrators). */
  storeTotalLabel?: string;
  q?: string;
  categoryId?: string;
  brandId?: string;
  /** Normal | Low | Out | Negative — filtered on the product's worst variant. */
  stockStatus?: string;
  page: number;
  pageSize: number;
  /** Whether unit costs may be shown at all (costs.view). */
  includeValue: boolean;
  /** Restrict to specific products (used by exact-match global search). */
  productIds?: string[];
}): Promise<{ rows: ProductStockRow[]; total: number; summary: InventorySummary }> {
  const itemFilters: Prisma.StockItemWhereInput[] = [];
  if (params.productIds?.length) {
    itemFilters.push({ productId: { in: params.productIds } });
  }
  if (params.q) {
    itemFilters.push({
      OR: [
        { sku: { contains: params.q } },
        { title: { contains: params.q } },
        { product: { is: { title: { contains: params.q } } } },
        { product: { is: { baseSku: { contains: params.q } } } },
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

  const stores = params.stores;
  const storeIds = stores.map((store) => store.id);
  const stockItems = await prisma.stockItem.findMany({
    where: { isActive: true, ...(itemFilters.length ? { AND: itemFilters } : {}) },
    select: {
      id: true,
      sku: true,
      title: true,
      variantLabel: true,
      imageUrl: true,
      lowStockThreshold: true,
      averageCost: true,
      product: {
        select: {
          id: true,
          title: true,
          baseSku: true,
          primaryImage: true,
          lowStockThreshold: true,
          attributes: {
            orderBy: { attribute: { position: 'asc' } },
            select: PRODUCT_ATTRIBUTE_IMAGE_SELECT,
          },
        },
      },
      variant: {
        select: {
          id: true,
          label: true,
          imageUrl: true,
          attributes: {
            orderBy: { attributeValue: { attribute: { position: 'asc' } } },
            select: { attributeValueId: true, attributeValue: { select: { value: true } } },
          },
        },
      },
      stockBalances: {
        where: { storeId: { in: storeIds } },
        select: { storeId: true, onHand: true, reserved: true, pendingInspection: true, damaged: true },
      },
    },
  });

  const stockItemIds = stockItems.map((item) => item.id);
  const averageCostByStockItem = new Map<string, number>();
  if (params.includeValue) {
    for (const stock of stockItems) {
      if (stock.averageCost !== null) averageCostByStockItem.set(stock.id, dec(stock.averageCost).toNumber());
    }
  }
  const transit = params.storeId ? new Map<string, number>() : await inTransitByStockItem(stockItemIds, storeIds);

  // Group stock items (including those without balance rows) into base products.
  const products = new Map<string, ProductStockRow>();
  const variants = new Map<string, VariantStock & { productId: string }>();
  const attributeImagesByProduct = new Map<string, Map<string, string | null>>();

  for (const item of stockItems) {
    const product = item.product;
    const variantRow = item.variant;
    const threshold = item.lowStockThreshold ?? product.lowStockThreshold ?? null;
    const unitCost = averageCostByStockItem.get(item.id) ?? 0;
    const storedBalances = new Map(item.stockBalances.map((balance) => [balance.storeId, balance]));
    const byStore: StoreStock[] = stores.map((store) => {
      const balance = storedBalances.get(store.id);
      const onHand = balance?.onHand ?? 0;
      const reserved = balance?.reserved ?? 0;
      return { storeId: store.id, storeName: store.name, onHand, reserved, available: onHand - reserved };
    });
    const byStoreTotal = byStore.reduce(
      (total, store) => ({
        onHand: total.onHand + store.onHand,
        reserved: total.reserved + store.reserved,
        available: total.available + store.available,
      }),
      { onHand: 0, reserved: 0, available: 0 },
    );
    const inScope = params.storeId
      ? item.stockBalances.filter((balance) => balance.storeId === params.storeId)
      : item.stockBalances;
    const onHand = inScope.reduce((total, balance) => total + balance.onHand, 0);
    const reserved = inScope.reduce((total, balance) => total + balance.reserved, 0);
    const pendingInspection = inScope.reduce((total, balance) => total + balance.pendingInspection, 0);
    const damaged = inScope.reduce((total, balance) => total + balance.damaged, 0);
    const available = onHand - reserved;
    const status = statusOf(available, threshold);
    const inTransit = transit.get(item.id) ?? 0;
    const stockValue = params.includeValue
      ? (onHand + pendingInspection + inTransit) * unitCost
      : 0;

    let attributeImages = attributeImagesByProduct.get(product.id);
    if (!attributeImages) {
      attributeImages = attributeImageMap(product.attributes);
      attributeImagesByProduct.set(product.id, attributeImages);
    }
    const imageUrl = resolveStockItemImage({
      stockItemImage: item.imageUrl,
      variant: variantRow
        ? {
            imageUrl: variantRow.imageUrl,
            attributeValueIds: variantRow.attributes.map((attribute) => attribute.attributeValueId),
          }
        : null,
      attributeImages,
      productImage: product.primaryImage,
    });

    const variant: VariantStock & { productId: string } = {
      stockItemId: item.id,
      sku: item.sku,
      variantLabel: variantRow?.label ?? item.variantLabel,
      attributes: variantRow?.attributes.map((attribute) => attribute.attributeValue.value) ?? [],
      onHand,
      reserved,
      available,
      pendingInspection,
      damaged,
      threshold,
      status,
      imageUrl,
      stockValue,
      byStore,
      byStoreTotal,
      byStoreTotalLabel: params.storeTotalLabel ?? 'Visible-store total',
      productId: product.id,
    };
    variants.set(item.id, variant);

    let row = products.get(product.id);
    if (!row) {
      row = {
        productId: product.id,
        title: product.title,
        baseSku: product.baseSku,
        imageUrl: product.primaryImage ?? imageUrl,
        onHand: 0,
        reserved: 0,
        available: 0,
        pendingInspection: 0,
        damaged: 0,
        inTransit: 0,
        status: 'NORMAL',
        statusCounts: { NEGATIVE: 0, OUT: 0, LOW: 0, NORMAL: 0 },
        stockValue: 0,
        variants: [],
      };
      products.set(product.id, row);
    } else if (!row.imageUrl && imageUrl) {
      row.imageUrl = imageUrl;
    }
    row.onHand += onHand;
    row.reserved += reserved;
    row.pendingInspection += pendingInspection;
    row.damaged += damaged;
    row.stockValue += stockValue;
  }

  for (const variant of variants.values()) {
    const product = products.get(variant.productId);
    if (!product) continue;
    product.variants.push(variant);
    product.statusCounts[variant.status] += 1;
  }
  for (const product of products.values()) {
    product.available = product.onHand - product.reserved;
    product.inTransit = product.variants.reduce((total, variant) => total + (transit.get(variant.stockItemId) ?? 0), 0);
    product.status = worstStatus(product.variants.map((variant) => variant.status));
    product.variants.sort((a, b) => a.sku.localeCompare(b.sku));
  }

  const all = [...products.values()].sort((a, b) => a.title.localeCompare(b.title));

  // Summary covers all products matching the search/category filters, not just the page.
  const summary: InventorySummary = {
    onHand: 0,
    reserved: 0,
    available: 0,
    lowStockVariants: 0,
    outOfStockVariants: 0,
    pendingInspection: 0,
    damaged: 0,
    inTransit: 0,
    inventoryValue: 0,
  };
  for (const variant of variants.values()) {
    summary.lowStockVariants += variant.status === 'LOW' ? 1 : 0;
    summary.outOfStockVariants += variant.status === 'OUT' || variant.status === 'NEGATIVE' ? 1 : 0;
    summary.inventoryValue += variant.stockValue;
  }
  for (const product of all) {
    summary.onHand += product.onHand;
    summary.reserved += product.reserved;
    summary.available += product.available;
    summary.pendingInspection += product.pendingInspection;
    summary.damaged += product.damaged;
    summary.inTransit += product.inTransit;
  }


  const filtered =
    params.stockStatus && params.stockStatus !== 'ALL'
      ? all.filter((product) => product.status === params.stockStatus)
      : all;

  const start = (params.page - 1) * params.pageSize;
  return {
    rows: filtered.slice(start, start + params.pageSize),
    total: filtered.length,
    summary,
  };
}
