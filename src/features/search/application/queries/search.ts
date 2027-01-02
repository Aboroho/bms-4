import 'server-only';

import { prisma } from '@/lib/db';
import { normalizePhone, isValidPhone } from '@/lib/validation/phone';
import { ORDER_LIST_CARD_SELECT, type OrderListCardRow } from '@/features/orders/server';
import { getAvailabilityForStores } from '@/features/inventory/server';
import { getProductStockForExactSku, type ProductStockRow } from '@/features/inventory/server';
import { can } from '@/lib/auth/authorize';
import type { SessionUser, StoreContext } from '@/lib/auth/session';

export type SearchKind = 'phone' | 'order_code' | 'sku' | 'product';

export type GlobalSearchResult = {
  query: string;
  /** The lookup kind that produced the current results (first match in priority order). */
  matchedKind: SearchKind | null;
  /** Kinds attempted, in priority order, for transparency/debuggability in the UI. */
  attemptedKinds: SearchKind[];
  orders: OrderListCardRow[];
  products: ProductStockRow[];
};

function looksLikePhone(raw: string): boolean {
  // Accept country-code and local BD formats; normalizePhone handles canonicalization.
  return /^(?:\+?880|0)/.test(raw);
}

function looksLikeOrderCode(raw: string): boolean {
  return /^ord/i.test(raw);
}

function normalizeOrderCode(raw: string): string {
  // Order codes are stored as ORD-XXXXXX; normalize case for exact lookup.
  return raw.trim().toUpperCase();
}

async function enrichPreOrders(rows: Omit<OrderListCardRow, 'preOrderAvailability'>[]): Promise<OrderListCardRow[]> {
  const preOrders = rows.filter((row) => row.status === 'PRE_ORDER');
  const storeIds = [...new Set(preOrders.map((row) => row.store.id))];
  const stockIds = [...new Set(preOrders.flatMap((row) => row.lines.map((line) => line.stockItemId)))];
  const availabilityByStore = storeIds.length > 0
    ? await getAvailabilityForStores(storeIds, stockIds)
    : null;
  return rows.map((row) => {
    if (row.status !== 'PRE_ORDER') return { ...row, preOrderAvailability: null };
    /*
     * Pre-orders (and On-hold lines) hold no reservation (policy §8.1), so the
     * units they need are only covered when the store's Available quantity is
     * already enough for every live line on the order.
     */
    const covered = row.lines
      .filter((line) => line.status !== 'CANCELLED')
      .every((line) => (availabilityByStore?.get(row.store.id, line.stockItemId)?.available ?? 0) >= line.quantity);
    return { ...row, preOrderAvailability: covered ? 'AVAILABLE' : 'UNAVAILABLE' };
  });
}

async function findOrdersByExactPhone(phone: string, storeScope: { storeId: string | null; storeIds: string[] }): Promise<OrderListCardRow[]> {
  const rows = await prisma.order.findMany({
    where: {
      customerPhone: phone,
      ...(storeScope.storeId ? { storeId: storeScope.storeId } : { storeId: { in: storeScope.storeIds } }),
    },
    orderBy: { createdAt: 'desc' },
    take: 50,
    select: ORDER_LIST_CARD_SELECT,
  });
  return enrichPreOrders(rows);
}

async function findOrdersByExactCode(code: string, storeScope: { storeId: string | null; storeIds: string[] }): Promise<OrderListCardRow[]> {
  const rows = await prisma.order.findMany({
    where: {
      code,
      ...(storeScope.storeId ? { storeId: storeScope.storeId } : { storeId: { in: storeScope.storeIds } }),
    },
    orderBy: { createdAt: 'desc' },
    take: 20,
    select: ORDER_LIST_CARD_SELECT,
  });
  return enrichPreOrders(rows);
}

/**
 * The product (if any) owning an exact SKU, with the stock figures the search
 * result card displays.
 *
 * SKU can belong to a variant stock item or be a product base SKU. Both are
 * unique and indexed, so this is two point lookups — base-SKU matching is
 * preserved exactly.
 *
 * This used to call `getInventoryOverview()` for the single matched product,
 * which computed the inventory-WIDE summary — bucket totals, low/out-of-stock
 * counts and a valuation across every active stock item in every visible store —
 * plus a catalogue `count()`, all of which this function immediately discarded.
 * `getProductStockForExactSku()` reads only the matched product, its active
 * stock items and variants, and the balances of the stores this user is
 * authorized to see. No inventory-wide counts, no valuation and no unrelated
 * summary work are performed.
 *
 * The returned rows are the same `ProductStockRow` read model, folded by the
 * same code, so the result card renders exactly as before.
 */
