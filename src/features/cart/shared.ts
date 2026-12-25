/**
 * Client-safe contracts and pure logic for the temporary staff cart.
 *
 * The cart is deliberately frontend-only: versioned, user-scoped
 * `localStorage`, no server persistence, no schema. Items are identified by
 * `stockItemId` and carry only display snapshots — stored prices and stock
 * quantities are never trusted; importing into an order re-hydrates everything
 * from the server. The cart never reserves stock and is never bound to the
 * currently selected store.
 */

export const CART_STORAGE_VERSION = 1;

/** One cart line. The snapshot fields exist for display only. */
export type CartItem = {
  stockItemId: string;
  quantity: number;
  addedAt: string;
  /** Display snapshot from when the item was collected. Never trusted for money or stock. */
  snapshot: {
    sku: string;
    productTitle: string;
    variantLabel: string | null;
    imageUrl: string | null;
    /** Snapshot of the unit price when added — display only, never charged from storage. */
    unitPrice: string;
  };
};

export type StoredCart = {
  version: number;
  items: CartItem[];
};

/** Versioned and user-scoped, so two accounts on one browser never share a cart. */
export function cartStorageKey(userId: string): string {
  return `bms-staff-cart-v${CART_STORAGE_VERSION}:${userId}`;
}

export function cartItemCount(items: readonly CartItem[]): number {
  return items.reduce((total, item) => total + item.quantity, 0);
}

export function isValidCartItem(value: unknown): value is CartItem {
  if (typeof value !== 'object' || value === null) return false;
  const item = value as Record<string, unknown>;
  const snapshot = item.snapshot as Record<string, unknown> | undefined;
  return (
    typeof item.stockItemId === 'string' &&
    item.stockItemId.length > 0 &&
    typeof item.quantity === 'number' &&
    Number.isInteger(item.quantity) &&
    item.quantity > 0 &&
    typeof item.addedAt === 'string' &&
    typeof snapshot === 'object' &&
    snapshot !== null &&
    typeof snapshot.sku === 'string' &&
    typeof snapshot.productTitle === 'string' &&
    (snapshot.variantLabel === null || typeof snapshot.variantLabel === 'string') &&
    (snapshot.imageUrl === null || typeof snapshot.imageUrl === 'string') &&
    typeof snapshot.unitPrice === 'string'
  );
}

/** Parses stored JSON defensively: wrong version or shape reads as an empty cart. */
export function parseStoredCart(raw: string | null): CartItem[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as Partial<StoredCart> | null;
    if (!parsed || parsed.version !== CART_STORAGE_VERSION || !Array.isArray(parsed.items)) return [];
    return parsed.items.filter(isValidCartItem);
  } catch {
    return [];
  }
}

export function serializeCart(items: readonly CartItem[]): string {
  return JSON.stringify({ version: CART_STORAGE_VERSION, items: [...items] } satisfies StoredCart);
}

/**
 * Adds one quantity of an item, merging by `stockItemId`: adding an existing
 * item increases its quantity and refreshes its display snapshot.
 */
export function addCartItem(items: readonly CartItem[], incoming: Omit<CartItem, 'addedAt'> & { addedAt?: string }): CartItem[] {
  const existing = items.find((item) => item.stockItemId === incoming.stockItemId);
  if (existing) {
    return items.map((item) =>
      item.stockItemId === incoming.stockItemId
        ? { ...item, quantity: item.quantity + Math.max(1, Math.floor(incoming.quantity)), snapshot: incoming.snapshot }
        : item,
    );
  }
  return [
    ...items,
    {
      stockItemId: incoming.stockItemId,
      quantity: Math.max(1, Math.floor(incoming.quantity)),
      addedAt: incoming.addedAt ?? new Date().toISOString(),
      snapshot: incoming.snapshot,
    },
  ];
}

/** Sets an item's quantity; zero or less removes the item. */
export function setCartItemQuantity(items: readonly CartItem[], stockItemId: string, quantity: number): CartItem[] {
  if (!Number.isInteger(quantity) || quantity <= 0) return items.filter((item) => item.stockItemId !== stockItemId);
  return items.map((item) => (item.stockItemId === stockItemId ? { ...item, quantity } : item));
}

export function removeCartItem(items: readonly CartItem[], stockItemId: string): CartItem[] {
  return items.filter((item) => item.stockItemId !== stockItemId);
}

/**
 * Consumes exactly the quantities that made it into a successfully created
 * order. Ordered quantities are subtracted per stock item; an item whose whole
 * quantity was ordered is removed, a larger cart quantity keeps the remainder,
 * and items added after the import are untouched (they are not in `ordered`).
 */
export function consumeCartQuantities(
  items: readonly CartItem[],
  ordered: ReadonlyArray<{ stockItemId: string; quantity: number }>,
): CartItem[] {
  const orderedByItem = new Map<string, number>();
  for (const line of ordered) {
    if (!line.stockItemId || !Number.isFinite(line.quantity) || line.quantity <= 0) continue;
    orderedByItem.set(line.stockItemId, (orderedByItem.get(line.stockItemId) ?? 0) + line.quantity);
  }
  if (orderedByItem.size === 0) return [...items];
  const next: CartItem[] = [];
  for (const item of items) {
    const used = orderedByItem.get(item.stockItemId) ?? 0;
    const remaining = item.quantity - used;
    if (remaining > 0) next.push(remaining === item.quantity ? item : { ...item, quantity: remaining });
  }
  return next;
}
