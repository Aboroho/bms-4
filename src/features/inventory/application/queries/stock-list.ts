import 'server-only';

import type { Prisma } from '@prisma/client';
import { Prisma as PrismaNs } from '@prisma/client';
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
 * The list is paginated server-side. Balances for the page's items are grouped
 * in memory from one query, because a shoes-and-bags catalogue is small enough
 * that this beats N+1 per-product queries — the page window is still applied in
 * SQL so a large catalogue never streams fully. The summary is a separate,
 * full-scope aggregate: it never depends on the page window or the product
 * filters.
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
  /** Attribute value ids in the product's attribute order; empty for regular items. */
  attributeValueIds: string[];
  onHand: number;
  booked: number;
  available: number;
  damaged: number;
  incomingTransit: number;
  outgoingTransit: number;
  complete: number;
  lost: number;
  /** Store-scoped balancing buckets for this variant. */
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

export type InventoryAxisValue = { id: string; value: string };
export type InventoryAxis = { attributeId: string; name: string; values: InventoryAxisValue[] };

export type ProductStockRow = {
  productId: string;
  title: string;
  baseSku: string;
  imageUrl: string | null;
  onHand: number;
  booked: number;
  available: number;
  damaged: number;
  /** Kept for older surfaces: incoming + outgoing transit. */
  inTransit: number;
  incomingTransit: number;
  outgoingTransit: number;
  complete: number;
  lost: number;
  inAir: number;
  lostInAir: number;
  status: StockStatus;
  statusCounts: Record<StockStatus, number>;
  stockValue: number;
  /** Attribute dimensions configured for this product, in catalogue order. */
  axes: InventoryAxis[];
  variants: VariantStock[];
};

