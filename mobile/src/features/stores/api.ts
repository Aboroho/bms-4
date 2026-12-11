import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiQuery, type QueryParams } from '@/api/client';
import type { StoresResponse } from '@/api/types';
import { useAuth } from '@/store/auth';
import { useUi } from '@/store/ui';

export const storeKeys = {
  all: ['stores'] as const,
};

/**
 * Accessible stores plus the effective active store.
 *
 * The API resolves a default from the primary-store fallback for bearer
 * clients; the user's explicit switch (persisted client-side) narrows every
 * store-aware query via the `storeId`/`store` selector.
 */
export function useStoreContext() {
  const activeStoreId = useUi((s) => s.activeStoreId);
  const setActiveStore = useUi((s) => s.setActiveStore);
  const isAdmin = useAuth((s) => s.me?.role?.isAdministrator ?? false);
  const query = useQuery({
    queryKey: storeKeys.all,
    queryFn: () => apiQuery<StoresResponse>('stores'),
    staleTime: 60_000,
  });

  const stores = query.data?.stores ?? [];
  const defaultStoreId = query.data?.activeStoreId ?? null;
  const override = activeStoreId;
  const overrideValid =
    override === 'all'
      ? isAdmin
      : override != null && stores.some((store) => store.id === override);
  const effectiveStoreId = overrideValid && override !== null ? override : defaultStoreId;

  return {
    ...query,
    stores,
    isAllStores: effectiveStoreId === 'all',
    activeStoreId: effectiveStoreId,
    /** Params for queries that accept a `storeId` selector. */
    storeParams: effectiveStoreId ? { storeId: effectiveStoreId } : {},
    /** Params for queries that accept a `store` selector. */
    storeParam: effectiveStoreId ? { store: effectiveStoreId } : {},
    setActiveStore,
  };
}

/** Convenience: params object merging a store selector with extra filters. */
export function withStore(base: QueryParams, storeId: string | null, key: 'storeId' | 'store' = 'storeId'): QueryParams {
  return storeId ? { ...base, [key]: storeId } : base;
}

/** Invalidate every cached query (used after cross-module mutations). */
export function useGlobalInvalidation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async () => undefined,
    onSuccess: () => queryClient.invalidateQueries(),
  });
}
