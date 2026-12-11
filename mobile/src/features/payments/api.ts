import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiAction, apiQuery } from '@/api/client';
import type { CourierPaymentDetail, CourierPaymentRow, PaymentListResponse } from '@/api/types';
import { newIdempotencyKey } from '@/lib/id';

export type PaymentFilters = {
  q?: string;
  provider?: string;
  status?: string;
  matching?: string;
  quick?: string;
  page?: number;
  pageSize?: number;
};

export const paymentKeys = {
  all: ['payments'] as const,
  list: (filters: PaymentFilters) => ['payments', 'list', filters] as const,
  detail: (id: string) => ['payments', 'detail', id] as const,
  summary: ['payments', 'summary'] as const,
  matchable: (q: string) => ['payments', 'matchable', q] as const,
};

export function usePayments(filters: PaymentFilters) {
  return useQuery({
    queryKey: paymentKeys.list(filters),
    queryFn: () => apiQuery<PaymentListResponse>('payments', filters),
    placeholderData: (previous) => previous,
  });
}

export function usePaymentDetail(id: string) {
  return useQuery({
    queryKey: paymentKeys.detail(id),
    queryFn: () => apiQuery<CourierPaymentDetail>('payments', { id }),
    enabled: Boolean(id),
  });
}

export function usePaymentSummary() {
  return useQuery({
    queryKey: paymentKeys.summary,
    queryFn: () => apiQuery<{ matched: string; received: string }>('payments/summary'),
    staleTime: 60_000,
  });
}

export function useMatchableOrders(q: string) {
  return useQuery({
    queryKey: paymentKeys.matchable(q),
    queryFn: () =>
      apiQuery<
        Array<{
          id: string;
          code: string;
          customerName: string;
          customerPhone: string;
          customerCollectable: string;
          matchedAmount: string;
          openAmount: string;
          settlementStatus: string;
          courierStatus: string;
        }>
      >('payments/matchable-orders', { q, limit: 25 }),
    enabled: q.trim().length >= 2,
    retry: false,
  });
}

function usePaymentInvalidation() {
  const queryClient = useQueryClient();
  return () => {
    queryClient.invalidateQueries({ queryKey: paymentKeys.all });
    queryClient.invalidateQueries({ queryKey: ['orders'] });
    queryClient.invalidateQueries({ queryKey: ['overview'] });
  };
}

export function useRecordCourierPayment() {
  const invalidate = usePaymentInvalidation();
  return useMutation({
    mutationFn: (input: {
      provider: string;
      paymentId: string;
      paidAt?: string | null;
      amount: string;
      deliveryCharge?: string | null;
      codCharge?: string | null;
      otherCharge?: string | null;
      returnCharge?: string | null;
      note?: string | null;
    }) => apiAction<{ id: string }>('payments/record-courier-payment', { idempotencyKey: newIdempotencyKey('pay'), ...input }),
    onSuccess: invalidate,
  });
}

export function useAllocatePayment(paymentId: string) {
  const invalidate = usePaymentInvalidation();
  return useMutation({
    mutationFn: (input: { orderId: string; amount: string; note?: string | null }) =>
      apiAction<{ id: string }>('payments/allocate-to-order', { paymentId, ...input }),
    onSuccess: invalidate,
  });
}

export function useUnallocatePayment(paymentId: string) {
  const invalidate = usePaymentInvalidation();
  return useMutation({
    mutationFn: (input: { associationId: string; reason: string }) =>
      apiAction<{ id: string }>('payments/unallocate', { paymentId, ...input }),
    onSuccess: invalidate,
  });
}

export function useSyncProviderPayments() {
  const invalidate = usePaymentInvalidation();
  return useMutation({
    mutationFn: (provider: string) => apiAction<{ imported?: number }>('payments/sync-provider', { provider }),
    onSuccess: invalidate,
  });
}

export function useImportProviderPayment() {
  const invalidate = usePaymentInvalidation();
  return useMutation({
    mutationFn: (input: { provider: string; paymentId: string }) =>
      apiAction<{ id: string }>('payments/import-provider-payment', input),
    onSuccess: invalidate,
  });
}

export function useVerifyPayment(paymentId: string) {
  const invalidate = usePaymentInvalidation();
  return useMutation({
    mutationFn: () => apiAction<{ id: string }>('payments/verify-provider-payment', { paymentId }),
    onSuccess: invalidate,
  });
}

export function useMatchOrder(paymentId: string) {
  const invalidate = usePaymentInvalidation();
  return useMutation({
    mutationFn: (input: { orderId: string; unmatchedReference?: string | null; replaceAssociation?: boolean; reason?: string | null }) =>
      apiAction<{ id: string }>('payments/match-order', { paymentId, ...input }),
    onSuccess: invalidate,
  });
}

export function useAllocateDeduction(paymentId: string) {
  const invalidate = usePaymentInvalidation();
  return useMutation({
    mutationFn: (input: { orderId: string; amount: string; reason: string }) =>
      apiAction<{ id: string }>('payments/allocate-deduction', { paymentId, ...input }),
    onSuccess: invalidate,
  });
}
