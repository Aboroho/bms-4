import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiAction, apiQuery } from '@/api/client';
import type { TransferDetail, TransferOptions, TransferStatus, Paginated } from '@/api/types';
import type { TransferListRow } from '@/api/types';
import { newIdempotencyKey } from '@/lib/id';

export type TransferFilters = {
  status?: string;
  q?: string;
  page?: number;
  pageSize?: number;
};

export const transferKeys = {
  all: ['transfers'] as const,
  list: (filters: TransferFilters, storeId: string | null) => ['transfers', 'list', storeId, filters] as const,
  detail: (id: string) => ['transfers', 'detail', id] as const,
  options: (storeId: string | null) => ['transfers', 'options', storeId] as const,
  availability: (storeId: string, ids: string[]) => ['transfers', 'availability', storeId, ids.join(',')] as const,
};

type TransfersListResponse = Paginated<TransferListRow> & { statusCounts: Record<TransferStatus, number> & Record<string, number> };

export function useTransfers(filters: TransferFilters, storeId: string | null) {
  return useQuery({
    queryKey: transferKeys.list(filters, storeId),
    queryFn: () => apiQuery<TransfersListResponse>('transfers', { ...filters, storeId: storeId ?? undefined }),
    placeholderData: (previous) => previous,
  });
}

export function useTransferDetail(id: string) {
  return useQuery({
    queryKey: transferKeys.detail(id),
    queryFn: () => apiQuery<TransferDetail>('transfers', { id }),
    enabled: Boolean(id),
  });
}

export function useTransferOptions(storeId: string | null) {
  return useQuery({
    queryKey: transferKeys.options(storeId),
    queryFn: () => apiQuery<TransferOptions>('transfers/options', { storeId: storeId ?? undefined }),
    staleTime: 60_000,
  });
}

/** Sending-store availability for the chosen stock items (max 200 ids). */
export function useTransferAvailability(fromStoreId: string | null, stockItemIds: string[]) {
  const idsKey = stockItemIds.join(',');
  return useQuery({
    queryKey: transferKeys.availability(fromStoreId ?? '', stockItemIds),
    queryFn: () =>
      apiQuery<Array<{ stockItemId: string; sku?: string; onHand?: number; reserved?: number; available?: number }>>(
        'transfers/availability',
        { storeId: fromStoreId ?? '', stockItemId: stockItemIds },
      ),
    enabled: Boolean(fromStoreId) && stockItemIds.length > 0,
    retry: false,
    meta: { idsKey },
  });
}

function useTransferInvalidation() {
  const queryClient = useQueryClient();
  return () => {
    queryClient.invalidateQueries({ queryKey: transferKeys.all });
    queryClient.invalidateQueries({ queryKey: ['inventory'] });
    queryClient.invalidateQueries({ queryKey: ['overview'] });
  };
}

export function useCreateTransfer() {
  const invalidate = useTransferInvalidation();
  return useMutation({
    mutationFn: (input: { fromStoreId: string; toStoreId: string; lines: Array<{ stockItemId: string; quantity: number }>; note?: string | null }) =>
      apiAction<{ id: string; code: string }>('inventory/transfers/create', { idempotencyKey: newIdempotencyKey('tr'), ...input }),
    onSuccess: invalidate,
  });
}

export function useUpdateTransfer(transferId: string) {
  const invalidate = useTransferInvalidation();
  return useMutation({
    mutationFn: (input: { expectedVersion: number; fromStoreId: string; toStoreId: string; lines: Array<{ stockItemId: string; quantity: number }>; note?: string | null }) =>
      apiAction<{ id: string }>('inventory/transfers/update', { transferId, ...input }),
    onSuccess: invalidate,
  });
}

export function useSendTransfer(transferId: string) {
  const invalidate = useTransferInvalidation();
  return useMutation({
    mutationFn: (input: { expectedVersion: number; sendNote?: string | null }) =>
      apiAction<{ id: string }>('inventory/transfers/send', { transferId, ...input }),
    onSuccess: invalidate,
  });
}

export function useReceiveTransfer(transferId: string) {
  const invalidate = useTransferInvalidation();
  return useMutation({
    mutationFn: (input: {
      expectedVersion: number;
      receiveNote?: string | null;
      lines?: Array<{ lineId: string; receivedQuantity: number }> | null;
    }) => apiAction<{ id: string }>('inventory/transfers/receive', { transferId, ...input }),
    onSuccess: invalidate,
  });
}

export function useCancelTransfer(transferId: string) {
  const invalidate = useTransferInvalidation();
  return useMutation({
    mutationFn: (input: { expectedVersion: number; reason: string }) =>
      apiAction<{ id: string }>('inventory/transfers/cancel', { transferId, ...input }),
    onSuccess: invalidate,
  });
}
