import 'server-only';

import { cache } from 'react';
import { prisma } from '@/lib/db';
import { ForbiddenError } from '@/lib/errors';
import type { SessionUser } from '@/lib/auth/session';
import { canInStore, getStoresWithPermission } from '@/lib/auth/authorize';

/**
 * Store scope resolution over the new permission model.
 *
 * The two former assignments are now derived from permissions — there are no
 * `UserStore` / `UserOrderStore` / `UserStockViewStore` rows any more:
 *
 *   - order-creation scope  = stores holding `orders.create`
 *   - stock-visibility scope = stores holding `inventory.stock.view`
 *
 * `orders.create` declares `inventory.stock.view` in the same store as a
 * prerequisite, so the order set is always a subset of the stock set. Both are
 * restricted to active stores so a scope never silently points at a closed
 * branch. Super Administrators hold every STORE permission in every active
 * store, so the sets follow automatically.
 */
export type StoreScopes = {
  /** Stores the user may create orders from. */
  orderStoreIds: string[];
  /** Stores whose stock the user may read. */
  stockViewStoreIds: string[];
  /** Deduplicated union of the two scopes above. */
  visibleStoreIds: string[];
};

function dedupe(ids: readonly string[]): string[] {
  return [...new Set(ids.filter(Boolean))];
}

/**
 * Resolves both scopes for the signed-in user. Memoised per request: the
 * picker, the Stock page and order creation all ask for the same lists.
 */
export const resolveStoreScopes = cache(async (user: SessionUser): Promise<StoreScopes> => {
  // Deleted stores never enter any scope: they are inactive AND carry a
  // deletion marker, and both conditions are spelled out here so the scope can
  // never silently include a store awaiting permanent deletion.
  const active = await prisma.store.findMany({ where: { isActive: true, deletedAt: null }, select: { id: true } });
  const activeIds = active.map((store) => store.id);

  if (user.isSuperAdmin) {
    return {
      orderStoreIds: activeIds,
      stockViewStoreIds: activeIds,
      visibleStoreIds: dedupe(activeIds),
    };
  }

  const allowed = new Set(activeIds);
  const order = getStoresWithPermission(user, 'orders.create').filter((id) => allowed.has(id));
  const stockView = getStoresWithPermission(user, 'inventory.stock.view').filter((id) => allowed.has(id));
  return {
    orderStoreIds: order,
    stockViewStoreIds: stockView,
    visibleStoreIds: dedupe([...order, ...stockView]),
  };
});

/**
 * The stores whose INVENTORY this user may read — `inventory.view`, and only
 * `inventory.view`.
 *
 * This is deliberately separate from `resolveStoreScopes` above and must stay
 * separate. That function answers the Stock page's and the order picker's
 * question — "which stores may I sell from and see stock in" — and is derived
 * from `orders.create` and `inventory.stock.view`. The Inventory page and the
 * Product Detail Inventory tab ask a different question, and answering it with
 * the stock scope is why a user holding `inventory.view` in a store was told
 * there was no store to view, while a user holding only `inventory.stock.view`
 * could see balances they were never granted inventory access to.
 *
 * A Super Administrator holds `inventory.view` in every non-deleted store, so the
 * set follows automatically. Deleted stores are excluded (permanently gone);
 * INACTIVE stores stay included so their historical balances/movements remain
 * readable — unlike the stock scopes above, which are active-only because
 * they serve order creation and picking.
 */
export const resolveInventoryViewStoreIds = cache(async (user: SessionUser): Promise<string[]> => {
  // Inventory HISTORY must stay readable for stores that are no longer
  // active (historical balances and movements), so the inventory-view scope
  // includes every non-deleted store, active or inactive. Deleted stores
  // still never enter the scope. This deliberately differs from
  // resolveStoreScopes (order creation / stock picking), which stays
  // active-only.
  const visible = await prisma.store.findMany({ where: { deletedAt: null }, select: { id: true } });
  const visibleIds = visible.map((store) => store.id);
  if (user.isSuperAdmin) return visibleIds;
  const allowed = new Set(visibleIds);
  return getStoresWithPermission(user, 'inventory.view').filter((id) => allowed.has(id));
});

/** Whether the user may read this store's inventory balances. */
export function canViewInventoryIn(user: SessionUser, storeId: string): boolean {
  return canInStore(user, storeId, 'inventory.view');
}

/** Whether the user may take customer orders from this store. */
export function canOrderFrom(user: SessionUser, storeId: string): boolean {
  return canInStore(user, storeId, 'orders.create');
}

/** Server-side guard used by order creation; never trusts a client store id. */
export async function requireOrderStore(storeId: string, user: SessionUser): Promise<void> {
  const scopes = await resolveStoreScopes(user);
  if (!scopes.orderStoreIds.includes(storeId)) {
    throw new ForbiddenError('You are not assigned to that store for order creation.');
  }
}
