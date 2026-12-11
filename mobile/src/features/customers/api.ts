import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiAction, apiQuery } from '@/api/client';
import type { Paginated, CustomerListRow, CustomerDetail, CustomerPayload } from '@/api/types';

export type CustomerFilters = {
  q?: string;
  status?: string;
  page?: number;
  pageSize?: number;
};

export const customerKeys = {
  all: ['customers'] as const,
  list: (filters: CustomerFilters) => ['customers', 'list', filters] as const,
  detail: (id: string) => ['customers', 'detail', id] as const,
};

export function useCustomers(filters: CustomerFilters) {
  return useQuery({
    queryKey: customerKeys.list(filters),
    queryFn: () => apiQuery<Paginated<CustomerListRow>>('customers', filters),
    placeholderData: (previous) => previous,
  });
}

export function useCustomerDetail(id: string) {
  return useQuery({
    queryKey: customerKeys.detail(id),
    queryFn: () => apiQuery<CustomerDetail>('customers', { id }),
    enabled: Boolean(id),
  });
}

function useCustomerInvalidation() {
  const queryClient = useQueryClient();
  return () => {
    queryClient.invalidateQueries({ queryKey: customerKeys.all });
    queryClient.invalidateQueries({ queryKey: ['orders'] });
  };
}

export function useCreateCustomer() {
  const invalidate = useCustomerInvalidation();
  return useMutation({
    mutationFn: (customer: CustomerPayload) => apiAction<{ id: string; code: string }>('customers/create', customer),
    onSuccess: invalidate,
  });
}

export function useUpdateCustomer(customerId: string) {
  const invalidate = useCustomerInvalidation();
  return useMutation({
    mutationFn: (customer: CustomerPayload) =>
      apiAction<{ id: string }>('customers/update', { ...customer, id: customerId }),
    onSuccess: invalidate,
  });
}

export function useArchiveCustomer(customerId: string) {
  const invalidate = useCustomerInvalidation();
  return useMutation({
    mutationFn: (reason: string) => apiAction<{ id: string }>('customers/archive', { id: customerId, reason }),
    onSuccess: invalidate,
  });
}

export function useRestoreCustomer(customerId: string) {
  const invalidate = useCustomerInvalidation();
  return useMutation({
    mutationFn: () => apiAction<{ id: string }>('customers/restore', { id: customerId }),
    onSuccess: invalidate,
  });
}

export function useDeleteCustomer(customerId: string) {
  const invalidate = useCustomerInvalidation();
  return useMutation({
    mutationFn: (reason: string) => apiAction<{ id: string }>('customers/delete', { id: customerId, reason }),
    onSuccess: invalidate,
  });
}

/** Look up a customer's open orders before an archiving/deleting decision. */
export function usePendingOrdersByPhone(phone: string) {
  return useQuery({
    queryKey: ['customers', 'pending', phone],
    queryFn: () =>
      apiQuery<{ count: number; orders: Array<{ id: string; code: string; internalStatus: string }> }>(
        'customers/pending-orders-by-phone',
        { phone },
      ),
    enabled: phone.replace(/\D/g, '').length >= 11,
    retry: false,
  });
}
