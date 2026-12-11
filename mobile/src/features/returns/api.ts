import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiAction, apiQuery } from '@/api/client';
import type { ReturnRow } from '@/api/types';
import { newIdempotencyKey } from '@/lib/id';
import { orderKeys } from '@/features/orders/api';

export const returnKeys = {
  all: ['returns'] as const,
  list: (status: string, q: string) => ['returns', 'list', status, q] as const,
};

export function useReturnsList(status: string, q: string) {
  return useQuery({
    queryKey: returnKeys.list(status, q),
    queryFn: () => apiQuery<ReturnRow[]>('returns', { status: status || undefined, q: q || undefined }),
    enabled: true,
  });
}

function useInvalidation() {
  const queryClient = useQueryClient();
  return () => {
    queryClient.invalidateQueries({ queryKey: orderKeys.all });
    queryClient.invalidateQueries({ queryKey: returnKeys.all });
    queryClient.invalidateQueries({ queryKey: ['overview'] });
    queryClient.invalidateQueries({ queryKey: ['inventory'] });
    queryClient.invalidateQueries({ queryKey: ['payments'] });
  };
}

export function useRecordRefund(orderId: string) {
  const invalidate = useInvalidation();
  return useMutation({
    mutationFn: (input: {
      amount: string;
      method: string;
      reasonKind: string;
      refundDate?: string | null;
      note?: string | null;
      orderLineId?: string | null;
      overrideReason?: string | null;
    }) =>
      apiAction<{ id: string; code: string; amount: string; refundedTotal: string }>('returns/record-refund', {
        orderId,
        idempotencyKey: newIdempotencyKey('refund'),
        ...input,
      }),
    onSuccess: invalidate,
  });
}

export function useReceiveReturn() {
  const invalidate = useInvalidation();
  return useMutation({
    mutationFn: (input: {
      storeId: string;
      receipts: Array<{ returnEntryId: string; quantity: number; disposition: 'RESTOCKED' | 'DAMAGED' }>;
      note?: string | null;
      receivedDate?: string | null;
    }) =>
      apiAction<{ orderId: string; units: number; storeName: string }>('returns/receive-return', {
        idempotencyKey: newIdempotencyKey('ret-rcv'),
        ...input,
      }),
    onSuccess: invalidate,
  });
}

export function useReceiveExchangeGoods() {
  const invalidate = useInvalidation();
  return useMutation({
    mutationFn: (input: {
      storeId: string;
      receipts: Array<{ exchangeLinkId: string; quantity: number; disposition: 'RESTOCKED' | 'DAMAGED' }>;
      note?: string | null;
      receivedDate?: string | null;
    }) =>
      apiAction<{ orderId: string; relatedOrderIds: string[]; units: number; storeName: string }>(
        'returns/receive-exchange-goods',
        { idempotencyKey: newIdempotencyKey('ex-rcv'), ...input },
      ),
    onSuccess: invalidate,
  });
}

export function useCreateExchangeOrder() {
  const invalidate = useInvalidation();
  return useMutation({
    mutationFn: (input: Record<string, unknown>) =>
      apiAction<{ orderId: string; code: string; collectable: string; originalOrderId: string; originalOrderCode: string }>(
        'returns/create-exchange-order',
        { idempotencyKey: newIdempotencyKey('exchange'), ...input },
      ),
    onSuccess: invalidate,
  });
}

export function useCancelExchangeLink(orderId: string) {
  const invalidate = useInvalidation();
  return useMutation({
    mutationFn: (input: { exchangeLinkId: string; reason: string }) =>
      apiAction('returns/cancel-exchange-link', input),
    onSuccess: invalidate,
  });
}

export function useCancelExchangeOrder() {
  const invalidate = useInvalidation();
  return useMutation({
    mutationFn: (input: { exchangeOrderId: string; reason: string }) =>
      apiAction<{ orderId: string; restored: boolean; refundCreated: boolean; originalOrderId: string }>(
        'returns/cancel-exchange-order',
        input,
      ),
    onSuccess: invalidate,
  });
}
