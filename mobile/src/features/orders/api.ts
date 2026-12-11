import { useMutation, useQuery, useQueryClient, type UseQueryOptions } from '@tanstack/react-query';
import { apiAction, apiQuery, type QueryParams } from '@/api/client';
import type {
  OrderDetail,
  OrdersResponse,
  ReturnsContext,
  StockShortage,
} from '@/api/types';
import { newIdempotencyKey } from '@/lib/id';
import { useStoreContext } from '@/features/stores/api';

export type OrderFilters = {
  q?: string;
  status?: string | string[];
  flag?: string;
  channel?: string;
  courierStatus?: string;
  settlement?: string;
  paymentStatus?: string;
  exchange?: string;
  from?: string;
  to?: string;
  page?: number;
  pageSize?: number;
};

export const orderKeys = {
  all: ['orders'] as const,
  list: (filters: OrderFilters, storeId: string | null) => ['orders', 'list', storeId, filters] as const,
  detail: (id: string) => ['orders', 'detail', id] as const,
  returnsContext: (id: string) => ['orders', 'returns-context', id] as const,
  shortages: (id: string) => ['orders', 'shortages', id] as const,
  exchangeDraft: (originalOrderId: string, selectionsJson: string) =>
    ['orders', 'exchange-draft', originalOrderId, selectionsJson] as const,
};

function paramsFrom(filters: OrderFilters): QueryParams {
  const params: QueryParams = { ...filters };
  if (Array.isArray(filters.status)) params.status = filters.status;
  return params;
}

export function useOrders(filters: OrderFilters, options?: Partial<UseQueryOptions<OrdersResponse>>) {
  const { activeStoreId, storeParams } = useStoreContext();
  return useQuery({
    queryKey: orderKeys.list(filters, activeStoreId),
    queryFn: () => apiQuery<OrdersResponse>('orders', { ...storeParams, ...paramsFrom(filters) }),
    placeholderData: (previous) => previous,
    ...options,
  });
}

export function useOrderDetail(id: string) {
  return useQuery({
    queryKey: orderKeys.detail(id),
    queryFn: () => apiQuery<OrderDetail>('orders', { id }),
    enabled: Boolean(id),
  });
}

export function useReturnsContext(orderId: string) {
  return useQuery({
    queryKey: orderKeys.returnsContext(orderId),
    queryFn: () => apiQuery<ReturnsContext>('orders/returns-context', { orderId }),
    enabled: Boolean(orderId),
  });
}

export function useStockShortages(orderId: string, enabled = false) {
  return useQuery({
    queryKey: orderKeys.shortages(orderId),
    queryFn: () => apiAction<StockShortage>('orders/stock-shortages', { orderId }),
    enabled: enabled && Boolean(orderId),
    retry: false,
  });
}

/** Exchange replacement-order draft for a set of original-line selections. */
export function useExchangeDraft(originalOrderId: string, selections: Array<{ orderLineId: string; quantity: number }>) {
  const selectionsJson = JSON.stringify(selections);
  return useQuery({
    queryKey: orderKeys.exchangeDraft(originalOrderId, selectionsJson),
    queryFn: () =>
      apiQuery<unknown>('orders/exchange-draft', { originalOrderId, selections: selectionsJson }),
    enabled: Boolean(originalOrderId) && selections.length > 0,
    retry: false,
  });
}

type InvalidateOrders = () => void;

function useOrderInvalidation(): InvalidateOrders {
  const queryClient = useQueryClient();
  return () => {
    queryClient.invalidateQueries({ queryKey: orderKeys.all });
    queryClient.invalidateQueries({ queryKey: ['overview'] });
    queryClient.invalidateQueries({ queryKey: ['returns'] });
    queryClient.invalidateQueries({ queryKey: ['inventory'] });
    queryClient.invalidateQueries({ queryKey: ['payments'] });
  };
}

/* ------------------------------------------------------------- mutations */

export function useChangeOrderStatus(orderId: string) {
  const invalidate = useOrderInvalidation();
  return useMutation({
    mutationFn: (input: { status: string; reason?: string | null; override?: boolean }) =>
      apiAction<{ status: string }>('orders/change-status', { orderId, ...input }),
    onSuccess: invalidate,
  });
}

export function useCancelOrder(orderId: string) {
  const invalidate = useOrderInvalidation();
  return useMutation({
    mutationFn: (reason: string) => apiAction('orders/cancel', { orderId, reason }),
    onSuccess: invalidate,
  });
}

export function useDeleteOrder(orderId: string) {
  const invalidate = useOrderInvalidation();
  return useMutation({
    mutationFn: (reason: string) => apiAction('orders/delete-cancelled', { orderId, reason }),
    onSuccess: invalidate,
  });
}

