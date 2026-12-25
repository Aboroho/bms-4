'use server';


import { ok, toActionResult, type ActionResult } from '@/lib/errors';
import {
  listPurchasePickerProducts,
  purchasePickerProduct,
  purchasePickerProducts,
  PURCHASE_PICKER_HYDRATION_LIMIT,
  type PurchasePickerProduct,
  type PurchasePickerProductSummary,
} from '@/features/purchases/application/queries/picker';
import { can, requirePermission } from '@/lib/auth/authorize';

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
    rows: PurchasePickerProductSummary[];
    total: number;
    page: number;
    pageCount: number;
  }>
> {
  try {
    await requirePermission('products.view', 'purchases.create');
    const payload = (input ?? {}) as { q?: unknown; categoryId?: unknown; brandId?: unknown; page?: unknown };
    const text = (value: unknown, limit: number) => (typeof value === 'string' ? value.trim().slice(0, limit) : '');
    const page = Number(payload.page) > 0 ? Math.floor(Number(payload.page)) : 1;
    // Collapsed rows carry no variant detail and no costs, so there is no
    // cost field to withhold here: current costs are only ever read by the
    // detail actions below, and only for viewers holding `costs.view`.
    return ok(
      await listPurchasePickerProducts({
        q: text(payload.q, 80) || undefined,
        categoryId: text(payload.categoryId, 40) || undefined,
        brandId: text(payload.brandId, 40) || undefined,
        page,
      }),
    );
  } catch (error) {
    return toActionResult(error);
  }
}

/*
 * Whether this caller may see purchase costs. Decided here, on the server,
 * and passed into the query so `currentCost` is not even SELECTed for anyone
 * else — filtering the values out after retrieval was not sufficient.
 */
function canSeeCosts(user: Awaited<ReturnType<typeof requirePermission>>): boolean {
  return user.isSuperAdmin || can(user, 'costs.view');
}

/** Variants to expand for one freshly picked product. */
export async function purchaseProductVariantsAction(productId: unknown): Promise<ActionResult<PurchasePickerProduct | null>> {
  try {
    const user = await requirePermission('products.view', 'purchases.create');
    const id = typeof productId === 'string' ? productId : '';
    if (!id) return ok(null);
    return ok(await purchasePickerProduct(id, { includeCost: canSeeCosts(user) }));
  } catch (error) {
    return toActionResult(error);
  }
}

/**
 * Variant detail for a whole picker selection in one batched read, used when
 * the picker confirms. Ids are deduplicated and capped server-side; products
 * that no longer resolve are omitted from the result.
 */
export async function purchaseProductsVariantsAction(productIds: unknown): Promise<ActionResult<PurchasePickerProduct[]>> {
  try {
    const user = await requirePermission('products.view', 'purchases.create');
    const ids = Array.isArray(productIds)
      ? [...new Set(productIds.filter((id): id is string => typeof id === 'string' && id.length > 0))].slice(0, PURCHASE_PICKER_HYDRATION_LIMIT)
      : [];
    return ok(await purchasePickerProducts(ids, { includeCost: canSeeCosts(user) }));
  } catch (error) {
    return toActionResult(error);
  }
}
