import { useQuery } from '@tanstack/react-query';
import { apiAction, apiQuery } from '@/api/client';
import type { CatalogueOptions, StockItemOption } from '@/api/types';
import { useStoreContext } from '@/features/stores/api';

/**
 * Shared pickers used by order, purchase, transfer and product forms:
 * catalogue options, stock-item search, and availability lookups.
 */
export const pickerKeys = {
  catalogue: ['catalogue', 'options'] as const,
  stockItems: (query: string, storeId: string | null) => ['stock-items', query, storeId] as const,
  orderProducts: (q: string, page: number, storeId: string | null) => ['order-products', q, page, storeId] as const,
  availability: (ids: string[], storeId: string | null) => ['picker-availability', ids.join(','), storeId] as const,
};

export function useCatalogueOptions() {
  return useQuery({
    queryKey: pickerKeys.catalogue,
    queryFn: () => apiQuery<CatalogueOptions>('catalogue/options'),
    staleTime: 5 * 60_000,
  });
}

/** Flat stock-item search (`catalogue/search-stock-items`). */
export function useStockItemSearch(query: string, enabled = true) {
  const { activeStoreId } = useStoreContext();
  return useQuery({
    queryKey: pickerKeys.stockItems(query, activeStoreId),
    queryFn: () =>
      apiAction<StockItemOption[]>('catalogue/search-stock-items', {
        query,
        storeId: activeStoreId ?? undefined,
      }),
    enabled: enabled && query.trim().length >= 1,
    retry: false,
  });
}

/** Order product picker rows (`orders/search-products`). */
export function useOrderProductSearch(q: string, page = 1, availability?: 'IN_STOCK' | 'OUT_OF_STOCK') {
  const { activeStoreId } = useStoreContext();
  return useQuery({
    queryKey: pickerKeys.orderProducts(q, page, activeStoreId),
    queryFn: () =>
      apiAction<{ rows: StockItemOption[]; total: number; page: number; pageCount: number }>('orders/search-products', {
        q,
        page,
        availability,
        storeId: activeStoreId ?? undefined,
      }),
    enabled: q.trim().length >= 1,
    retry: false,
  });
}

/** Availability map for the chosen stock items in the active store. */
export function usePickerAvailability(stockItemIds: string[], enabled = true) {
  const { activeStoreId } = useStoreContext();
  const idsKey = stockItemIds.join(',');
  return useQuery({
    queryKey: pickerKeys.availability(stockItemIds, activeStoreId),
    queryFn: () =>
      apiAction<Record<string, number>>('orders/picker-availability', {
        stockItemIds,
        storeId: activeStoreId ?? undefined,
      }),
    enabled: enabled && stockItemIds.length > 0 && Boolean(activeStoreId),
    retry: false,
    staleTime: 15_000,
    meta: { idsKey },
  });
}
