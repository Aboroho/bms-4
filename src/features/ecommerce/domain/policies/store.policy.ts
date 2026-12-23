import { customerOrderStatus } from './customer-status';

export type StoreAvailabilityBalance = {
  storeId: string | null;
  bucket: string;
  quantity: number;
};

/**
 * Deliberately sums only the Available bucket and only stores explicitly bound
 * to this site. Every other inventory bucket and every foreign/unbound store
 * is outside the storefront inventory surface.
 */
export function sumAssociatedAvailable(
  associatedStoreIds: readonly string[],
  balances: readonly StoreAvailabilityBalance[],
): number {
  const associated = new Set(associatedStoreIds);
  return balances.reduce((total, balance) => {
    if (balance.bucket !== 'AVAILABLE' || balance.storeId === null || !associated.has(balance.storeId)) return total;
    return total + balance.quantity;
  }, 0);
}

export function buildAssociatedAvailabilityMap(
  stockItemIds: readonly string[],
  associatedStoreIds: readonly string[],
  balances: readonly (StoreAvailabilityBalance & { stockItemId: string })[],
): Map<string, number> {
  const byItem = new Map(stockItemIds.map((id) => [id, 0]));
  const stores = new Set(associatedStoreIds);
  for (const balance of balances) {
    if (balance.bucket !== 'AVAILABLE' || balance.storeId === null || !stores.has(balance.storeId) || !byItem.has(balance.stockItemId)) continue;
    byItem.set(balance.stockItemId, (byItem.get(balance.stockItemId) ?? 0) + balance.quantity);
  }
  return byItem;
}

export function isAggregateStockSufficient(
  requested: readonly { stockItemId: string; quantity: number }[],
  available: ReadonlyMap<string, number>,
): boolean {
  return requested.every((item) => item.quantity <= (available.get(item.stockItemId) ?? 0));
}

/** Internal order workflow status is translated before any customer response. */
export function storefrontOrderStatus(status: string): string {
  return customerOrderStatus(status);
}

/** Order-store selection is an internal site policy, never a request parameter. */
export function findConfiguredOrderStore<T extends { storeId: string; store: { isActive: boolean } }>(
  orderStoreId: string | null,
  associatedStores: readonly T[],
): T | null {
  if (!orderStoreId) return null;
  return associatedStores.find((binding) => binding.storeId === orderStoreId && binding.store.isActive) ?? null;
}
