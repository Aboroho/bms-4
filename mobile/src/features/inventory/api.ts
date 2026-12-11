import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiAction, apiQuery } from '@/api/client';
import type { AdjustmentDetail, AdjustmentRow, InventoryResponse, MovementRow, Paginated } from '@/api/types';
import { newIdempotencyKey } from '@/lib/id';

export type InventoryFilters = {
  q?: string;
  stockStatus?: string;
  categoryId?: string;
  brandId?: string;
  page?: number;
  pageSize?: number;
};

export const inventoryKeys = {
  all: ['inventory'] as const,
  list: (filters: InventoryFilters, storeId: string | null) => ['inventory', 'list', storeId, filters] as const,
  adjustments: (filters: Record<string, unknown>, storeId: string | null) => ['inventory', 'adjustments', storeId, filters] as const,
  adjustmentDetail: (id: string) => ['inventory', 'adjustment', id] as const,
  movements: (stockItemId: string, storeId: string, take: number) => ['inventory', 'movements', stockItemId, storeId, take] as const,
};

export function useInventory(filters: InventoryFilters, storeId: string | null) {
  return useQuery({
    queryKey: inventoryKeys.list(filters, storeId),
    queryFn: () => apiQuery<InventoryResponse>('inventory', { ...filters, store: storeId ?? undefined }),
    placeholderData: (previous) => previous,
  });
}

export function useAdjustments(filters: Record<string, unknown>, storeId: string | null) {
  return useQuery({
    queryKey: inventoryKeys.adjustments(filters, storeId),
    queryFn: () => apiQuery<Paginated<AdjustmentRow>>('inventory/adjustments', { ...filters, store: storeId ?? undefined }),
    placeholderData: (previous) => previous,
  });
}

export function useAdjustmentDetail(id: string) {
  return useQuery({
    queryKey: inventoryKeys.adjustmentDetail(id),
    queryFn: () => apiQuery<AdjustmentDetail>('inventory/adjustments', { id }),
    enabled: Boolean(id),
  });
}

export function useMovements(stockItemId: string, storeId: string, take = 30) {
  return useQuery({
    queryKey: inventoryKeys.movements(stockItemId, storeId, take),
    queryFn: () => apiQuery<MovementRow[]>('inventory/movements', { stockItemId, storeId, take }),
    enabled: Boolean(stockItemId && storeId),
  });
}

export function useCreateAdjustment() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      storeId: string;
      stockItemId: string;
      bucket: string;
      direction: 1 | -1;
      quantity: number;
      reasonKind: string;
      reason: string;
      note?: string | null;
      allowNegative?: boolean;
      overrideReason?: string | null;
    }) =>
      apiAction<{ id: string; code: string }>('inventory/adjustments/create', {
        idempotencyKey: newIdempotencyKey('adj'),
        ...input,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: inventoryKeys.all });
      queryClient.invalidateQueries({ queryKey: ['overview'] });
    },
  });
}
