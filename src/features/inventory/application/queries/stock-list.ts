import 'server-only';

import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { dec } from '@/lib/money';
import { PRODUCT_ATTRIBUTE_IMAGE_SELECT, attributeImageMap, resolveStockItemImage } from '@/features/catalogue/shared';
import { effectiveLowStockThreshold } from '@/features/catalogue/domain/stock-policy';

/**
 * Inventory list read model (policy §5.1, §15).
 *
 * Stock items are the root of this read model rather than balance rows: a new
 * product has a SKU before it has any balance rows, and still needs to appear as
 * zero stock. Balances are read per bucket; the main columns follow the selected
 * store. Null has no balance; every counted bucket, including In air / Lost in
 * air, belongs to its own store and is shown in that store's breakdown.
 *
 * The list is paginated server-side. Balances for the whole catalogue are read in
 * a single query and grouped in memory, because a shoes-and-bags catalogue is
 * small enough that this beats N+1 per-product queries — but the page window is
 * still applied in SQL so a large catalogue never streams fully.
 */
export type StockStatus = 'NEGATIVE' | 'OUT' | 'LOW' | 'NORMAL';

export type StoreStock = {
  storeId: string;
  storeName: string;
  onHand: number;
  booked: number;
  available: number;
  damaged: number;
  incomingTransit: number;
  outgoingTransit: number;
  complete: number;
  lost: number;
  /** In-air and lost-in-air balances belong to the store that ordered the stock. */
  inAir: number;
  lostInAir: number;
};

export type VariantStock = {
  stockItemId: string;
  sku: string;
  variantLabel: string | null;
  attributes: string[];
  onHand: number;
  booked: number;
  available: number;
  damaged: number;
  incomingTransit: number;
  outgoingTransit: number;
  complete: number;
  lost: number;
  /** Business-wide balancing buckets for this variant. */
  inAir: number;
  lostInAir: number;
  threshold: number | null;
  status: StockStatus;
  /** Variant -> attribute value -> product image. */
  imageUrl: string | null;
  /** Cost value of On-hand units (and, at cost visibility, damaged/in-transit too). */
  stockValue: number;
  /** Current variant cost (null when not set). */
  unitCost: number | null;
  /** Every visible store, including stores with no balance row. */
  byStore: StoreStock[];
  byStoreTotalLabel: string;
  productId: string;
};

export type ProductStockRow = {
  productId: string;
  title: string;
  baseSku: string;
  imageUrl: string | null;
  onHand: number;
  booked: number;
  available: number;
  damaged: number;
  inTransit: number;
  status: StockStatus;
  statusCounts: Record<StockStatus, number>;
  stockValue: number;
  variants: VariantStock[];
};

export type InventorySummary = {
  onHand: number;
  booked: number;
  available: number;
  lowStockVariants: number;
  outOfStockVariants: number;
  damaged: number;
  inTransit: number;
  inAir: number;
  lostInAir: number;
  /** Cost of sellable units at the current variant cost. */
  inventoryValue: number;
};

/** No threshold configured anywhere: treat "low" as at or below this. */
const FALLBACK_LOW_THRESHOLD = 5;

function statusOf(available: number, threshold: number | null): StockStatus {
  if (available < 0) return 'NEGATIVE';
  if (available === 0) return 'OUT';
  const limit = threshold ?? FALLBACK_LOW_THRESHOLD;
  return available <= limit ? 'LOW' : 'NORMAL';
}

const STATUS_RANK: Record<StockStatus, number> = { NEGATIVE: 0, OUT: 1, LOW: 2, NORMAL: 3 };

