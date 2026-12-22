'use server';


import { ok, toActionResult, type ActionResult } from '@/lib/errors';
import { searchStockItems } from '@/features/catalogue/application/queries';
import { requirePermission } from '@/lib/auth/authorize';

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
    await requirePermission('products.view', 'orders.create', 'purchases.create');
    const payload = input as { query?: unknown; storeId?: unknown };
    const query = typeof payload?.query === 'string' ? payload.query.slice(0, 80) : '';
    const storeId = typeof payload?.storeId === 'string' && payload.storeId ? payload.storeId : null;
    const items = await searchStockItems(query, storeId, 25);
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
