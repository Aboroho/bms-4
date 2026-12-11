import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiAction, apiQuery } from '@/api/client';
import type { Paginated, SupplierListRow, SupplierDetail, SupplierPayload } from '@/api/types';

export type SupplierFilters = { q?: string; status?: string };

export const supplierKeys = {
  all: ['suppliers'] as const,
  list: (filters: SupplierFilters) => ['suppliers', 'list', filters] as const,
  detail: (id: string) => ['suppliers', 'detail', id] as const,
};

export function useSuppliers(filters: SupplierFilters) {
  return useQuery({
    queryKey: supplierKeys.list(filters),
    queryFn: () => apiQuery<Paginated<SupplierListRow>>('suppliers', filters),
    placeholderData: (previous) => previous,
  });
}

export function useSupplierDetail(id: string) {
  return useQuery({
    queryKey: supplierKeys.detail(id),
    queryFn: () => apiQuery<SupplierDetail>('suppliers', { id }),
    enabled: Boolean(id),
  });
}

function useSupplierInvalidation() {
  const queryClient = useQueryClient();
  return () => {
    queryClient.invalidateQueries({ queryKey: supplierKeys.all });
    queryClient.invalidateQueries({ queryKey: ['purchases'] });
    queryClient.invalidateQueries({ queryKey: ['purchase-options'] });
  };
}

export function useCreateSupplier() {
  const invalidate = useSupplierInvalidation();
  return useMutation({
    mutationFn: (supplier: SupplierPayload) => apiAction<{ id: string }>('suppliers/create', supplier),
    onSuccess: invalidate,
  });
}

export function useUpdateSupplier(supplierId: string) {
  const invalidate = useSupplierInvalidation();
  return useMutation({
    mutationFn: (supplier: SupplierPayload) => apiAction<{ id: string }>('suppliers/update', { ...supplier, id: supplierId }),
    onSuccess: invalidate,
  });
}

export function useToggleSupplier(supplierId: string) {
  const invalidate = useSupplierInvalidation();
  return useMutation({
    mutationFn: (isActive: boolean) => apiAction<{ id: string }>('suppliers/toggle-active', { id: supplierId, isActive }),
    onSuccess: invalidate,
  });
}

export function useDeleteSupplier(supplierId: string) {
  const invalidate = useSupplierInvalidation();
  return useMutation({
    mutationFn: () => apiAction<{ id: string }>('suppliers/delete', { id: supplierId }),
    onSuccess: invalidate,
  });
}
