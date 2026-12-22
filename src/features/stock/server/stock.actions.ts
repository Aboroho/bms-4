'use server';


import { ok, toActionResult, type ActionResult } from '@/lib/errors';
import { can, requirePermission } from '@/lib/auth/authorize';
import {
  getStockStoreBreakdown,
  productStockItemIds,
  type StockStoreBreakdown,
} from '@/features/stock/application/queries/stock-visibility';

/**
 * Store-wise breakdown for one stock item (or every active variant of a
 * product) on the Stock page.
 *
 * Gated by `inventory.stock.view` — the Stock page permission — and the store
 * union is resolved from the session, so a client can never ask for a store
 * outside the user's assignments. Read-only: it returns quantities only.
 */
export async function stockStoreBreakdownAction(input: unknown): Promise<ActionResult<StockStoreBreakdown | null>> {
  try {
    const user = await requirePermission('inventory.stock.view');
    const payload = (typeof input === 'object' && input ? input : {}) as { stockItemId?: unknown; productId?: unknown };
    const stockItemId = typeof payload.stockItemId === 'string' ? payload.stockItemId.trim() : '';
    const productId = typeof payload.productId === 'string' ? payload.productId.trim() : '';
    if (!stockItemId && !productId) return ok(null);
    const stockItemIds = stockItemId ? [stockItemId] : await productStockItemIds(productId);
    return ok(await getStockStoreBreakdown(user, { stockItemIds }));
  } catch (error) {
    return toActionResult(error);
  }
}
