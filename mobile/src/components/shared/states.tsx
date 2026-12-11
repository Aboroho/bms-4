import { RefreshControl, View } from 'react-native';
import { AlertCircle, Inbox, SearchX, WifiOff } from 'lucide-react-native';
import type { UseQueryResult } from '@tanstack/react-query';
import { ApiError } from '@/api/client';
import { Button, UText } from '@/components/ui/primitives';
import { Spinner } from '@/components/ui/overlays';

/** Full-height loading placeholder. */
export function LoadingState({ label = 'Loading…' }: { label?: string }) {
  return (
    <View className="flex-1 items-center justify-center gap-2 py-16">
      <Spinner />
      <UText variant="caption">{label}</UText>
    </View>
  );
}

/** Empty list state with optional call to action. */
export function EmptyState({
  title = 'Nothing here yet',
  message,
  icon,
  action,
}: {
  title?: string;
  message?: string;
  icon?: React.ReactNode;
  action?: React.ReactNode;
}) {
  return (
    <View className="items-center gap-2 py-14 px-8">
      <View className="h-14 w-14 rounded-full bg-muted items-center justify-center mb-1">
        {icon ?? <Inbox size={26} color="#98A2B3" />}
      </View>
      <UText variant="subtitle" className="text-center">
        {title}
      </UText>
      {message != null && (
        <UText variant="caption" className="text-center">
          {message}
        </UText>
      )}
      {action && <View className="mt-3">{action}</View>}
    </View>
  );
}

/** Error state derived from a failed query, with a retry button. */
export function ErrorState({
  error,
  onRetry,
  compact,
}: {
  error: unknown;
  onRetry?: () => void;
  compact?: boolean;
}) {
  const apiError = error instanceof ApiError ? error : null;
  const offline = apiError?.status === 0;
  const title = offline ? "You're offline" : apiError?.status === 403 ? 'Access denied' : 'Something went wrong';
  const message = apiError?.message ?? (error as Error)?.message ?? 'Please try again.';

  if (compact) {
    return (
      <View className="rounded-xl border border-border bg-card p-4 gap-2">
        <View className="flex-row items-center gap-2">
          {offline ? <WifiOff size={16} color="#D92D20" /> : <AlertCircle size={16} color="#D92D20" />}
          <UText className="font-semibold text-destructive">{title}</UText>
        </View>
        <UText variant="caption">{message}</UText>
        {onRetry && (
          <Button variant="outline" size="sm" onPress={onRetry} className="self-start mt-1">
            Retry
          </Button>
        )}
      </View>
    );
  }

  return (
    <View className="flex-1 items-center justify-center gap-2 py-16 px-8">
      <View className="h-14 w-14 rounded-full bg-[#FEF3F2] items-center justify-center mb-1">
        {offline ? <WifiOff size={26} color="#D92D20" /> : <AlertCircle size={26} color="#D92D20" />}
      </View>
      <UText variant="subtitle" className="text-center">
        {title}
      </UText>
      <UText variant="caption" className="text-center">
        {message}
      </UText>
      {onRetry && (
        <Button variant="outline" size="md" onPress={onRetry} className="mt-3">
          Try again
        </Button>
      )}
    </View>
  );
}

/** No-results state for filtered searches. */
export function NoResultsState({ onClear }: { onClear?: () => void }) {
  return (
    <EmptyState
      icon={<SearchX size={26} color="#98A2B3" />}
      title="No matches"
      message="Try a different search or clear the filters."
      action={
        onClear ? (
          <Button variant="outline" size="sm" onPress={onClear}>
            Clear filters
          </Button>
        ) : undefined
      }
    />
  );
}

/** Pull-to-refresh helper shared by list screens. */
export function useRefreshControl(query: UseQueryResult<unknown, unknown>) {
  return (
    <RefreshControl
      refreshing={query.isRefetching && !query.isLoading}
      onRefresh={() => {
        query.refetch().catch(() => undefined);
      }}
      tintColor="#1D4ED8"
    />
  );
}
