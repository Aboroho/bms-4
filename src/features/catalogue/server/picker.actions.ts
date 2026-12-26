'use server';


import { ok, toActionResult, ForbiddenError, type ActionResult } from '@/lib/errors';
import { searchStockItems } from '@/features/catalogue/application/queries';
import { requirePermission } from '@/lib/auth/authorize';
import { resolveStoreScopes } from '@/lib/auth/store-scopes';

/** SKU search used by order and purchase line pickers. */
export async function searchStockItemsAction(input: unknown): Promise<
  ActionResult<
    Array<{
      id: string;
      productId: string;
      sku: string;
      title: string;
      variantLabel: string | null;
      imageUrl: string | null;
      price: string;
      listPrice: string;
      available: number;
    }>
  >
> {
  try {
    const user = await requirePermission('products.view', 'orders.create', 'purchases.create');
    const payload = input as { query?: unknown; storeId?: unknown };
    const query = typeof payload?.query === 'string' ? payload.query.slice(0, 80) : '';
    const storeId = typeof payload?.storeId === 'string' && payload.storeId ? payload.storeId : null;
    /*
     * The availability figure is read at the client-supplied store, so that
     * store must be one the caller may actually view stock in — the same
     * server-side validation the order picker's availability reads apply.
     * Without it, any holder of the lookup permissions could probe stock
     * levels in stores they were never assigned to. When no store is
     * supplied, the read is confined to the caller's server-resolved
     * visible scope instead of summing every store in the company.
     */
    const scopes = await resolveStoreScopes(user);
    if (storeId && !scopes.visibleStoreIds.includes(storeId)) {
      throw new ForbiddenError('You are not assigned to that store for stock viewing.');
    }
    const items = await searchStockItems(query, storeId, 25, storeId ? undefined : scopes.visibleStoreIds);
    return ok(
      items.map((item) => ({
        id: item.id,
        productId: item.productId,
        sku: item.sku,
        title: item.title,
        variantLabel: item.variantLabel,
        imageUrl: item.imageUrl,
        price: item.price.toString(),
        listPrice: item.listPrice.toString(),
        available: item.available,
      })),
    );
  } catch (error) {
    return toActionResult(error);
  }
}
