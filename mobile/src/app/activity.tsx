import { useMemo, useState } from 'react';
import { RefreshControl, View } from 'react-native';
import { FlashList } from '@shopify/flash-list';
import { useActivity, type ActivityFilters } from '@/features/overview/api';
import { formatDateTime } from '@/lib';
import { ChipSelect, ListPagination, SearchBar } from '@/components/shared/controls';
import { EmptyState, ErrorState, LoadingState, NoResultsState } from '@/components/shared/states';
import { AppHeader } from '@/components/shared/layout';
import { Badge } from '@/components/ui/overlays';
import { UText } from '@/components/ui/primitives';

const MODULE_OPTIONS = [
  { value: '', label: 'All modules' },
  { value: 'orders', label: 'Orders' },
  { value: 'products', label: 'Products' },
  { value: 'inventory', label: 'Inventory' },
  { value: 'purchases', label: 'Purchases' },
  { value: 'customers', label: 'Customers' },
  { value: 'payments', label: 'Payments' },
  { value: 'returns', label: 'Returns' },
  { value: 'auth', label: 'Auth' },
  { value: 'settings', label: 'Settings' },
];

export default function ActivityScreen() {
  const [search, setSearch] = useState('');
  const [moduleFilter, setModuleFilter] = useState('');
  const [page, setPage] = useState(1);
  const filters: ActivityFilters = useMemo(
    () => ({ q: search || undefined, module: moduleFilter || undefined, page, pageSize: 25 }),
    [search, moduleFilter, page],
  );
  const activity = useActivity(filters);
  const rows = activity.data?.rows ?? [];

  return (
    <View className="flex-1 bg-background">
      <AppHeader title="Activity" subtitle="Audit trail" />
      <View className="bg-card border-b border-border px-4 pb-3 gap-2.5">
        <SearchBar value={search} onChange={(value) => { setPage(1); setSearch(value); }} placeholder="Search entity, actor…" />
        <ChipSelect options={MODULE_OPTIONS} value={moduleFilter || null} onChange={(value) => { setPage(1); setModuleFilter((value as string) ?? ''); }} />
      </View>

      {activity.isLoading ? (
        <LoadingState label="Loading activity…" />
      ) : activity.isError ? (
        <ErrorState error={activity.error} onRetry={() => activity.refetch()} />
      ) : rows.length === 0 ? (
        search || moduleFilter ? (
          <NoResultsState onClear={() => { setSearch(''); setModuleFilter(''); setPage(1); }} />
        ) : (
          <EmptyState title="No activity yet" message="Audit entries will appear as your team works." />
        )
      ) : (
        <FlashList
          data={rows}
          keyExtractor={(item) => item.id}
          contentContainerStyle={{ padding: 16 }}
          refreshControl={
            <RefreshControl
              refreshing={activity.isRefetching && !activity.isLoading}
              onRefresh={() => { activity.refetch().catch(() => undefined); }}
            />
          }
          renderItem={({ item }) => (
            <View className="mb-2.5 rounded-2xl border border-border bg-card p-3.5 gap-1">
              <View className="flex-row items-center justify-between gap-2">
                <UText className="font-semibold flex-1" numberOfLines={2}>
                  {item.entityRef ?? item.entityType}
                </UText>
                <Badge tone="neutral">{item.action}</Badge>
              </View>
              <UText variant="caption">
                {item.module} · {item.entityType}
                {item.actorName ? ` · ${item.actorName}` : item.isSystem ? ' · system' : ''}
                {item.reason ? ` · ${item.reason}` : ''}
              </UText>
              <UText variant="caption">{formatDateTime(item.createdAt)}</UText>
            </View>
          )}
          ListFooterComponent={
            <ListPagination page={activity.data?.page ?? 1} pageSize={activity.data?.pageSize ?? 25} total={activity.data?.total ?? 0} onChange={setPage} />
          }
        />
      )}
    </View>
  );
}
