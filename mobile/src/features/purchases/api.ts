import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiAction, apiQuery } from '@/api/client';
import type { Paginated, PurchaseDetail, PurchaseListRow, PurchaseOptions } from '@/api/types';
import { newIdempotencyKey } from '@/lib/id';

export type PurchaseFilters = {
  q?: string;
  status?: string;
  supplierId?: string;
  page?: number;
  pageSize?: number;
};

export const purchaseKeys = {
  all: ['purchases'] as const,
  list: (filters: PurchaseFilters, storeId: string | null) => ['purchases', 'list', storeId, filters] as const,
  detail: (id: string) => ['purchases', 'detail', id] as const,
  options: (storeId: string | null) => ['purchases', 'options', storeId] as const,
};

export function usePurchases(filters: PurchaseFilters, storeId: string | null) {
  return useQuery({
    queryKey: purchaseKeys.list(filters, storeId),
    queryFn: () => apiQuery<Paginated<PurchaseListRow>>('purchases', { ...filters, storeId: storeId ?? undefined }),
    placeholderData: (previous) => previous,
  });
}

export function usePurchaseDetail(id: string) {
  return useQuery({
    queryKey: purchaseKeys.detail(id),
    queryFn: () => apiQuery<PurchaseDetail>('purchases', { id }),
    enabled: Boolean(id),
  });
}

export function usePurchaseOptions(storeId: string | null) {
  return useQuery({
    queryKey: purchaseKeys.options(storeId),
    queryFn: () => apiQuery<PurchaseOptions>('purchases/options', { storeId: storeId ?? undefined }),
    staleTime: 60_000,
  });
}

function usePurchaseInvalidation() {
  const queryClient = useQueryClient();
  return () => {
    queryClient.invalidateQueries({ queryKey: purchaseKeys.all });
    queryClient.invalidateQueries({ queryKey: ['inventory'] });
    queryClient.invalidateQueries({ queryKey: ['overview'] });
    queryClient.invalidateQueries({ queryKey: ['products'] });
  };
}

export function useCreatePurchase() {
  const invalidate = usePurchaseInvalidation();
  return useMutation({
    mutationFn: (input: Record<string, unknown>) =>
      apiAction<{ id: string; code: string }>('purchases/create', { idempotencyKey: newIdempotencyKey('po'), ...input }),
    onSuccess: invalidate,
  });
}

export function useUpdatePurchase(purchaseId: string) {
  const invalidate = usePurchaseInvalidation();
  return useMutation({
    mutationFn: (input: Record<string, unknown>) =>
      apiAction<{ id: string }>('purchases/update', { purchaseId, ...input }),
    onSuccess: invalidate,
  });
}

export function useReceivePurchase(purchaseId: string) {
  const invalidate = usePurchaseInvalidation();
  return useMutation({
    mutationFn: (input: {
      receivedAt: string;
      note?: string | null;
      lines: Array<{ purchaseLineId: string; quantity: number; actualUnitCost: string }>;
      overReceiptReason?: string | null;
    }) =>
      apiAction<{ receiptId: string; code: string; overReceived: boolean }>('purchases/receive', {
        purchaseId,
        idempotencyKey: newIdempotencyKey('rcv'),
        ...input,
      }),
    onSuccess: invalidate,
  });
}

export function useCancelPurchase(purchaseId: string) {
  const invalidate = usePurchaseInvalidation();
  return useMutation({
    mutationFn: (reason: string) => apiAction<{ id: string }>('purchases/cancel', { purchaseId, reason }),
    onSuccess: invalidate,
  });
}
