import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiAction, apiQuery } from '@/api/client';
import type { NotificationRow } from '@/api/types';

export const notificationKeys = {
  all: ['notifications'] as const,
  list: ['notifications', 'list'] as const,
};

export function useNotifications(limit = 50) {
  return useQuery({
    queryKey: [...notificationKeys.list, limit],
    queryFn: () => apiQuery<NotificationRow[]>('notifications', { limit }),
    refetchInterval: 60_000,
    staleTime: 30_000,
  });
}

function useInvalidate() {
  const queryClient = useQueryClient();
  return () => {
    queryClient.invalidateQueries({ queryKey: notificationKeys.all });
  };
}

export function useMarkRead() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (id: string) => apiAction<{ id: string }>('notifications/mark-read', { id }),
    onSuccess: invalidate,
  });
}

export function useMarkAllRead() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: () => apiAction<unknown>('notifications/mark-all-read', {}),
    onSuccess: invalidate,
  });
}
