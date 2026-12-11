import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiAction, apiQuery } from '@/api/client';
import type { Paginated, ProductDetail, ProductListRow } from '@/api/types';
import { newIdempotencyKey } from '@/lib/id';

export type ProductFilters = {
  q?: string;
  status?: string;
  type?: string;
  stock?: string;
  categoryId?: string;
  brandId?: string;
  page?: number;
  pageSize?: number;
};

export const productKeys = {
  all: ['products'] as const,
  list: (filters: ProductFilters, storeId: string | null) => ['products', 'list', storeId, filters] as const,
  detail: (id: string, storeId: string | null) => ['products', 'detail', id, storeId] as const,
};

export function useProducts(filters: ProductFilters, storeId: string | null) {
  return useQuery({
    queryKey: productKeys.list(filters, storeId),
    queryFn: () => apiQuery<Paginated<ProductListRow>>('products', { ...filters, storeId: storeId ?? undefined }),
    placeholderData: (previous) => previous,
  });
}

export function useProductDetail(id: string, storeId: string | null) {
  return useQuery({
    queryKey: productKeys.detail(id, storeId),
    queryFn: () => apiQuery<ProductDetail>('products', { id, store: storeId ?? undefined }),
    enabled: Boolean(id),
  });
}

export function useCreateProduct() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: Record<string, unknown>) =>
      apiAction<{ id: string }>('products/create', { idempotencyKey: newIdempotencyKey('prod'), ...input }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: productKeys.all });
      queryClient.invalidateQueries({ queryKey: ['inventory'] });
      queryClient.invalidateQueries({ queryKey: ['catalogue', 'options'] });
    },
  });
}

export function useUpdateProduct(productId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: Record<string, unknown>) =>
      apiAction<{ id: string }>('products/update', { productId, ...input }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: productKeys.all });
      queryClient.invalidateQueries({ queryKey: ['inventory'] });
      queryClient.invalidateQueries({ queryKey: ['catalogue', 'options'] });
    },
  });
}

export function useArchiveProduct(productId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (reason: string) => apiAction<{ id: string }>('products/archive', { productId, reason }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: productKeys.all }),
  });
}

export function useRestoreProduct(productId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => apiAction<{ id: string }>('products/restore', { productId }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: productKeys.all }),
  });
}

export function useSetProductCost(productId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { stockItemId?: string; cost: string; reason: string }) =>
      apiAction<{ id: string }>('products/set-cost', { productId, ...input }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: productKeys.all });
      queryClient.invalidateQueries({ queryKey: ['inventory'] });
    },
  });
}