async function findProductsByExactSku(
  sku: string,
  storeScope: { stores: Array<{ id: string; name: string }>; storeId: string | null; storeTotalLabel: string },
): Promise<ProductStockRow[]> {
  // SKU can belong to a variant stock item or be a product base SKU. Both are unique indexed.
  const [stockItem, product] = await Promise.all([
    prisma.stockItem.findUnique({ where: { sku }, select: { productId: true } }),
    prisma.product.findUnique({ where: { baseSku: sku }, select: { id: true } }),
  ]);
  const productId = stockItem?.productId ?? product?.id;
  if (!productId) return [];

  // `includeValue: false` matches the previous behaviour exactly — the search
  // page renders with `showCosts = false`, so unit costs and stock valuation
  // were never displayed here — and it also means no money calculation runs.
  return getProductStockForExactSku({
    productIds: [productId],
    storeId: storeScope.storeId,
    stores: storeScope.stores,
    storeTotalLabel: storeScope.storeTotalLabel,
    includeValue: false,
  });
}

/**
 * Ceiling on how many product ids a name/partial match may hand to the stock
 * read. Small on purpose: the search surface renders a handful of cards, and
 * the stock read is sized by the id count, not by the catalogue.
 */
const MAX_PRODUCT_NAME_RESULTS = 8;

/**
 * Escapes LIKE wildcards in user input so `%`, `_` and `\` match literally,
 * the same contract Prisma's `contains` gives the other lookups.
 */
function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (character) => `\\${character}`);
}

/**
 * Product-name/partial search — the fallback after the exact-SKU path misses.
 *
 * RANK BEFORE LIMIT: one parameterized SQL query scores every matching
 * candidate in the database — exact title (0), title prefix (1), other title
 * contains (2), base-SKU contains (3), active variant-SKU contains (4) — and
 * the LIMIT only applies AFTER the relevance ordering, so a flood of
 * alphabetically-early low-relevance matches can never push a better title
 * match out of the candidate set. No catalogue-wide read into memory: the
 * scan is filtered, scored and bounded inside PostgreSQL, and only the final
 * MAX_PRODUCT_NAME_RESULTS ids reach the stock read.
 *
 * A product matching through several fields appears once, at its highest
 * relevance: the CASE evaluates the tiers in priority order, so the best
 * tier wins for every row. Ties inside one tier break deterministically by
 * normalized (lower-cased) title and then product id. The same rules the
 * previous JavaScript ranking applied now run where the limiting happens.
 *
 * `getProductStockForExactSku` restores THIS id order after hydration — the
 * stock read's own ordering never overrides the ranking.
 */
