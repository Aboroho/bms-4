import 'server-only';

import { prisma } from '@/lib/db';
import { dec } from '@/lib/money';

/**
 * Inventory list read model (spec 4.1).
 *
 * The list is grouped by base product, because a product only means something to
 * staff as a whole ("3 variants, 12 on hand") and the spec's Stock status column
 * is explicitly "the worst variant". A null `storeId` means the consolidated
 * All-stores view, which sums every store and additionally reports units that
 * are In Transit (deducted at the source by a sent transfer, not yet received).
 */
export type StockStatus = 'NEGATIVE' | 'OUT' | 'LOW' | 'NORMAL';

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
  /** Variant photo, falling back to the product photo. */
  imageUrl: string | null;
  /** What this variant's sellable units are worth on hand, at cost. */
  stockValue: number;
  /** Per-store split, used by the "Stock by store" mini-table. */
  byStore: Array<{ storeId: string; storeName: string; onHand: number; reserved: number; available: number }>;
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
  /** On-hand value of the whole product at cost, damaged units excluded. */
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
async function inTransitByStockItem(stockItemIds: string[]): Promise<Map<string, number>> {
  const result = new Map<string, number>();
  if (stockItemIds.length === 0) return result;
  const lines = await prisma.transferLine.findMany({
    where: { stockItemId: { in: stockItemIds }, transfer: { status: 'IN_TRANSIT' } },
    select: { stockItemId: true, quantity: true },
  });
  for (const line of lines) result.set(line.stockItemId, (result.get(line.stockItemId) ?? 0) + line.quantity);
  return result;
}

