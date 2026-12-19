import 'server-only';

import { prisma } from '@/lib/db';
import { normalizePhone, isValidPhone } from '@/lib/validation/phone';
import { ORDER_LIST_SELECT, type OrderListRow } from '@/features/orders/service';
import { getAvailability } from '@/features/inventory/application/movement.service';
import { getInventoryOverview, type ProductStockRow } from '@/features/inventory/application/queries/stock-list';

export type SearchKind = 'phone' | 'order_code' | 'sku';

export type GlobalSearchResult = {
  query: string;
  /** The lookup kind that produced the current results (first match in priority order). */
  matchedKind: SearchKind | null;
  /** Kinds attempted, in priority order, for transparency/debuggability in the UI. */
  attemptedKinds: SearchKind[];
  orders: OrderListRow[];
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

async function enrichPreOrders(rows: Omit<OrderListRow, 'preOrderAvailability'>[]): Promise<OrderListRow[]> {
  const preOrders = rows.filter((row) => row.status === 'PRE_ORDER');
  const availabilityByStore = new Map<string, Map<string, { onHand: number; booked: number; available: number; damaged: number; incomingTransit: number; outgoingTransit: number; complete: number; lost: number }>>();
  await Promise.all([...new Set(preOrders.map((row) => row.store.id))].map(async (storeId) => {
    const ids = [...new Set(preOrders.filter((row) => row.store.id === storeId).flatMap((row) => row.lines.map((line) => line.stockItemId)))];
    availabilityByStore.set(storeId, await getAvailability(storeId, ids));
  }));
  return rows.map((row) => {
    if (row.status !== 'PRE_ORDER') return { ...row, preOrderAvailability: null };
    const availability = availabilityByStore.get(row.store.id);
    /*
     * Pre-orders (and On-hold lines) hold no reservation (policy §8.1), so the
     * units they need are only covered when the store's Available quantity is
     * already enough for every live line on the order.
     */
    const covered = row.lines
      .filter((line) => line.status !== 'CANCELLED')
      .every((line) => (availability?.get(line.stockItemId)?.available ?? 0) >= line.quantity);
    return { ...row, preOrderAvailability: covered ? 'AVAILABLE' : 'UNAVAILABLE' };
  });
}

async function findOrdersByExactPhone(phone: string, storeScope: { storeId: string | null; storeIds: string[] }): Promise<OrderListRow[]> {
  const rows = await prisma.order.findMany({
    where: {
      customerPhone: phone,
      ...(storeScope.storeId ? { storeId: storeScope.storeId } : { storeId: { in: storeScope.storeIds } }),
    },
    orderBy: { createdAt: 'desc' },
    take: 50,
    select: ORDER_LIST_SELECT,
  });
  return enrichPreOrders(rows as unknown as Omit<OrderListRow, 'preOrderAvailability'>[]);
}

async function findOrdersByExactCode(code: string, storeScope: { storeId: string | null; storeIds: string[] }): Promise<OrderListRow[]> {
  const rows = await prisma.order.findMany({
    where: {
      code,
      ...(storeScope.storeId ? { storeId: storeScope.storeId } : { storeId: { in: storeScope.storeIds } }),
    },
    orderBy: { createdAt: 'desc' },
    take: 20,
    select: ORDER_LIST_SELECT,
  });
  return enrichPreOrders(rows as unknown as Omit<OrderListRow, 'preOrderAvailability'>[]);
}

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

  const { rows } = await getInventoryOverview({
    storeId: storeScope.storeId,
    stores: storeScope.stores,
    storeTotalLabel: storeScope.storeTotalLabel,
    productIds: [productId],
    page: 1,
    pageSize: 10,
    includeValue: false,
  });
  return rows;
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
