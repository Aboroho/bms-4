import 'server-only';

import { prisma } from '@/lib/db';
import { normalizePhone, isValidPhone } from '@/lib/validation/phone';
import { ORDER_LIST_CARD_SELECT, type OrderListCardRow } from '@/features/orders/server';
import { getAvailabilityForStores } from '@/features/inventory/server';
import { getProductStockForExactSku, type ProductStockRow } from '@/features/inventory/server';
import { can } from '@/lib/auth/authorize';
import type { SessionUser, StoreContext } from '@/lib/auth/session';

export type SearchKind = 'phone' | 'order_code' | 'sku';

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
 * Global exact-match search for orders and products.
 *
 * Priority: phone number -> order ID -> product SKU.
 * Identifier prefixes determine which indexed lookup is attempted first.
 * If an earlier lookup returns no match, continue to the next applicable lookup.
 * No partial/substring/fuzzy matching and no broad scans.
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
  if (params.canReadProducts) {
    attemptedKinds.push('sku');
    const products = await findProductsByExactSku(raw, params.storeScope);
    if (products.length > 0) {
      return { query: raw, matchedKind: 'sku', attemptedKinds, orders: [], products };
    }
  }

  // No match. Also try SKU when a phone/order-code-like query didn't match (priority/fallback rule).
  // Phone/order-code branches above already fell through when no match was found; SKU was attempted last
  // when applicable. Nothing else to do.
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