export async function getInventoryOverview(params: {
  /** null = consolidated across every store the user may see. */
  storeId: string | null;
  q?: string;
  categoryId?: string;
  brandId?: string;
  /** Normal | Low | Out | Negative — filtered on the product's worst variant. */
  stockStatus?: string;
  page: number;
  pageSize: number;
  /** Whether unit costs may be shown at all (costs.view). */
  includeValue: boolean;
}): Promise<{ rows: ProductStockRow[]; total: number; summary: InventorySummary }> {
  const balanceWhere = {
    ...(params.storeId ? { storeId: params.storeId } : {}),
    stockItem: {
      is: {
        isActive: true,
        ...(params.q ? { OR: [{ sku: { contains: params.q } }, { title: { contains: params.q } }] } : {}),
        ...(params.categoryId || params.brandId
          ? {
              variant: {
                is: {
                  product: {
                    ...(params.categoryId ? { categoryId: params.categoryId } : {}),
                    ...(params.brandId ? { brandId: params.brandId } : {}),
                  },
                },
              },
            }
          : {}),
      },
    },
  };

  const balances = await prisma.inventoryStockBalance.findMany({
    where: balanceWhere,
    select: {
      stockItemId: true,
      storeId: true,
      onHand: true,
      reserved: true,
      pendingInspection: true,
      damaged: true,
      store: { select: { id: true, name: true } },
      stockItem: {
        select: {
          id: true,
          sku: true,
          title: true,
          variantLabel: true,
          imageUrl: true,
          lowStockThreshold: true,
          product: {
            select: { id: true, title: true, baseSku: true, primaryImage: true, lowStockThreshold: true, purchaseCost: true, categoryId: true, brandId: true },
          },
          variant: {
            select: {
              productId: true,
              imageUrl: true,
              purchaseCost: true,
              attributes: { select: { attributeValue: { select: { value: true } } } },
              product: {
                select: {
                  id: true,
                  title: true,
                  baseSku: true,
                  primaryImage: true,
                  lowStockThreshold: true,
                  purchaseCost: true,
                  categoryId: true,
                  brandId: true,
                },
              },
            },
          },
        },
      },
    },
  });

  const stockItemIds = balances.map((balance) => balance.stockItemId);
  const transit = params.storeId ? new Map<string, number>() : await inTransitByStockItem(stockItemIds);

  // Group balances into one row per base product.
  const products = new Map<string, ProductStockRow>();
  const variants = new Map<string, VariantStock & { productId: string }>();
  for (const balance of balances) {
    // Stock items without a variant row (regular products) still belong to a product.
    const variantRow = balance.stockItem.variant;
    const product = variantRow ? variantRow.product : balance.stockItem.product;
    const threshold = balance.stockItem.lowStockThreshold ?? product.lowStockThreshold ?? null;
    const available = balance.onHand - balance.reserved;
    const status = statusOf(available, threshold);
    // Cost comes from the variant, then the product, so a red "low value" chip is
    // never an accident of which row got read first.
    const unitCost = dec(balance.stockItem.variant?.purchaseCost ?? product.purchaseCost ?? 0).toNumber();

    let variant = variants.get(balance.stockItemId);
    if (!variant) {
      variant = {
        stockItemId: balance.stockItemId,
        sku: balance.stockItem.sku,
        variantLabel: balance.stockItem.variantLabel,
        attributes: variantRow ? variantRow.attributes.map((attribute) => attribute.attributeValue.value) : [],
        onHand: 0,
        reserved: 0,
        available: 0,
        pendingInspection: 0,
        damaged: 0,
        threshold,
        status,
        imageUrl: balance.stockItem.imageUrl ?? (variantRow ? variantRow.imageUrl : null) ?? product.primaryImage,
        stockValue: 0,
        byStore: [],
        productId: product.id,
      };
      variants.set(balance.stockItemId, variant);
    }
    variant.onHand += balance.onHand;
    variant.reserved += balance.reserved;
    variant.pendingInspection += balance.pendingInspection;
    variant.damaged += balance.damaged;
    // Damaged stock is not sellable, so it is not part of the value shown.
    variant.stockValue += (balance.onHand + balance.pendingInspection) * unitCost;
    variant.byStore.push({
      storeId: balance.storeId,
      storeName: balance.store.name,
      onHand: balance.onHand,
      reserved: balance.reserved,
      available: balance.onHand - balance.reserved,
    });

    let row = products.get(product.id);
    if (!row) {
      row = {
        productId: product.id,
        title: product.title,
        baseSku: product.baseSku,
        imageUrl: product.primaryImage ?? balance.stockItem.imageUrl,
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
    }
    row.onHand += balance.onHand;
    row.reserved += balance.reserved;
    row.pendingInspection += balance.pendingInspection;
    row.damaged += balance.damaged;
    row.stockValue += (balance.onHand + balance.pendingInspection) * unitCost;
  }

  // Recompute each variant's availability now that its stores are summed, then
  // roll the variants up into their product.
  for (const variant of variants.values()) {
    variant.available = variant.onHand - variant.reserved;
    variant.status = statusOf(variant.available, variant.threshold);
    variant.byStore.sort((a, b) => a.storeName.localeCompare(b.storeName));
    const product = products.get(variant.productId);
    if (!product) continue;
    product.variants.push(variant);
    product.statusCounts[variant.status] += 1;
  }
  for (const product of products.values()) {
    product.available = product.onHand - product.reserved;
    product.inTransit = product.variants.reduce((total, variant) => total + (transit.get(variant.stockItemId) ?? 0), 0);
    product.status = worstStatus(product.variants.map((variant) => variant.status));
  }

  const all = [...products.values()].sort((a, b) => a.title.localeCompare(b.title));

  // Summary covers everything the current search/filters match, not just the page.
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
  }
  for (const product of all) {
    summary.onHand += product.onHand;
    summary.reserved += product.reserved;
    summary.available += product.available;
    summary.pendingInspection += product.pendingInspection;
    summary.damaged += product.damaged;
    summary.inTransit += product.inTransit;
  }

  if (params.includeValue) {
    // Average Cost x (On-hand + Pending Inspection + In Transit); damaged excluded.
    const stocks = await prisma.stockItem.findMany({
      where: { id: { in: stockItemIds } },
      select: { id: true, averageCost: true },
    });
    const cost = new Map(stocks.map((stock) => [stock.id, stock.averageCost]));
    for (const variant of variants.values()) {
      const unitCost = cost.get(variant.stockItemId);
      if (!unitCost) continue;
      const units = variant.onHand + variant.pendingInspection + (transit.get(variant.stockItemId) ?? 0);
      summary.inventoryValue += units * dec(unitCost).toNumber();
    }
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
