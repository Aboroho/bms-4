'use server';


import { ok, toActionResult, type ActionResult } from '@/lib/errors';
import { requirePermission, requireStorePermissionAnywhere } from '@/lib/auth/authorize';
import {
  getProductInventoryStoreBreakdown,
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


/**
 * Store-wise breakdown for one stock item on the Product Detail Inventory tab.
 *
 * Gated by `inventory.view` — the Inventory permission — and NOT by
 * `inventory.stock.view`. This is deliberately a separate action from
 * `stockStoreBreakdownAction` above rather than a reuse of it: that one
 * answers the Stock page's question under the Stock permission, and using it
 * here is what left a user with `inventory.view` unable to open a breakdown
 * while a user with only `inventory.stock.view` could read balances the
 * Inventory page would have refused them.
 *
 * Stores are resolved from the session against `inventory.view` assignments and
 * never taken from the client, so only stores the user may actually see come
 * back; a store they may not read is absent from the response, not merely
 * zeroed. Read-only: it returns quantities only.
 */
export async function productInventoryBreakdownAction(input: unknown): Promise<ActionResult<StockStoreBreakdown | null>> {
  try {
    /*
     * Any store the user holds `inventory.view` in — not whichever store is
     * selected in the header. `requirePermission` would check the active store
     * only, which is the wrong scope for a breakdown that spans assignments.
     */
    const user = await requireStorePermissionAnywhere('inventory.view');
    const payload = (typeof input === 'object' && input ? input : {}) as { stockItemId?: unknown; productId?: unknown };
    const stockItemId = typeof payload.stockItemId === 'string' ? payload.stockItemId.trim() : '';
    const productId = typeof payload.productId === 'string' ? payload.productId.trim() : '';
    if (!stockItemId && !productId) return ok(null);
    const stockItemIds = stockItemId ? [stockItemId] : await productStockItemIds(productId);
    return ok(await getProductInventoryStoreBreakdown(user, { stockItemIds }));
  } catch (error) {
    return toActionResult(error);
  }
}