export type InventorySummary = {
  onHand: number;
  booked: number;
  available: number;
  incomingTransit: number;
  outgoingTransit: number;
  /** Kept for older surfaces: incoming + outgoing transit. */
  inTransit: number;
  damaged: number;
  complete: number;
  lost: number;
  inAir: number;
  lostInAir: number;
  lowStockVariants: number;
  outOfStockVariants: number;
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

const EMPTY_SUMMARY: InventorySummary = {
  onHand: 0,
  booked: 0,
  available: 0,
  incomingTransit: 0,
  outgoingTransit: 0,
  inTransit: 0,
  damaged: 0,
  complete: 0,
  lost: 0,
  inAir: 0,
  lostInAir: 0,
  lowStockVariants: 0,
  outOfStockVariants: 0,
  inventoryValue: 0,
};

/**
 * Full-scope inventory summary: the nine real bucket totals, On hand as
 * Available + Booked, the low/out-of-stock variant counts and (behind the cost
 * permission) the inventory value.
 *
 * Computed with database aggregation over the WHOLE selected store scope —
 * never the current page window and never the product filters. Null is a black
 * hole and has no balance row, so it contributes nothing. Every bucket,
 * including In air / Lost in air, is summed only for stores in scope.
 */
export async function getInventorySummary(
  stores: Array<{ id: string; name: string }>,
  includeValue: boolean,
): Promise<InventorySummary> {
  const storeIds = stores.map((store) => store.id);
  if (storeIds.length === 0) return { ...EMPTY_SUMMARY };

  // One grouped query for the bucket totals of every active sellable item.
  const bucketRows = await prisma.inventoryBalance.groupBy({
    by: ['bucket'],
    where: {
      storeId: { in: storeIds },
      stockItem: { isActive: true, product: { archivedAt: null, status: 'ACTIVE' } },
    },
    _sum: { quantity: true },
  });
  const quantityOf = (bucket: string) => bucketRows.find((row) => row.bucket === bucket)?._sum.quantity ?? 0;

  // One aggregate query for the status counts and the (permission-gated)
  // valuation. Thresholds live on the item (override) or its product
  // (inherited); with neither configured, the list's fallback of 5 applies.
  //
  // The valuation SUM is only emitted when the caller is actually permitted to
  // see costs. It used to be computed on every call and then zeroed in
  // JavaScript, which made every inventory page — and every exact-SKU global
  // search, which passes includeValue: false — pay for a money calculation it
  // was never allowed to display. The expression is constant and contains no
  // user input, so choosing between the two statements is not an injection
  // surface.
  const valueExpression = includeValue
    ? PrismaNs.sql`COALESCE(SUM(si."currentCost" * (a.available + a.booked + a.damaged + a.incoming + a.outgoing)) FILTER (WHERE si."currentCost" IS NOT NULL), 0)::float`
    : PrismaNs.sql`0::float`;
  const [counts] = await prisma.$queryRaw<
    Array<{ total: number; negative: number; outCount: number; lowCount: number; inventoryValue: number }>
  >`
    SELECT
      COUNT(*)::int AS total,
      COUNT(*) FILTER (WHERE a.available < 0)::int AS negative,
      COUNT(*) FILTER (WHERE a.available = 0)::int AS "outCount",
      COUNT(*) FILTER (WHERE a.available > 0 AND a.available <= COALESCE(si."lowStockThreshold", p."lowStockThreshold", 5))::int AS "lowCount",
      ${valueExpression} AS "inventoryValue"
    FROM "StockItem" si
    JOIN "Product" p ON p.id = si."productId"
    LEFT JOIN (
      SELECT
        "stockItemId",
        COALESCE(SUM(quantity) FILTER (WHERE bucket = 'AVAILABLE'), 0)::int AS available,
        COALESCE(SUM(quantity) FILTER (WHERE bucket = 'BOOKED'), 0)::int AS booked,
        COALESCE(SUM(quantity) FILTER (WHERE bucket = 'DAMAGED'), 0)::int AS damaged,
        COALESCE(SUM(quantity) FILTER (WHERE bucket = 'INCOMING_TRANSIT'), 0)::int AS incoming,
        COALESCE(SUM(quantity) FILTER (WHERE bucket = 'OUTGOING_TRANSIT'), 0)::int AS outgoing
      FROM "InventoryBalance"
      WHERE "storeId" IN (${PrismaNs.join(storeIds)})
      GROUP BY "stockItemId"
    ) a ON a."stockItemId" = si.id
    WHERE si."isActive" = TRUE AND p."archivedAt" IS NULL AND p."status" = 'ACTIVE'
  `;

  const available = quantityOf('AVAILABLE');
  const booked = quantityOf('BOOKED');
  const incomingTransit = quantityOf('INCOMING_TRANSIT');
  const outgoingTransit = quantityOf('OUTGOING_TRANSIT');
  return {
    onHand: available + booked,
    booked,
    available,
    incomingTransit,
    outgoingTransit,
    inTransit: incomingTransit + outgoingTransit,
    damaged: quantityOf('DAMAGED'),
    complete: quantityOf('COMPLETE'),
    lost: quantityOf('LOST'),
    inAir: quantityOf('IN_AIR'),
    lostInAir: quantityOf('LOST_IN_AIR'),
    lowStockVariants: counts?.lowCount ?? 0,
    outOfStockVariants: (counts?.outCount ?? 0) + (counts?.negative ?? 0),
    inventoryValue: includeValue ? Number(counts?.inventoryValue ?? 0) : 0,
  };
}

/**
 * Products whose worst visible-variant status equals `status`, given the item
 * candidates that already passed the text/category/brand/attribute filters.
 *
 * Status is derived from the Available balance summed over `storeIds` (the
 * selected store scope) compared with the effective low-stock threshold, so
 * the answer agrees with the row figures. The fold happens in SQL: the caller
 * passes only item ids and no catalogue rows are held in memory. Shared with
 * the Stock-page read model so both surfaces filter status identically.
 */
export async function productIdsMatchingStatus(
  itemIds: string[],
  storeIds: string[],
  status: StockStatus,
): Promise<string[]> {
  if (itemIds.length === 0) return [];
  const rank = STATUS_RANK[status];
  if (storeIds.length === 0) {
    // No store in scope reads as zero Available everywhere: every candidate is
    // OUT unless legacy negative data exists, which a scope-free read cannot see.
    return status === 'OUT' ? distinctProductIdsForItems(itemIds) : [];
  }
  const rows = await prisma.$queryRaw<Array<{ productId: string }>>`
    WITH avail AS (
      SELECT "stockItemId", COALESCE(SUM(quantity), 0)::int AS available
      FROM "InventoryBalance"
      WHERE bucket = 'AVAILABLE'
        AND "storeId" IN (${PrismaNs.join(storeIds)})
        AND "stockItemId" IN (${PrismaNs.join(itemIds)})
      GROUP BY "stockItemId"
    )
    SELECT si."productId"
    FROM "StockItem" si
    JOIN "Product" p ON p.id = si."productId"
    LEFT JOIN avail a ON a."stockItemId" = si.id
    WHERE si.id IN (${PrismaNs.join(itemIds)})
    GROUP BY si."productId"
    HAVING MIN(
      CASE
        WHEN COALESCE(a.available, 0) < 0 THEN 0
        WHEN COALESCE(a.available, 0) = 0 THEN 1
        WHEN COALESCE(a.available, 0) <= COALESCE(si."lowStockThreshold", p."lowStockThreshold", 5) THEN 2
        ELSE 3
      END
    ) = ${rank}
  `;
  return rows.map((row) => row.productId);
}

/**
 * The filter dimensions that select candidate stock items, in the plain shape
 * both the Inventory and Stock read models build from their request params.
 * This is exactly the item-filter set the old candidate read applied with
 * Prisma (`isActive` plus these), expressed once so the selection can happen
 * inside SQL.
 */
export type StockItemFilterSpec = {
  q?: string;
  categoryId?: string;
  brandId?: string;
  /** One value-id list per attribute group; a candidate must match every group. */
  attributeValueGroups?: string[][];
  productIds?: string[];
};

/**
 * Wrap a search term in `%…%` for ILIKE, mirroring Prisma's case-insensitive
 * `contains` VERBATIM — including its treatment of `%` and `_` in the term.
 * That consistency matters more than the wildcard surprise: the product page
 * these candidates feed selects products with the very same Prisma `contains`
 * predicate, so escaping here would make the status filter disagree with the
 * page's own search (a product the search matched could be folded out of its
 * status bucket). Mirroring the predicate keeps the two in lockstep.
 */
function likePattern(term: string): string {
  return `%${term}%`;
}

/**
 * Products whose worst candidate-variant status equals `status`, with the
 * candidate selection folded into the same statement.
 *
 * This replaces the previous two-step shape — `findMany` every candidate item
 * id into Node.js, then submit them back as a potentially huge `IN` list for
 * the status fold — which transferred the whole candidate set twice and put
 * an unbounded id list on the wire. The candidate predicate below mirrors,
 * condition for condition, the Prisma item filters both callers build (active
 * items, optional product restriction, the four-way text search, category/
 * brand on the product, and one EXISTS per attribute group against the
 * variant's attribute links), and the fold is the same MIN(CASE …) ranking
 * `productIdsMatchingStatus` applies over explicit ids. The empty-scope rule
 * is the same too: no store in scope reads as zero Available everywhere, so
 * only OUT matches.
 */
export async function productIdsMatchingItemFilters(
  spec: StockItemFilterSpec,
  storeIds: string[],
  status: StockStatus,
): Promise<string[]> {
  const rank = STATUS_RANK[status];
  const conditions: PrismaNs.Sql[] = [PrismaNs.sql`si."isActive" = true`];
  if (spec.productIds && spec.productIds.length > 0) {
    conditions.push(PrismaNs.sql`si."productId" IN (${PrismaNs.join(spec.productIds)})`);
  }
  if (spec.q) {
    const pattern = likePattern(spec.q);
    conditions.push(PrismaNs.sql`(
      si.sku ILIKE ${pattern}
      OR si.title ILIKE ${pattern}
      OR p.title ILIKE ${pattern}
      OR p."baseSku" ILIKE ${pattern}
    )`);
  }
  if (spec.categoryId) conditions.push(PrismaNs.sql`p."categoryId" = ${spec.categoryId}`);
  if (spec.brandId) conditions.push(PrismaNs.sql`p."brandId" = ${spec.brandId}`);
  for (const group of spec.attributeValueGroups ?? []) {
    if (group.length === 0) continue;
    conditions.push(PrismaNs.sql`EXISTS (
      SELECT 1 FROM "ProductVariantAttribute" pva
      WHERE pva."variantId" = si."variantId"
        AND pva."attributeValueId" IN (${PrismaNs.join(group)})
    )`);
  }
  const candidates = PrismaNs.sql`candidates AS (
    SELECT si.id AS "stockItemId", si."productId" AS "productId"
    FROM "StockItem" si
    JOIN "Product" p ON p.id = si."productId"
    WHERE ${PrismaNs.join(conditions, ' AND ')}
  )`;

  if (storeIds.length === 0) {
    if (status !== 'OUT') return [];
    const rows = await prisma.$queryRaw<Array<{ productId: string }>>`
      WITH ${candidates}
      SELECT DISTINCT "productId" FROM candidates
    `;
    return rows.map((row) => row.productId);
  }

  const rows = await prisma.$queryRaw<Array<{ productId: string }>>`
    WITH ${candidates},
    avail AS (
      SELECT "stockItemId", COALESCE(SUM(quantity), 0)::int AS available
      FROM "InventoryBalance"
      WHERE bucket = 'AVAILABLE'
        AND "storeId" IN (${PrismaNs.join(storeIds)})
        AND "stockItemId" IN (SELECT "stockItemId" FROM candidates)
      GROUP BY "stockItemId"
    )
    SELECT c."productId" AS "productId"
    FROM candidates c
    JOIN "StockItem" si ON si.id = c."stockItemId"
    JOIN "Product" p ON p.id = si."productId"
    LEFT JOIN avail a ON a."stockItemId" = si.id
    GROUP BY c."productId"
    HAVING MIN(
      CASE
        WHEN COALESCE(a.available, 0) < 0 THEN 0
        WHEN COALESCE(a.available, 0) = 0 THEN 1
        WHEN COALESCE(a.available, 0) <= COALESCE(si."lowStockThreshold", p."lowStockThreshold", 5) THEN 2
        ELSE 3
      END
    ) = ${rank}
  `;
  return rows.map((row) => row.productId);
}

async function distinctProductIdsForItems(itemIds: string[]): Promise<string[]> {
  const rows = await prisma.stockItem.findMany({
    where: { id: { in: itemIds } },
    select: { productId: true },
    distinct: ['productId'],
  });
  return rows.map((row) => row.productId);
}

/** OR within one attribute, AND across attributes — the stock-page filter rules. */
export type VariantAttributeFilter = { attributeId: string; valueIds: string[] };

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
  /** OR within one attribute, AND across attributes. Applies to variants. */
  variantAttributeFilters?: VariantAttributeFilter[];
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

  const stores = params.stores;
  const storeIds = stores.map((store) => store.id);
  const scopedStoreIds = params.storeId ? storeIds.filter((id) => id === params.storeId) : storeIds;
  const scopedStores = params.storeId ? stores.filter((store) => store.id === params.storeId) : stores;

  const productWhere: Prisma.ProductWhereInput = {
    archivedAt: null,
    // Inactive products appear ONLY on the Product List — never in inventory views.
    status: 'ACTIVE',
    stockItems: { some: itemFilters.length ? { AND: itemFilters } : {} },
  };

  // The stock-status filter is applied BEFORE pagination: the matching product
  // set is computed from the candidates' item ids (SQL folds each product's
  // worst variant status), so `total` always equals the filtered set.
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
        productIds: params.productIds && params.productIds.length ? params.productIds : undefined,
      },
      scopedStoreIds,
      statusFilter,
    );
    if (matchingIds.length === 0) {
      return { rows: [], total: 0, summary: await getInventorySummary(scopedStores, params.includeValue) };
    }
    productWhere.id = { in: matchingIds };
  }

  // Product rows are paginated in SQL; variants and balances load for that page only.
  const [products, total, summary] = await Promise.all([
    prisma.product.findMany({
      where: productWhere,
      orderBy: { title: 'asc' },
      skip: (params.page - 1) * params.pageSize,
      take: params.pageSize,
      select: {
        ...STOCK_PRODUCT_SELECT,
        stockItems: {
          ...STOCK_PRODUCT_SELECT.stockItems,
          where: { isActive: true, ...(itemFilters.length ? { AND: itemFilters } : {}) },
        },
      },
    }),
    prisma.product.count({ where: productWhere }),
    getInventorySummary(scopedStores, params.includeValue),
  ]);

  const stockItemIds = products.flatMap((product) => product.stockItems.map((item) => item.id));
  const balances = stockItemIds.length
    ? await prisma.inventoryBalance.findMany({
        where: { stockItemId: { in: stockItemIds }, storeId: { in: storeIds } },
        select: { stockItemId: true, storeId: true, bucket: true, quantity: true },
      })
    : [];

  const rows = buildProductStockRows(products, balances, {
    stores,
    storeId: params.storeId,
    storeTotalLabel: params.storeTotalLabel,
    includeValue: params.includeValue,
  });

  return { rows, total, summary };
}

