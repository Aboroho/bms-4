'use client';

import * as React from 'react';
import { Checkbox } from '@/components/ui/checkbox';

/**
 * Row selection for product export.
 *
 * Deliberately tiny: a Set of ids held in context, no URL state and no
 * persistence. Selection only exists so "export selected products" has
 * something to mean; it is never treated as authorization — the server
 * re-checks `products.export` and every requested id.
 */

type SelectionContextValue = {
  enabled: boolean;
  selected: ReadonlySet<string>;
  toggle: (productId: string) => void;
  clear: () => void;
  count: number;
};

const SelectionContext = React.createContext<SelectionContextValue>({
  enabled: false,
  selected: new Set(),
  toggle: () => undefined,
  clear: () => undefined,
  count: 0,
});

export function ProductSelectionProvider({ enabled, children }: { enabled: boolean; children: React.ReactNode }) {
  const [selected, setSelected] = React.useState<ReadonlySet<string>>(new Set());
  const toggle = React.useCallback((productId: string) => {
    setSelected((previous) => {
      const next = new Set(previous);
      if (next.has(productId)) next.delete(productId);
      else next.add(productId);
      return next;
    });
  }, []);
  const clear = React.useCallback(() => setSelected(new Set()), []);
  const value = React.useMemo<SelectionContextValue>(
    () => ({ enabled, selected, toggle, clear, count: selected.size }),
    [enabled, selected, toggle, clear],
  );
  return <SelectionContext.Provider value={value}>{children}</SelectionContext.Provider>;
}

export function useProductSelection(): SelectionContextValue {
  return React.useContext(SelectionContext);
}

export function ProductSelectionCheckbox({ productId, title }: { productId: string; title: string }) {
  const { enabled, selected, toggle } = useProductSelection();
  if (!enabled) return null;
  return (
    <Checkbox
      checked={selected.has(productId)}
      onCheckedChange={() => toggle(productId)}
      aria-label={`Select ${title}`}
      onClick={(event) => event.stopPropagation()}
    />
  );
}
