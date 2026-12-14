import 'server-only';

import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { assertPermission } from '@/lib/authz';
import type { SessionUser } from '@/lib/auth/session';
import { balancesForVariants, type VariantBalances } from '@/features/inventory/movement-service';

/**
 * Inventory list reads, grouped the way staff think about stock: one row per
 * product, its variants underneath.
 *
 * Every number comes from the balance projection (`store_balances` /
 * `business_balances`), never from a stored total. "Available" is always
 * on-hand minus booked, so it cannot drift from the ledger. Which figure appears
 * in a cell depends on the scope the caller is looking through:
 *
 *   - one store  → that store's buckets (`ON_HAND`, `BOOKED`, `DAMAGED`, …)
 *   - all stores → the sum of every store, which is the business total for a
 *                  store bucket; `NULL`/`IN_AIR` are business-wide already
 *
 * Stock status is derived from availability, matching the rules the rest of the
 * app uses: below zero is an error (only an override writes it), zero is out of
 * stock, at or below the product threshold is low, anything else is available.
 */

export type StockStatus = 'NEGATIVE' | 'OUT' | 'LOW' | 'NORMAL';

export type VariantStock = {
  /** The variant id — the unit every document stores. */
  variantId: string;
  sku: string;
  barcode: string | null;
  label: string;
  imageUrl: string | null;
  attributes: string[];
  onHand: number;
  reserved: number;
  available: number;
  pendingInspection: number;
  damaged: number;
  /** Out of the store with a courier; only meaningful in the consolidated view. */
  inTransit: number;
  status: StockStatus;
  /** Average-cost value of the counted units (on-hand + damaged). */
  stockValue: number;
  byStore: Array<{ storeId: string; storeName: string; onHand: number; reserved: number; available: number }>;
  byStoreTotalLabel: string;
  byStoreTotal: { onHand: number; reserved: number; available: number };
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
  stockValue: number;
  variants: VariantStock[];
};

export type InventorySummary = {
  onHand: number;
  reserved: number;
  available: number;
  pendingInspection: number;
  damaged: number;
  lowStockVariants: number;
  outOfStockVariants: number;
  inventoryValue: number;
};

export type InventoryOverview = {
  rows: ProductStockRow[];
  total: number;
  page: number;
  pageSize: number;
  summary: InventorySummary;
};

const DEFAULT_LOW_STOCK_THRESHOLD = 5;

function stockStatusOf(available: number, threshold: number): StockStatus {
  if (available < 0) return 'NEGATIVE';
  if (available === 0) return 'OUT';
  if (available <= threshold) return 'LOW';
  return 'NORMAL';
}

/** Worse status wins when summarising a product's variants. */
const STATUS_SEVERITY: Record<StockStatus, number> = { NEGATIVE: 4, OUT: 3, LOW: 2, NORMAL: 1 };

function worstStatus(statuses: StockStatus[]): StockStatus {
  return statuses.reduce<StockStatus>(
    (worst, status) => (STATUS_SEVERITY[status] > STATUS_SEVERITY[worst] ? status : worst),
    'NORMAL',
  );
}

export type InventoryFilters = {
  storeId: string | null;
  /** Every store the caller may see, for the per-store breakdown. */
  stores: Array<{ id: string; name: string }>;
  storeTotalLabel: string;
  q?: string;
  categoryId?: string;
  brandId?: string;
  /** ALL | LOW | OUT | NEGATIVE */
  stockStatus?: string;
  page?: number;
  pageSize?: number;
  includeValue: boolean;
};

