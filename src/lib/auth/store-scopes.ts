import 'server-only';

import { cache } from 'react';
import { prisma } from '@/lib/db';
import { ForbiddenError } from '@/lib/errors';
import type { SessionUser } from '@/lib/auth/session';

/**
 * Store scope resolution for the two new assignments.
 *
 * Three independent scopes exist and none of them replaces another:
 *
 *   - general (`UserStore`, `SessionUser.storeIds`) — inventory, purchases,
 *     transfers and every other store-scoped module. Resolved by
 *     `getStoreContext()` and untouched by this module.
 *   - order-creation (`UserOrderStore`) — stores a user may take customer
 *     orders from.
 *   - stock-visibility (`UserStockViewStore`) — stores whose balances a user
 *     may read (Stock page and the order picker's visible-scope figure).
 *
 * A store may belong to more than one assignment; `visibleStoreIds` is the
 * deduplicated union of the two new scopes and is what "combined visible
 * stock" always means.
 *
 * Administrators implicitly hold every active store in both new scopes, so no
 * assignment rows are maintained for them — the same convention `storeIds`
 * already uses (`[]` = all stores).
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
 * Resolves both assignments for the signed-in user, restricted to active
 * stores so a scope never silently points at a closed branch. Memoised per
 * request: the picker, the Stock page and order creation all ask for the same
 * three lists.
 */
export const resolveStoreScopes = cache(async (user: SessionUser): Promise<StoreScopes> => {
  const active = await prisma.store.findMany({ where: { isActive: true }, select: { id: true } });
  const activeIds = new Set(active.map((store) => store.id));

  if (user.isAdministrator) {
    const all = [...activeIds];
    return { orderStoreIds: all, stockViewStoreIds: all, visibleStoreIds: all };
  }

  /*
   * `orderStoreIds`/`stockViewStoreIds` are always present for a session user.
   * Synthetic actors (the Ecommerce API credential, fixtures) only carry the
   * general scope, so they fall back to it rather than silently losing access.
   */
  const order = dedupe(user.orderStoreIds ?? user.storeIds).filter((id) => activeIds.has(id));
  const stockView = dedupe(user.stockViewStoreIds ?? user.storeIds).filter((id) => activeIds.has(id));
  return { orderStoreIds: order, stockViewStoreIds: stockView, visibleStoreIds: dedupe([...order, ...stockView]) };
});

/** Whether the user may take customer orders from this store. */
export function canOrderFrom(user: SessionUser, storeId: string): boolean {
  if (user.isAdministrator) return true;
  return (user.orderStoreIds ?? user.storeIds).includes(storeId);
}

/** Server-side guard used by order creation; never trusts a client store id. */
export async function requireOrderStore(storeId: string, user: SessionUser): Promise<void> {
  const scopes = await resolveStoreScopes(user);
  if (!scopes.orderStoreIds.includes(storeId)) {
    throw new ForbiddenError('You are not assigned to that store for order creation.');
  }
}
