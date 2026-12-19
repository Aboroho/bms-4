'use server';

import { requirePermission } from '@/lib/auth/session';
import { ok, toActionResult, type ActionResult } from '@/lib/errors';
import { listPurchasePickerProducts, purchasePickerProduct, type PurchasePickerProduct } from '@/features/purchases/application/queries/picker';

/**
 * Paginated base-product search for the purchase picker (spec 5).
 *
 * Deliberately separate from the order search: orders sell one variant at a
 * time, purchases buy a product and its variants together.
 */
export async function searchPurchaseProductsAction(
  input: unknown,
): Promise<
  ActionResult<{
    rows: PurchasePickerProduct[];
    total: number;
    page: number;
    pageCount: number;
  }>
> {
  try {
    const user = await requirePermission('products.view', 'purchases.create');
    const payload = (input ?? {}) as { q?: unknown; categoryId?: unknown; brandId?: unknown; page?: unknown };
    const text = (value: unknown, limit: number) => (typeof value === 'string' ? value.trim().slice(0, limit) : '');
    const page = Number(payload.page) > 0 ? Math.floor(Number(payload.page)) : 1;
    const result = await listPurchasePickerProducts({
      q: text(payload.q, 80) || undefined,
      categoryId: text(payload.categoryId, 40) || undefined,
      brandId: text(payload.brandId, 40) || undefined,
      page,
    });
    if (user.isAdministrator || user.permissions.has('costs.view')) return ok(result);
    return ok({
      ...result,
      rows: result.rows.map((product) => ({
        ...product,
        variants: product.variants.map((variant) => ({ ...variant, defaultUnitCost: null })),
      })),
    });
  } catch (error) {
    return toActionResult(error);
  }
}

/** Variants to expand for one freshly picked product. */
export async function purchaseProductVariantsAction(productId: unknown): Promise<ActionResult<PurchasePickerProduct | null>> {
  try {
    const user = await requirePermission('products.view', 'purchases.create');
    const id = typeof productId === 'string' ? productId : '';
    if (!id) return ok(null);
    const product = await purchasePickerProduct(id);
    if (!product || user.isAdministrator || user.permissions.has('costs.view')) return ok(product);
    return ok({
      ...product,
      variants: product.variants.map((variant) => ({ ...variant, defaultUnitCost: null })),
    });
  } catch (error) {
    return toActionResult(error);
  }
}