export function useCreateOrder() {
  const invalidate = useOrderInvalidation();
  return useMutation({
    mutationFn: (input: Record<string, unknown>) =>
      apiAction<{ id: string; code: string }>('orders/create', input),
    onSuccess: invalidate,
  });
}

export function useUpdateOrder(orderId: string) {
  const invalidate = useOrderInvalidation();
  return useMutation({
    mutationFn: (input: Record<string, unknown>) =>
      apiAction<{ id: string }>('orders/update', { orderId, ...input }),
    onSuccess: invalidate,
  });
}

export type LineChange = { orderLineId: string; quantity: number; status: string };

export function useChangeLineStatuses(orderId: string) {
  const invalidate = useOrderInvalidation();
  return useMutation({
    mutationFn: (input: {
      expectedVersion: number;
      reason: string;
      reasonKind?: string;
      changes: LineChange[];
    }) =>
      apiAction('orders/change-line-status', {
        orderId,
        idempotencyKey: newIdempotencyKey('line-status'),
        ...input,
      }),
    onSuccess: invalidate,
  });
}

export function useChangeLineAllocation(orderId: string) {
  const invalidate = useOrderInvalidation();
  return useMutation({
    mutationFn: (input: {
      orderLineId: string;
      expectedVersion: number;
      quantity: number;
      targetStatus: string;
      storeId?: string | null;
      reason?: string | null;
      note?: string | null;
    }) =>
      apiAction('orders/change-line-allocation', {
        orderId,
        idempotencyKey: newIdempotencyKey('alloc'),
        ...input,
      }),
    onSuccess: invalidate,
  });
}

export function useResolveDeliveryAttention(orderId: string) {
  const invalidate = useOrderInvalidation();
  return useMutation({
    mutationFn: (reason: string) => apiAction('orders/resolve-delivery-attention', { orderId, reason }),
    onSuccess: invalidate,
  });
}

export function useRecordCollected(orderId: string) {
  const invalidate = useOrderInvalidation();
  return useMutation({
    mutationFn: (input: { collectedAmount: string; note?: string | null }) =>
      apiAction('orders/record-collected', { orderId, ...input }),
    onSuccess: invalidate,
  });
}

export function useRefreshOrderVersion(orderId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => apiAction<{ version: number }>('orders/refresh-version', { orderId }),
    onSuccess: (data) => {
      queryClient.setQueryData<OrderDetail>(orderKeys.detail(orderId), (previous) =>
        previous ? { ...previous, version: data.version } : previous,
      );
    },
  });
}

/* --------------------------------------------------------------- courier */

export function useBookConsignment(orderId: string) {
  const invalidate = useOrderInvalidation();
  return useMutation({
    mutationFn: (input: {
      provider: string;
      recipientName: string;
      recipientPhone: string;
      recipientAddress: string;
      codAmount: string;
    }) => apiAction('courier/book-consignment', { orderId, ...input }),
    onSuccess: invalidate,
  });
}

export function useManualTracking(orderId: string) {
  const invalidate = useOrderInvalidation();
  return useMutation({
    mutationFn: (input: { trackingCode: string; consignmentId?: string | null; reason: string }) =>
      apiAction('courier/record-manual-tracking', { orderId, ...input }),
    onSuccess: invalidate,
  });
}

export function useCancelConsignment(orderId: string) {
  const invalidate = useOrderInvalidation();
  return useMutation({
    mutationFn: (reason: string) => apiAction('courier/cancel-consignment', { orderId, reason }),
    onSuccess: invalidate,
  });
}

export function useSyncCourierStatus(orderId: string) {
  const invalidate = useOrderInvalidation();
  return useMutation({
    mutationFn: () =>
      apiAction<{ status: string; rawStatus?: string; changed?: boolean; note?: string }>('courier/sync-status', { orderId }),
    onSuccess: invalidate,
  });
}

/* -------------------------------------------------- bulk (list screen) */

export function useBulkChangeStatus() {
  const invalidate = useOrderInvalidation();
  return useMutation({
    mutationFn: (input: { orderIds: string[]; target: string; reason?: string | null; override?: boolean }) =>
      apiAction('orders/bulk-change-status', input),
    onSuccess: invalidate,
  });
}

export function useBulkBookCourier() {
  const invalidate = useOrderInvalidation();
  return useMutation({
    mutationFn: (input: { orderIds: string[]; provider: string }) =>
      apiAction<{ updated: number; failed: number }>('orders/bulk-book-courier', input),
    onSuccess: invalidate,
  });
}