async function findProductsByTitleOrSku(
  query: string,
  storeScope: { stores: Array<{ id: string; name: string }>; storeId: string | null; storeTotalLabel: string },
): Promise<ProductStockRow[]> {
  const trimmed = query.trim();
  if (trimmed.length < 2) return [];

  const lowerQuery = trimmed.toLowerCase();
  const containsPattern = `%${escapeLikePattern(trimmed)}%`;
  const prefixPattern = `${escapeLikePattern(trimmed)}%`;

  const ranked = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT p."id"
    FROM "Product" AS p
    WHERE p."archivedAt" IS NULL
      AND p."status" = 'ACTIVE'
      AND (
        p."title" ILIKE ${containsPattern}
        OR p."baseSku" ILIKE ${containsPattern}
        OR EXISTS (
          SELECT 1 FROM "StockItem" AS si
          WHERE si."productId" = p."id" AND si."isActive" AND si."sku" ILIKE ${containsPattern}
        )
      )
    ORDER BY
      CASE
        WHEN lower(p."title") = ${lowerQuery} THEN 0
        WHEN p."title" ILIKE ${prefixPattern} THEN 1
        WHEN p."title" ILIKE ${containsPattern} THEN 2
        WHEN p."baseSku" ILIKE ${containsPattern} THEN 3
        ELSE 4
      END ASC,
      lower(p."title") ASC,
      p."id" ASC
    LIMIT ${MAX_PRODUCT_NAME_RESULTS}
  `;
  if (ranked.length === 0) return [];
  // De-duplicated by construction (one row per product), order = relevance.
  const productIds = ranked.map((row) => row.id);

  // The authorized, store-scoped stock read — identical shape to the
  // exact-SKU result, so the result card renders identically, and the rows
  // come back in exactly this ranked order. `includeValue: false` keeps
  // money out of the search surface, as before.
  return getProductStockForExactSku({
    productIds,
    storeId: storeScope.storeId,
    stores: storeScope.stores,
    storeTotalLabel: storeScope.storeTotalLabel,
    includeValue: false,
  });
}

/**
 * Global search for orders and products.
 *
 * Priority: phone number -> order ID -> product SKU -> product name/partial.
 * Identifier prefixes determine which indexed lookup is attempted first.
 * If an earlier lookup returns no match, continue to the next applicable
 * lookup, so a phone number always gets its order lookup before anything
 * else and never swaps it for a product-name search.
 */
export async function searchGlobalExact(params: {
  query: string;
  storeScope: { storeId: string | null; storeIds: string[]; stores: Array<{ id: string; name: string }>; storeTotalLabel: string };
  canReadOrders: boolean;
  canReadProducts: boolean;
}): Promise<GlobalSearchResult> {
  const raw = params.query.trim();
  if (!raw) {
    return { query: '', matchedKind: null, attemptedKinds: [], orders: [], products: [] };
  }

  const attemptedKinds: SearchKind[] = [];
  const isPhone = looksLikePhone(raw);
  const isOrderCode = looksLikeOrderCode(raw);

  // Priority 1: phone (exact, normalized; preserves leading zeros/country code input).
  if (params.canReadOrders && isPhone) {
    attemptedKinds.push('phone');
    const normalizedPhone = normalizePhone(raw);
    if (normalizedPhone && isValidPhone(normalizedPhone)) {
      const orders = await findOrdersByExactPhone(normalizedPhone, params.storeScope);
      if (orders.length > 0) {
        return { query: raw, matchedKind: 'phone', attemptedKinds, orders, products: [] };
      }
    } else {
      // Still try the raw trimmed value as an exact stored value (defensive; no scan).
      const orders = await findOrdersByExactPhone(raw, params.storeScope);
      if (orders.length > 0) {
        return { query: raw, matchedKind: 'phone', attemptedKinds, orders, products: [] };
      }
    }
  }

  // Priority 2: order code (exact, case-normalized).
  if (params.canReadOrders && isOrderCode) {
    attemptedKinds.push('order_code');
    const code = normalizeOrderCode(raw);
    const orders = await findOrdersByExactCode(code, params.storeScope);
    if (orders.length > 0) {
      return { query: raw, matchedKind: 'order_code', attemptedKinds, orders, products: [] };
    }
  }

  // Priority 3: product SKU (exact, any characters; unique indexes on stock_items.sku and products.baseSku).
  // This is the fast point-lookup path and stays first among product lookups.
  if (params.canReadProducts) {
    attemptedKinds.push('sku');
    const products = await findProductsByExactSku(raw, params.storeScope);
    if (products.length > 0) {
      return { query: raw, matchedKind: 'sku', attemptedKinds, orders: [], products };
    }
  }

  /*
   * Priority 4: product name / partial title / partial SKU.
   *
   * Reached only when every exact lookup above missed. A phone-shaped query
   * deliberately STOPS here: the caller asked for an order by number, the
   * order lookup already ran first, and letting the digits loose on product
   * titles would turn a mistyped phone number into a pile of irrelevant
   * products instead of the "no order found" answer it is. Every other
   * query falls through to the bounded name search.
   */
  if (params.canReadProducts && !isPhone && raw.trim().length >= 2) {
    attemptedKinds.push('product');
    const products = await findProductsByTitleOrSku(raw, params.storeScope);
    if (products.length > 0) {
      return { query: raw, matchedKind: 'product', attemptedKinds, orders: [], products };
    }
  }

  // No match. The attemptedKinds list above records exactly what was tried.
  return { query: raw, matchedKind: null, attemptedKinds, orders: [], products: [] };
}

/** Permission/store-scope flags every search surface needs to render results. */
export type GlobalSearchAccess = {
  canReadOrders: boolean;
  canReadProducts: boolean;
  canViewProducts: boolean;
  canAdjust: boolean;
  canTransfer: boolean;
  canViewMovements: boolean;
  showInTransit: boolean;
};

export type GlobalSearchForUserResult =
  | { kind: 'forbidden' }
  | { kind: 'ok'; access: GlobalSearchAccess; result: GlobalSearchResult };

/**
 * Runs the global exact search for an authenticated user within their store
 * context. This is the single derivation shared by every surface (the
 * /search page and the topbar search dialog): permission flags and store
 * scope resolve identically everywhere, so no surface can widen or narrow
 * what a given user may see. Matching semantics are exactly
 * `searchGlobalExact`'s; this function only adds identity-derived scoping.
 */
export async function searchForUser(params: {
  user: SessionUser;
  context: StoreContext;
  query: string;
}): Promise<GlobalSearchForUserResult> {
  const { user, context } = params;
  const storeId = context.isAllStores ? null : context.activeStoreId || null;
  const access: GlobalSearchAccess = {
    canReadOrders: user.isSuperAdmin || can(user, 'orders.view'),
    canReadProducts: user.isSuperAdmin || can(user, 'inventory.view'),
    canViewProducts: user.isSuperAdmin || can(user, 'products.view'),
    canAdjust: user.isSuperAdmin || can(user, 'inventory.adjust'),
    canTransfer: user.isSuperAdmin || can(user, 'transfers.create'),
    canViewMovements: user.isSuperAdmin || can(user, 'inventory.movements.view'),
    showInTransit: storeId === null,
  };
  if (!access.canReadOrders && !access.canReadProducts) return { kind: 'forbidden' };
  const result = await searchGlobalExact({
    query: params.query,
    storeScope: {
      storeId,
      storeIds: context.stores.map((store) => store.id),
      stores: context.stores.map((store) => ({ id: store.id, name: store.name })),
      storeTotalLabel: user.isSuperAdmin ? 'All stores total' : 'Your stores total',
    },
    canReadOrders: access.canReadOrders,
    canReadProducts: access.canReadProducts,
  });
  return { kind: 'ok', access, result };
}