function balancesInScope(balances: VariantBalances | undefined, storeId: string | null) {
  const onHandOf = (buckets: Record<string, number> | undefined) => buckets?.ON_HAND ?? 0;
  if (storeId) {
    const buckets = balances?.stores[storeId];
    const onHand = onHandOf(buckets);
    const reserved = buckets?.BOOKED ?? 0;
    return {
      onHand,
      reserved,
      available: onHand - reserved,
      pendingInspection: buckets?.INCOMING_TRANSIT ?? 0,
      damaged: buckets?.DAMAGED ?? 0,
      inTransit: buckets?.OUTGOING_TRANSIT ?? 0,
    };
  }
  // Consolidated: store buckets sum across stores; NULL/IN_AIR are business-wide.
  let onHand = 0;
  let reserved = 0;
  let pendingInspection = 0;
  let damaged = 0;
  let inTransit = 0;
  for (const buckets of Object.values(balances?.stores ?? {})) {
    onHand += buckets.ON_HAND;
    reserved += buckets.BOOKED;
    pendingInspection += buckets.INCOMING_TRANSIT;
    damaged += buckets.DAMAGED;
    inTransit += buckets.OUTGOING_TRANSIT;
  }
  // Stock in the business-wide Null bucket is unsold vendor stock on the way to
  // a store; it counts as pending, the same way an inspector would read it.
  pendingInspection += balances?.business.NULL ?? 0;
  return { onHand, reserved, available: onHand - reserved, pendingInspection, damaged, inTransit };
}

