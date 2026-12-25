'use server';


import { ok, toActionResult, type ActionResult } from '@/lib/errors';
import {
  hydrateOrderCartItems,
  listOrderPickerProducts,
  orderPickerProduct,
  pickerAvailability,
  pickerStockScopes,
  CART_HYDRATION_LIMIT,
  type HydratedCartPickerItem,
  type PickerProduct,
  type PickerProductSummary,
  type PickerStockScope,
} from '@/features/orders/application/queries/picker';
import { requireAggregatePermission, requireAnyPermission, requirePermission } from '@/lib/auth/authorize';
import { ForbiddenError } from '@/lib/errors';
import { resolveStoreScopes } from '@/lib/auth/store-scopes';
import type { SessionUser } from '@/lib/auth/session';
import { getCatalogueFilterOptions } from '@/features/catalogue/server';

/**
 * Validates a client-supplied picker store against the caller's resolved
 * scopes (active stores only). UI filtering is never authorization: a forged
 * direct action call naming another assigned-but-not-orderable store, an
 * unassigned store, or an inactive/deleted store is rejected here.
 */
async function requirePickerStore(user: SessionUser, storeId: string | null): Promise<void> {
  if (!storeId) return;
  const scopes = await resolveStoreScopes(user);
  if (!scopes.orderStoreIds.includes(storeId)) {
    throw new ForbiddenError('You are not assigned to that store for order creation.');
  }
}

/** Paginated base-product search for the order picker (spec 7.4 C). */
export async function searchOrderProductsAction(
  input: unknown,
): Promise<ActionResult<{ rows: PickerProductSummary[]; total: number; page: number; pageCount: number }>> {
  try {
    const user = await requirePermission('products.lookup', 'orders.create');
    const payload = (input ?? {}) as { q?: unknown; categoryId?: unknown; brandId?: unknown; availability?: unknown; storeId?: unknown; page?: unknown };
    const text = (value: unknown, limit: number) => (typeof value === 'string' ? value.trim().slice(0, limit) : '');
    const page = Number(payload.page) > 0 ? Math.floor(Number(payload.page)) : 1;
    const availability = payload.availability === 'IN_STOCK' || payload.availability === 'OUT_OF_STOCK' ? payload.availability : undefined;
    const storeId = text(payload.storeId, 40) || null;
    await requirePickerStore(user, storeId);
    const result = await listOrderPickerProducts({
      q: text(payload.q, 80) || undefined,
      categoryId: text(payload.categoryId, 40) || undefined,
      brandId: text(payload.brandId, 40) || undefined,
      availability,
      storeId,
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
    await requirePermission('products.lookup', 'orders.create');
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
    const user = await requirePermission('products.lookup', 'orders.create');
    const payload = (input ?? {}) as { stockItemIds?: unknown; storeId?: unknown };
    const ids = Array.isArray(payload.stockItemIds) ? payload.stockItemIds.filter((id): id is string => typeof id === 'string').slice(0, 200) : [];
    const storeId = typeof payload.storeId === 'string' && payload.storeId ? payload.storeId : null;
    return ok(await pickerAvailability(user, ids, storeId));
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
    const user = await requirePermission('products.lookup', 'orders.create');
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

/**
 * Batched, read-only hydration of staff-cart items for the order form.
 *
 * One request for the whole cart — never one per item. Guarded in aggregate
 * scope by `orders.create` held in at least one store, because the cart is
 * deliberately not bound to the currently selected store. No separate
 * product permission is checked here: `orders.create` itself requires its
 * dependency chain — global `products.lookup`, global `customers.lookup` and
 * same-store `inventory.stock.view` — so anyone holding it already holds the
 * narrow global product lookup this read needs. (Aggregate checks accept only
 * STORE permissions, so a GLOBAL key such as `products.view` or
 * `products.lookup` must never be passed to `requireAggregatePermission` —
 * `assertScope` rejects it as a programming error.) The optional `storeId` is
 * still validated against the caller's order-creation stores by
 * `pickerStockScopes` before any availability is reported. Stored cart prices
 * are ignored: every returned figure is current, and availability here is a
 * report only — order creation re-validates stock on the server.
 */
export async function hydrateOrderCartItemsAction(
  input: unknown,
): Promise<ActionResult<{ items: HydratedCartPickerItem[]; availability: Record<string, PickerStockScope> }>> {
  try {
    const user = await requireAggregatePermission('orders.create');
    const payload = (input ?? {}) as { stockItemIds?: unknown; storeId?: unknown };
    const ids = Array.isArray(payload.stockItemIds)
      ? payload.stockItemIds.filter((id): id is string => typeof id === 'string' && id.length > 0).slice(0, CART_HYDRATION_LIMIT)
      : [];
    const storeId = typeof payload.storeId === 'string' && payload.storeId ? payload.storeId : null;
    const items = await hydrateOrderCartItems(ids);
    const okIds = items.filter((item) => item.status === 'OK').map((item) => item.stockItemId);
    const availability = okIds.length > 0 ? await pickerStockScopes(user, okIds, storeId) : {};
    return ok({ items, availability });
  } catch (error) {
    return toActionResult(error);
  }
}

/**
 * Category/brand filter options for the order-detail line editor's product
 * picker. Loaded when the editor OPENS (see OrderLineEditor) instead of on
 * every order-detail page render, where most viewers never edit lines.
 * Gated on `orders.view` or `orders.create` (either host surface: the order
 * detail page / edit form, or the create form, whose `orders.create` chain
 * does not imply `orders.view`); the save commands themselves re-check their
 * own permissions.
 */
export async function orderCatalogueFilterOptionsAction(): Promise<
  ActionResult<{ categories: Array<{ id: string; name: string; parentId: string | null }>; brands: Array<{ id: string; name: string }> }>
> {
  try {
    // OR semantics: either surface (order detail/edit or create form) may
    // load the options. `requirePermission` would demand BOTH keys.
    await requireAnyPermission('orders.view', 'orders.create');
    return ok(await getCatalogueFilterOptions());
  } catch (error) {
    return toActionResult(error);
  }
}
