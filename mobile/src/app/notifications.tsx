import { Pressable, RefreshControl, View } from 'react-native';
import { FlashList } from '@shopify/flash-list';
import { router } from 'expo-router';
import { Bell, BellOff, CheckCheck } from 'lucide-react-native';
import { useMarkAllRead, useMarkRead, useNotifications } from '@/features/notifications/api';
import { formatDateTime } from '@/lib';
import { EmptyState, ErrorState, LoadingState } from '@/components/shared/states';
import { AppHeader } from '@/components/shared/layout';
import { Button, UText } from '@/components/ui/primitives';
import { Badge } from '@/components/ui/overlays';

const SEVERITY_TONE: Record<string, 'info' | 'warning' | 'danger' | 'success' | 'neutral'> = {
  INFO: 'info',
  SUCCESS: 'success',
  WARNING: 'warning',
  ERROR: 'danger',
  CRITICAL: 'danger',
};

export default function NotificationsScreen() {
  const notifications = useNotifications();
  const markRead = useMarkRead();
  const markAll = useMarkAllRead();
  const rows = notifications.data ?? [];

  const unread = rows.filter((row) => !row.isRead).length;

  const open = (item: (typeof rows)[number]) => {
    if (!item.isRead) markRead.mutate(item.id);
    // In-app links only — external targets are ignored.
    if (item.link && item.link.startsWith('/')) router.push(item.link as never);
  };

  return (
    <View className="flex-1 bg-background">
      <AppHeader
        title="Notifications"
        subtitle={unread > 0 ? `${unread} unread` : 'All caught up'}
        right={
          unread > 0 ? (
            <Pressable
              onPress={() => markAll.mutate()}
              hitSlop={8}
              className="flex-row items-center gap-1 px-3 py-2 rounded-xl bg-muted"
            >
              <CheckCheck size={14} color="#1D4ED8" />
              <UText className="text-xs font-semibold text-primary">Read all</UText>
            </Pressable>
          ) : undefined
        }
      />

      {notifications.isLoading ? (
        <LoadingState label="Loading notifications…" />
      ) : notifications.isError ? (
        <ErrorState error={notifications.error} onRetry={() => notifications.refetch()} />
      ) : rows.length === 0 ? (
        <EmptyState
          title="No notifications"
          message="Operational alerts and permission-scoped updates will land here."
          icon={<BellOff size={28} color="#98A2B3" />}
        />
      ) : (
        <FlashList
          data={rows}
          keyExtractor={(item) => item.id}
          contentContainerStyle={{ padding: 16 }}
          refreshControl={
            <RefreshControl
              refreshing={notifications.isRefetching && !notifications.isLoading}
              onRefresh={() => { notifications.refetch().catch(() => undefined); }}
            />
          }
          renderItem={({ item }) => {
            const isUnread = !item.isRead;
            return (
              <Pressable
                onPress={() => open(item)}
                className={`mb-2.5 rounded-2xl border p-3.5 gap-1 active:bg-muted ${
                  isUnread ? 'border-primary/40 bg-primary/5' : 'border-border bg-card'
                }`}
              >
                <View className="flex-row items-center justify-between gap-2">
                  <View className="flex-row items-center gap-2 flex-1">
                    <Bell size={15} color={isUnread ? '#1D4ED8' : '#98A2B3'} />
                    <UText className="font-semibold flex-1" numberOfLines={2}>
                      {item.title}
                    </UText>
                  </View>
                  <Badge tone={SEVERITY_TONE[item.severity] ?? 'neutral'}>{item.severity}</Badge>
                </View>
                <UText variant="caption" numberOfLines={3}>
                  {item.body}
                </UText>
                <View className="flex-row items-center justify-between gap-2">
                  <UText variant="caption">{formatDateTime(item.createdAt)}</UText>
                  {isUnread && <UText variant="caption" className="text-primary font-semibold">Unread</UText>}
                </View>
              </Pressable>
            );
          }}
          ListFooterComponent={
            <Button variant="outline" onPress={() => router.push('/activity')}>
              View audit activity
            </Button>
          }
        />
      )}
    </View>
  );
}