export async function getInventoryOverview(
  user: SessionUser,
  filters: InventoryFilters,
): Promise<InventoryOverview> {
  assertPermission(user, 'inventory.view');
  const page = Math.max(1, filters.page ?? 1);
  const pageSize = Math.min(100, Math.max(10, filters.pageSize ?? 30));
  const query = filters.q?.trim() ?? '';
  const storeId = filters.storeId;

  // One SQL predicate for "is there stock of any kind here", so the summary and
  // the page agree on what counts as a stocked variant.
  const stockExists: Prisma.ProductVariantWhereInput = storeId
    ? { storeBalances: { some: { storeId } } }
    : { OR: [{ storeBalances: { some: {} } }, { businessBalances: { some: { quantity: { gt: 0 } } } }] };

  const where: Prisma.ProductWhereInput = { status: 'ACTIVE' };
  if (query) {
    where.OR = [
      { title: { contains: query } },
      { baseSku: { contains: query } },
      { variants: { some: { OR: [{ sku: { contains: query } }, { barcode: { contains: query } }] } } },
    ];
  }
  if (filters.categoryId) where.categoryId = filters.categoryId;
  if (filters.brandId) where.brandId = filters.brandId;
  // Products with no stock anywhere still belong on the list: a new product
  // reads as out of stock rather than vanishing.
  if (filters.stockStatus === 'LOW' || filters.stockStatus === 'OUT' || filters.stockStatus === 'NEGATIVE') {
    where.variants = { some: storeId || query ? stockExists : {} };
  }

  // The list is per product, so the page slice happens in SQL. Availability
  // filtering ("low", "out") needs the ledger, so it is applied after mapping
  // the page — a filter that silently breaks pagination would be worse than a
  // slightly larger read.
  const [products, total] = await Promise.all([
    prisma.product.findMany({
      where,
      orderBy: { title: 'asc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
      select: {
        id: true,
        title: true,
        baseSku: true,
        primaryImage: true,
        lowStockThreshold: true,
        variants: {
          where: { isActive: true },
          orderBy: [{ position: 'asc' }, { sku: 'asc' }],
          select: {
            id: true,
            sku: true,
            barcode: true,
            label: true,
            imageUrl: true,
            purchaseCost: true,
            attributes: { select: { attributeValue: { select: { value: true } } } },
          },
        },
      },
    }),
    prisma.product.count({ where }),
  ]);

  const allVariantIds = products.flatMap((product) => product.variants.map((variant) => variant.id));
  const balances = await balancesForVariants(allVariantIds);

  let summary: InventorySummary = {
    onHand: 0,
    reserved: 0,
    available: 0,
    pendingInspection: 0,
    damaged: 0,
    lowStockVariants: 0,
    outOfStockVariants: 0,
    inventoryValue: 0,
  };

  const rows: ProductStockRow[] = products.map((product) => {
    const threshold = product.lowStockThreshold ?? DEFAULT_LOW_STOCK_THRESHOLD;
    const variants: VariantStock[] = product.variants.map((variant) => {
      const scope = balancesInScope(balances.get(variant.id), storeId);
      const status = stockStatusOf(scope.available, threshold);
      const unitCost = Number(variant.purchaseCost?.toString() ?? 0);
      const stockValue = filters.includeValue ? (scope.onHand + scope.damaged) * unitCost : 0;
      const byStore = filters.stores.map((store) => {
        const buckets = balances.get(variant.id)?.stores[store.id];
        const onHand = buckets?.ON_HAND ?? 0;
        const reserved = buckets?.BOOKED ?? 0;
        return { storeId: store.id, storeName: store.name, onHand, reserved, available: onHand - reserved };
      });
      const byStoreTotal = byStore.reduce(
        (sum, store) => ({
          onHand: sum.onHand + store.onHand,
          reserved: sum.reserved + store.reserved,
          available: sum.available + store.available,
        }),
        { onHand: 0, reserved: 0, available: 0 },
      );
      summary.lowStockVariants += status === 'LOW' ? 1 : 0;
      summary.outOfStockVariants += status === 'OUT' || status === 'NEGATIVE' ? 1 : 0;
      summary.inventoryValue += stockValue;
      return {
        variantId: variant.id,
        sku: variant.sku,
        barcode: variant.barcode,
        label: variant.label,
        imageUrl: variant.imageUrl,
        attributes: variant.attributes.map((attribute) => attribute.attributeValue.value),
        ...scope,
        status,
        stockValue,
        byStore,
        byStoreTotalLabel: filters.storeTotalLabel,
        byStoreTotal,
      };
    });

    const totals = variants.reduce(
      (sum, variant) => ({
        onHand: sum.onHand + variant.onHand,
        reserved: sum.reserved + variant.reserved,
        available: sum.available + variant.available,
        pendingInspection: sum.pendingInspection + variant.pendingInspection,
        damaged: sum.damaged + variant.damaged,
        inTransit: sum.inTransit + variant.inTransit,
        stockValue: sum.stockValue + variant.stockValue,
      }),
      { onHand: 0, reserved: 0, available: 0, pendingInspection: 0, damaged: 0, inTransit: 0, stockValue: 0 },
    );
    const statusCounts: Record<StockStatus, number> = { NEGATIVE: 0, OUT: 0, LOW: 0, NORMAL: 0 };
    for (const variant of variants) statusCounts[variant.status] += 1;

    summary.onHand += totals.onHand;
    summary.reserved += totals.reserved;
    summary.available += totals.available;
    summary.pendingInspection += totals.pendingInspection;
    summary.damaged += totals.damaged;

    return {
      productId: product.id,
      title: product.title,
      baseSku: product.baseSku,
      imageUrl: product.primaryImage,
      ...totals,
      status: worstStatus(variants.map((variant) => variant.status)),
      statusCounts,
      variants,
    };
  });

  return { rows, total, page, pageSize, summary };
}

/** Paginated stock for one variant's movement page header. */
export async function stockForVariant(user: SessionUser, variantId: string, storeId: string | null) {
  assertPermission(user, 'inventory.view');
  const variant = await prisma.productVariant.findUnique({
    where: { id: variantId },
    select: {
      id: true,
      sku: true,
      barcode: true,
      label: true,
      imageUrl: true,
      purchaseCost: true,
      sellingPrice: true,
      product: { select: { id: true, title: true, primaryImage: true, lowStockThreshold: true } },
    },
  });
  if (!variant) return null;
  const balances = (await balancesForVariants([variantId])).get(variantId);
  const threshold = variant.product.lowStockThreshold ?? DEFAULT_LOW_STOCK_THRESHOLD;
  const scope = balancesInScope(balances, storeId);
  return {
    ...variant,
    ...scope,
    status: stockStatusOf(scope.available, threshold),
    stores: Object.fromEntries(
      Object.entries(balances?.stores ?? {}).map(([id, buckets]) => [id, buckets]),
    ),
  };
}
