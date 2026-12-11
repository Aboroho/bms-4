import { useQuery } from '@tanstack/react-query';
import { apiQuery } from '@/api/client';
import type { OverviewResponse } from '@/api/types';
import { useStoreContext } from '@/features/stores/api';

export const overviewKeys = {
  all: ['overview'] as const,
  detail: (storeId: string | null) => ['overview', storeId] as const,
};

export function useOverview() {
  const { activeStoreId, storeParams, stores, isAllStores } = useStoreContext();
  return useQuery({
    queryKey: overviewKeys.detail(activeStoreId),
    queryFn: () => apiQuery<OverviewResponse>('overview', storeParams),
    enabled: true,
    meta: { stores, isAllStores },
  });
}

export type ActivityFilters = {
  q?: string;
  module?: string;
  overrides?: boolean;
  page?: number;
  pageSize?: number;
};

export type ActivityRow = {
  id: string;
  actorName?: string | null;
  isSystem?: boolean;
  module: string;
  action: string;
  entityType: string;
  entityId?: string | null;
  entityRef?: string | null;
  reason?: string | null;
  createdAt: string;
};

export function useActivity(filters: ActivityFilters) {
  return useQuery({
    queryKey: ['activity', filters],
    queryFn: () =>
      apiQuery<{ rows: ActivityRow[]; total: number; page: number; pageSize: number }>('activity', {
        ...filters,
        overrides: filters.overrides ? '1' : undefined,
      }),
    placeholderData: (previous) => previous,
  });
}
