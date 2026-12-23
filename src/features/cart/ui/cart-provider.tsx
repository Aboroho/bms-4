'use client';

import * as React from 'react';
import {
  addCartItem,
  cartItemCount,
  cartStorageKey,
  consumeCartQuantities,
  parseStoredCart,
  removeCartItem,
  serializeCart,
  setCartItemQuantity,
  type CartItem,
} from '@/features/cart/shared';

export type AddToCartInput = {
  stockItemId: string;
  quantity?: number;
  snapshot: CartItem['snapshot'];
};

export type CartContextValue = {
  /** False when the user has no eligible order store — the cart then never renders or stores. */
  enabled: boolean;
  /** True once localStorage has been read; before this, rendering counts would flash. */
  hydrated: boolean;
  items: CartItem[];
  /** Total units across all items — the badge figure. */
  count: number;
  open: boolean;
  setOpen: (open: boolean) => void;
  addItem: (input: AddToCartInput) => void;
  setQuantity: (stockItemId: string, quantity: number) => void;
  removeItem: (stockItemId: string) => void;
  clear: () => void;
  /** Subtracts ordered quantities after a successful order creation only. */
  consume: (ordered: ReadonlyArray<{ stockItemId: string; quantity: number }>) => void;
};

const CartContext = React.createContext<CartContextValue | null>(null);

/**
 * Temporary staff cart provider.
 *
 * Frontend-only persistence: a versioned, user-scoped `localStorage` entry,
 * hydrated after mount (so server and first client render always agree) and
 * kept in sync across browser tabs through the `storage` event. Nothing here
 * touches stock: the cart collects stock items by id with display snapshots
 * and the order form re-validates everything on the server at import and at
 * submit.
 */
export function CartProvider({
  userId,
  enabled,
  children,
}: {
  userId: string;
  enabled: boolean;
  children: React.ReactNode;
}) {
  const storageKey = cartStorageKey(userId);
  const [items, setItems] = React.useState<CartItem[]>([]);
  const [hydrated, setHydrated] = React.useState(false);
  const [open, setOpen] = React.useState(false);
  const itemsRef = React.useRef(items);
  itemsRef.current = items;

  // Hydrate after mount: the first client render matches the server render
  // (empty), then the stored cart appears — no hydration mismatch.
  React.useEffect(() => {
    if (!enabled) {
      setHydrated(true);
      return;
    }
    try {
      setItems(parseStoredCart(window.localStorage.getItem(storageKey)));
    } catch {
      // Storage unavailable (private mode): the cart still works in-memory.
    }
    setHydrated(true);
  }, [enabled, storageKey]);

  // Cross-tab synchronisation: another tab's write becomes this tab's state.
  React.useEffect(() => {
    if (!enabled) return;
    const onStorage = (event: StorageEvent) => {
      if (event.key !== storageKey) return;
      setItems(parseStoredCart(event.newValue));
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [enabled, storageKey]);

  /**
   * Every mutation is read-modify-write against the LATEST stored value, so a
   * stale tab cannot silently drop an item another tab just added.
   */
  const mutate = React.useCallback(
    (change: (current: CartItem[]) => CartItem[]) => {
      if (!enabled) return;
      let base = itemsRef.current;
      try {
        const stored = parseStoredCart(window.localStorage.getItem(storageKey));
        if (stored.length > 0 || base.length === 0) base = stored;
      } catch {
        // Keep the in-memory base when storage is unavailable.
      }
      const next = change(base);
      setItems(next);
      try {
        window.localStorage.setItem(storageKey, serializeCart(next));
      } catch {
        // In-memory only.
      }
    },
    [enabled, storageKey],
  );

  const value = React.useMemo<CartContextValue>(
    () => ({
      enabled,
      hydrated,
      items: enabled ? items : [],
      count: enabled ? cartItemCount(items) : 0,
      open: enabled && open,
      setOpen: (nextOpen: boolean) => setOpen(nextOpen),
      addItem: (input: AddToCartInput) =>
        mutate((current) =>
          addCartItem(current, {
            stockItemId: input.stockItemId,
            quantity: input.quantity ?? 1,
            snapshot: input.snapshot,
          }),
        ),
      setQuantity: (stockItemId: string, quantity: number) => mutate((current) => setCartItemQuantity(current, stockItemId, quantity)),
      removeItem: (stockItemId: string) => mutate((current) => removeCartItem(current, stockItemId)),
      clear: () => mutate(() => []),
      consume: (ordered) => mutate((current) => consumeCartQuantities(current, ordered)),
    }),
    [enabled, hydrated, items, open, mutate],
  );

  return <CartContext.Provider value={value}>{children}</CartContext.Provider>;
}

/** The cart for surfaces inside the dashboard shell. Outside a provider it reads as disabled. */
export function useCart(): CartContextValue {
  const context = React.useContext(CartContext);
  const fallback = React.useRef<CartContextValue>({
    enabled: false,
    hydrated: true,
    items: [],
    count: 0,
    open: false,
    setOpen: () => {},
    addItem: () => {},
    setQuantity: () => {},
    removeItem: () => {},
    clear: () => {},
    consume: () => {},
  }).current;
  return context ?? fallback;
}
