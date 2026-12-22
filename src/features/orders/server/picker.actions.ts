'use server';


import { ok, toActionResult, type ActionResult } from '@/lib/errors';
import { listOrderPickerProducts, orderPickerProduct, pickerAvailability, pickerStockScopes, type PickerProduct, type PickerStockScope } from '@/features/orders/application/queries/picker';
import { can, requirePermission } from '@/lib/auth/authorize';

/** Paginated base-product search for the order picker (spec 7.4 C). */
export async function searchOrderProductsAction(
  input: unknown,
): Promise<ActionResult<{ rows: PickerProduct[]; total: number; page: number; pageCount: number }>> {
  try {
    await requirePermission('products.view', 'orders.create');
    const payload = (input ?? {}) as { q?: unknown; skuOnly?: unknown; categoryId?: unknown; brandId?: unknown; availability?: unknown; storeId?: unknown; page?: unknown };
    const text = (value: unknown, limit: number) => (typeof value === 'string' ? value.trim().slice(0, limit) : '');
    const page = Number(payload.page) > 0 ? Math.floor(Number(payload.page)) : 1;
    const availability = payload.availability === 'IN_STOCK' || payload.availability === 'OUT_OF_STOCK' ? payload.availability : undefined;
    const result = await listOrderPickerProducts({
      q: text(payload.q, 80) || undefined,
      skuOnly: payload.skuOnly === true,
      categoryId: text(payload.categoryId, 40) || undefined,
      brandId: text(payload.brandId, 40) || undefined,
      availability,
      storeId: text(payload.storeId, 40) || null,
      page,
    });
    return ok(result);
  } catch (error) {
    return toActionResult(error);
  }
}

/** Axes and variants for one expanded product. */
export async function orderProductDetailAction(productId: unknown): Promise<ActionResult<PickerProduct | null>> {
  try {
    await requirePermission('products.view', 'orders.create');
    const id = typeof productId === 'string' ? productId : '';
    if (!id) return ok(null);
    return ok(await orderPickerProduct(id));
  } catch (error) {
    return toActionResult(error);
  }
}

/** Available stock for the picked variants at the order's store. */
export async function orderPickerAvailabilityAction(input: unknown): Promise<ActionResult<Record<string, number>>> {
  try {
    await requirePermission('products.view', 'orders.create');
    const payload = (input ?? {}) as { stockItemIds?: unknown; storeId?: unknown };
    const ids = Array.isArray(payload.stockItemIds) ? payload.stockItemIds.filter((id): id is string => typeof id === 'string').slice(0, 200) : [];
    const storeId = typeof payload.storeId === 'string' && payload.storeId ? payload.storeId : null;
    return ok(await pickerAvailability(ids, storeId));
  } catch (error) {
    return toActionResult(error);
  }
}

/**
 * Both availability figures for the order picker: the selected store alone and
 * the combined visible scope. The store is validated against the user's
 * order-creation assignment and the union is resolved server-side, so the
 * client can never widen either scope.
 */
export async function orderPickerStockScopesAction(
  input: unknown,
): Promise<ActionResult<Record<string, PickerStockScope>>> {
  try {
    const user = await requirePermission('products.view', 'orders.create');
    const payload = (input ?? {}) as { stockItemIds?: unknown; storeId?: unknown };
    const ids = Array.isArray(payload.stockItemIds)
      ? payload.stockItemIds.filter((id): id is string => typeof id === 'string').slice(0, 200)
      : [];
    const storeId = typeof payload.storeId === 'string' && payload.storeId ? payload.storeId : null;
    return ok(await pickerStockScopes(user, ids, storeId));
  } catch (error) {
    return toActionResult(error);
  }
}
