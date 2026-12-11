import { QueryClient } from '@tanstack/react-query';
import { ApiError } from '@/api/client';

/**
 * Server-state configuration.
 *
 * Short stale time keeps lists snappy without hammering the API; 4xx failures
 * are never retried (they are deterministic: validation, permission, state),
 * while network blips and 5xx get two retries with backoff.
 */
function shouldRetry(failureCount: number, error: unknown): boolean {
  if (failureCount >= 2) return false;
  if (error instanceof ApiError) {
    if (error.status === 0) return true; // network / timeout
    return error.status >= 500;
  }
  return false;
}

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      gcTime: 5 * 60_000,
      retry: shouldRetry,
      retryDelay: (attempt) => Math.min(1000 * 2 ** attempt, 8000),
      refetchOnWindowFocus: false,
      refetchOnReconnect: true,
    },
    mutations: {
      retry: false,
    },
  },
});