/** The product projection every stock read model needs, in one place. */
const STOCK_PRODUCT_SELECT = {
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
} satisfies Prisma.ProductSelect;

type StockProductRecord = Prisma.ProductGetPayload<{ select: typeof STOCK_PRODUCT_SELECT }>;
type StockBalanceRecord = { stockItemId: string; storeId: string | null; bucket: string; quantity: number };

/**
 * Turns loaded products plus their balances into the `ProductStockRow` read
 * model. Pure: no database access, so every stock surface folds its figures
 * through exactly this code and they can never disagree.
 */
function buildProductStockRows(
  products: StockProductRecord[],
  balances: StockBalanceRecord[],
  options: {
    stores: Array<{ id: string; name: string }>;
    storeId: string | null;
    storeTotalLabel?: string;
    includeValue: boolean;
  },
): ProductStockRow[] {
  const { stores } = options;
  const balancesByItem = new Map<string, StockBalanceRecord[]>();
  for (const balance of balances) {
    const list = balancesByItem.get(balance.stockItemId) ?? [];
    list.push(balance);
    balancesByItem.set(balance.stockItemId, list);
  }

  const attributeImagesByProduct = new Map<string, Map<string, string | null>>();
  const rows: ProductStockRow[] = [];

  for (const product of products) {
    let attributeImages = attributeImagesByProduct.get(product.id);
    if (!attributeImages) {
      attributeImages = attributeImageMap(product.attributes);
      attributeImagesByProduct.set(product.id, attributeImages);
    }
    const axes: InventoryAxis[] = product.attributes
      .map((attribute) => ({
        attributeId: attribute.attributeId,
        name: attribute.attribute.name,
        values: attribute.values.map((value) => ({ id: value.attributeValueId, value: value.attributeValue.value })),
      }))
      .filter((axis) => axis.values.length > 0);
    const configuredValueIds = new Set(axes.flatMap((axis) => axis.values.map((value) => value.id)));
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
      incomingTransit: 0,
      outgoingTransit: 0,
      complete: 0,
      lost: 0,
      inAir: 0,
      lostInAir: 0,
      status: 'NORMAL',
      statusCounts: { NEGATIVE: 0, OUT: 0, LOW: 0, NORMAL: 0 },
      stockValue: 0,
      axes,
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

      const scoped = options.storeId ? byStore.filter((store) => store.storeId === options.storeId) : byStore;
      const sum = (key: keyof Omit<StoreStock, 'storeId' | 'storeName'>) => scoped.reduce((total, store) => total + store[key], 0);
      const onHand = sum('onHand');
      const booked = sum('booked');
      const available = sum('available');
      const damaged = sum('damaged');
      const incomingTransit = sum('incomingTransit');
      const outgoingTransit = sum('outgoingTransit');
      const complete = sum('complete');
      const lost = sum('lost');
      // In air / Lost in air are per store; the totals add up the stores in
      // scope just like the other headline buckets. Null has no balance at all
      // (policy §1).
      const inAir = sum('inAir');
      const lostInAir = sum('lostInAir');
      const threshold = effectiveLowStockThreshold(product.lowStockThreshold, item.lowStockThreshold);
      const status = statusOf(available, threshold);
      const unitCost = item.currentCost ?? null;
      const stockValue = options.includeValue && unitCost !== null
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
        attributeValueIds: item.variant
          ? item.variant.attributes.map((attribute) => attribute.attributeValueId).filter((id) => configuredValueIds.has(id))
          : [],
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
        unitCost: options.includeValue && unitCost !== null ? dec(unitCost).toNumber() : null,
        byStore,
        byStoreTotalLabel: options.storeTotalLabel ?? 'Visible-store total',
        productId: product.id,
      });

      row.onHand += onHand;
      row.booked += booked;
      row.available += available;
      row.damaged += damaged;
      row.inTransit += incomingTransit + outgoingTransit;
      row.incomingTransit += incomingTransit;
      row.outgoingTransit += outgoingTransit;
      row.complete += complete;
      row.lost += lost;
      row.inAir += inAir;
      row.lostInAir += lostInAir;
      row.stockValue += stockValue;
      row.statusCounts[status] += 1;
    }

    row.status = worstStatus(row.variants.map((variant) => variant.status));
    if (!row.imageUrl && row.variants[0]?.imageUrl) row.imageUrl = row.variants[0].imageUrl;
    rows.push(row);
  }

  return rows;
}