function worstStatus(statuses: StockStatus[]): StockStatus {
  return statuses.reduce<StockStatus>((worst, current) => (STATUS_RANK[current] < STATUS_RANK[worst] ? current : worst), 'NORMAL');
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
  /** Whether unit costs may be shown at all (inventory.cost.view). */
  includeValue: boolean;
  /** Restrict to specific products (used by exact-match global search). */
  productIds?: string[];
}): Promise<{ rows: ProductStockRow[]; total: number; summary: InventorySummary }> {
  const itemFilters: Prisma.StockItemWhereInput[] = [];
  if (params.productIds?.length) itemFilters.push({ productId: { in: params.productIds } });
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

  const stores = params.stores;
  const storeIds = stores.map((store) => store.id);

  // Product rows are paginated in SQL; variants and balances load for that page only.
  const productWhere: Prisma.ProductWhereInput = {
    archivedAt: null,
    stockItems: { some: itemFilters.length ? { AND: itemFilters } : {} },
  };
  const [products, total] = await Promise.all([
    prisma.product.findMany({
      where: productWhere,
      orderBy: { title: 'asc' },
      skip: (params.page - 1) * params.pageSize,
      take: params.pageSize,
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
        stockItems: {
          where: { isActive: true, ...(itemFilters.length ? { AND: itemFilters } : {}) },
          orderBy: { sku: 'asc' },
          select: {
            id: true,
            sku: true,
            title: true,
            variantLabel: true,
            imageUrl: true,
            lowStockThreshold: true,
            currentCost: true,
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
          },
        },
      },
    }),
    prisma.product.count({ where: productWhere }),
  ]);

  const stockItemIds = products.flatMap((product) => product.stockItems.map((item) => item.id));
  const balances = stockItemIds.length
    ? await prisma.inventoryBalance.findMany({
        where: { stockItemId: { in: stockItemIds }, storeId: { in: storeIds } },
        select: { stockItemId: true, storeId: true, bucket: true, quantity: true },
      })
    : [];
  const balancesByItem = new Map<string, typeof balances>();
  for (const balance of balances) {
    const list = balancesByItem.get(balance.stockItemId) ?? [];
    list.push(balance);
    balancesByItem.set(balance.stockItemId, list);
  }

  const attributeImagesByProduct = new Map<string, Map<string, string | null>>();
  const rows: ProductStockRow[] = [];
  const summary: InventorySummary = {
    onHand: 0,
    booked: 0,
    available: 0,
    lowStockVariants: 0,
    outOfStockVariants: 0,
    damaged: 0,
    inTransit: 0,
    inAir: 0,
    lostInAir: 0,
    inventoryValue: 0,
  };

  for (const product of products) {
    let attributeImages = attributeImagesByProduct.get(product.id);
    if (!attributeImages) {
      attributeImages = attributeImageMap(product.attributes);
      attributeImagesByProduct.set(product.id, attributeImages);
    }
    const row: ProductStockRow = {
      productId: product.id,
      title: product.title,
      baseSku: product.baseSku,
      imageUrl: product.primaryImage,
      onHand: 0,
      booked: 0,
      available: 0,
      damaged: 0,
      inTransit: 0,
      status: 'NORMAL',
      statusCounts: { NEGATIVE: 0, OUT: 0, LOW: 0, NORMAL: 0 },
      stockValue: 0,
      variants: [],
    };

    for (const item of product.stockItems) {
      const itemBalances = balancesByItem.get(item.id) ?? [];
      const bucketAt = (storeId: string | null, bucket: string) =>
        itemBalances.find((balance) => (balance.storeId ?? null) === storeId && balance.bucket === bucket)?.quantity ?? 0;

      const byStore: StoreStock[] = stores.map((store) => {
        const available = bucketAt(store.id, 'AVAILABLE');
        const booked = bucketAt(store.id, 'BOOKED');
        return {
          storeId: store.id,
          storeName: store.name,
          onHand: available + booked,
          booked,
          available,
          damaged: bucketAt(store.id, 'DAMAGED'),
          incomingTransit: bucketAt(store.id, 'INCOMING_TRANSIT'),
          outgoingTransit: bucketAt(store.id, 'OUTGOING_TRANSIT'),
          complete: bucketAt(store.id, 'COMPLETE'),
          lost: bucketAt(store.id, 'LOST'),
          inAir: bucketAt(store.id, 'IN_AIR'),
          lostInAir: bucketAt(store.id, 'LOST_IN_AIR'),
        };
      });

      const scoped = params.storeId ? byStore.filter((store) => store.storeId === params.storeId) : byStore;
      const sum = (key: keyof Omit<StoreStock, 'storeId' | 'storeName'>) => scoped.reduce((total, store) => total + store[key], 0);
      const onHand = sum('onHand');
      const booked = sum('booked');
      const available = sum('available');
      const damaged = sum('damaged');
      const incomingTransit = sum('incomingTransit');
      const outgoingTransit = sum('outgoingTransit');
      const complete = sum('complete');
      const lost = sum('lost');
      // In air / Lost in air are per store; this summary adds up the stores in
      // scope just like the other headline buckets. Null has no balance at all
      // (policy §1).
      const inAir = sum('inAir');
      const lostInAir = sum('lostInAir');
      const threshold = effectiveLowStockThreshold(product.lowStockThreshold, item.lowStockThreshold);
      const status = statusOf(available, threshold);
      const unitCost = item.currentCost ?? null;
      const stockValue = params.includeValue && unitCost !== null
        ? dec(unitCost).times(onHand + damaged + incomingTransit + outgoingTransit).toNumber()
        : 0;

      const imageUrl = resolveStockItemImage({
        stockItemImage: item.imageUrl,
        variant: item.variant
          ? {
              imageUrl: item.variant.imageUrl,
              attributeValueIds: item.variant.attributes.map((attribute) => attribute.attributeValueId),
            }
          : null,
        attributeImages,
        productImage: product.primaryImage,
      });

      row.variants.push({
        stockItemId: item.id,
        sku: item.sku,
        variantLabel: item.variant?.label ?? item.variantLabel,
        attributes: item.variant?.attributes.map((attribute) => attribute.attributeValue.value) ?? [],
        onHand,
        booked,
        available,
        damaged,
        incomingTransit,
        outgoingTransit,
        complete,
        lost,
        inAir,
        lostInAir,
        threshold,
        status,
        imageUrl,
        stockValue,
        unitCost: params.includeValue && unitCost !== null ? dec(unitCost).toNumber() : null,
        byStore,
        byStoreTotalLabel: params.storeTotalLabel ?? 'Visible-store total',
        productId: product.id,
      });

      row.onHand += onHand;
      row.booked += booked;
      row.available += available;
      row.damaged += damaged;
      row.inTransit += incomingTransit + outgoingTransit;
      row.stockValue += stockValue;
      row.statusCounts[status] += 1;
      summary.onHand += onHand;
      summary.booked += booked;
      summary.available += available;
      summary.damaged += damaged;
      summary.inTransit += incomingTransit + outgoingTransit;
      summary.inAir += inAir;
      summary.lostInAir += lostInAir;
      summary.inventoryValue += stockValue;
      if (status === 'LOW') summary.lowStockVariants += 1;
      if (status === 'OUT' || status === 'NEGATIVE') summary.outOfStockVariants += 1;
    }

    row.status = worstStatus(row.variants.map((variant) => variant.status));
    if (!row.imageUrl && row.variants[0]?.imageUrl) row.imageUrl = row.variants[0].imageUrl;
    rows.push(row);
  }

  const filtered = params.stockStatus && params.stockStatus !== 'ALL'
    ? rows.filter((product) => product.status === params.stockStatus)
    : rows;
  return { rows: filtered, total, summary };
}