/**
 * Stock rows for a small, known set of products — the exact-SKU search read.
 *
 * Global search used to call `getInventoryOverview({ productIds: [id] })` to
 * find the single product owning a SKU. That pulled in the whole inventory
 * page machinery and, worse, computed the INVENTORY-WIDE summary: bucket
 * totals, low/out-of-stock variant counts and a valuation summed across every
 * active stock item in every visible store. Search then destructured `rows`
 * and threw that summary away, along with a `count()` it also never used.
 *
 * This reads only what an exact SKU result actually displays:
 *
 *   • the matching product, with its attributes for image inheritance;
 *   • its active stock items and variants;
 *   • balances restricted to the authorized store scope, for the per-store
 *     breakdown and the selected-store figures;
 *   • images and attribute labels used by the result card.
 *
 * Deliberately NOT done here: no inventory-wide counts, no valuation, no
 * catalogue pagination count, no stock-status filtering, no product filters.
 * The rows produced are byte-for-byte the same `ProductStockRow` read model
 * the inventory list produces, because both are folded by the same
 * `buildProductStockRows()` — so the search card renders identically.
 *
 * The caller has already established that the user may see this product
 * (`products.view`/inventory scope) and supplies only stores the user is
 * authorized for; balances for any other store are never read.
 */
export async function getProductStockForExactSku(params: {
  productIds: string[];
  /** null = consolidated across the stores supplied below. */
  storeId: string | null;
  /** Stores the signed-in user is authorized to see. */
  stores: Array<{ id: string; name: string }>;
  storeTotalLabel?: string;
  /** Whether unit costs may be shown at all (inventory.cost.view). */
  includeValue: boolean;
}): Promise<ProductStockRow[]> {
  if (params.productIds.length === 0 || params.stores.length === 0) return [];

  const storeIds = params.stores.map((store) => store.id);
  const products = await prisma.product.findMany({
    where: {
      id: { in: params.productIds },
      archivedAt: null,
      // Inactive products appear ONLY on the Product List — never in inventory
      // views. Preserved from the overview read this replaces.
      status: 'ACTIVE',
    },
    orderBy: { title: 'asc' },
    select: {
      ...STOCK_PRODUCT_SELECT,
      stockItems: { ...STOCK_PRODUCT_SELECT.stockItems, where: { isActive: true } },
    },
  });
  if (products.length === 0) return [];

  /*
   * Restore the CALLER'S id order. The read itself orders by title (its own
   * deterministic default), but the search fallback hands ranked ids here —
   * an alphabetical re-ordering inside this function would silently discard
   * the relevance ranking done in the database. The exact-SKU path requests
   * a single product and is unaffected.
   */
  const requestedOrder = new Map(params.productIds.map((id, index) => [id, index]));
  products.sort((left, right) => (requestedOrder.get(left.id) ?? 0) - (requestedOrder.get(right.id) ?? 0));

  const stockItemIds = products.flatMap((product) => product.stockItems.map((item) => item.id));
  const balances = stockItemIds.length
    ? await prisma.inventoryBalance.findMany({
        where: { stockItemId: { in: stockItemIds }, storeId: { in: storeIds } },
        select: { stockItemId: true, storeId: true, bucket: true, quantity: true },
      })
    : [];

  return buildProductStockRows(products, balances, {
    stores: params.stores,
    storeId: params.storeId,
    storeTotalLabel: params.storeTotalLabel,
    includeValue: params.includeValue,
  });
}
