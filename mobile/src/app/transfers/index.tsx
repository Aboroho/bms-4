import { useMemo, useState } from 'react';
import { Pressable, RefreshControl, View } from 'react-native';
import { FlashList } from '@shopify/flash-list';
import { router } from 'expo-router';
import { Plus } from 'lucide-react-native';
import { formatDateTime } from '@/lib';
import { can } from '@/lib/permissions';
import { useAuth } from '@/store/auth';
import { useTransfers, type TransferFilters } from '@/features/transfers/api';
import { useStoreContext } from '@/features/stores/api';
import { TRANSFER_STATUS_LABELS, statusTone } from '@/lib/status';
import { Badge, Sheet } from '@/components/ui/overlays';
import { Button, UText } from '@/components/ui/primitives';
import { ChipSelect, ListPagination, SearchBar, StatusBadge } from '@/components/shared/controls';
import { EmptyState, ErrorState, LoadingState, NoResultsState } from '@/components/shared/states';
import { AppHeader } from '@/components/shared/layout';

const STATUS_OPTIONS = [
  { value: '', label: 'All' },
  { value: 'DRAFT', label: 'Draft' },
  { value: 'IN_TRANSIT', label: 'In transit' },
  { value: 'RECEIVED', label: 'Received' },
  { value: 'CANCELLED', label: 'Cancelled' },
];

export default function TransfersScreen() {
  const me = useAuth((s) => s.me);
  const storeContext = useStoreContext();
  const canCreate = can(me, 'transfers.create');

  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [statusOpen, setStatusOpen] = useState(false);

  const filters: TransferFilters = useMemo(
    () => ({ q: search || undefined, status: status || undefined, page, pageSize: 20 }),
    [search, status, page],
  );
  const transfers = useTransfers(filters, storeContext.activeStoreId);
  const rows = transfers.data?.rows ?? [];
  const counts = (transfers.data?.statusCounts ?? {}) as Record<string, number>;

  return (
    <View className="flex-1 bg-background">
      <AppHeader
        title="Transfers"
        subtitle="Inter-store stock movement"
        right={
          <Pressable onPress={() => setStatusOpen(true)} hitSlop={8} className="px-3 py-2 rounded-xl bg-muted">
            <UText className="text-xs font-semibold text-primary">Status</UText>
          </Pressable>
        }
      />
      <View className="bg-card border-b border-border px-4 pb-3 gap-2.5">
        <SearchBar value={search} onChange={(value) => { setPage(1); setSearch(value); }} placeholder="Search code or note…" />
        <View className="flex-row flex-wrap gap-1.5">
          {STATUS_OPTIONS.slice(1).map((option) => (
            <Badge key={option.value} tone={status === option.value ? 'info' : 'neutral'}>
              {TRANSFER_STATUS_LABELS[option.value]}: {counts[option.value] ?? 0}
            </Badge>
          ))}
        </View>
      </View>

      {transfers.isLoading ? (
        <LoadingState label="Loading transfers…" />
      ) : transfers.isError ? (
        <ErrorState error={transfers.error} onRetry={() => transfers.refetch()} />
      ) : rows.length === 0 ? (
        search || status ? (
          <NoResultsState onClear={() => { setSearch(''); setStatus(''); setPage(1); }} />
        ) : (
          <EmptyState
            title="No transfers"
            message={canCreate ? 'Move stock between stores with a transfer.' : 'Transfers will appear here.'}
            action={canCreate ? <Button onPress={() => router.push('/transfers/new')}>New transfer</Button> : undefined}
          />
        )
      ) : (
        <FlashList
          data={rows}
          keyExtractor={(item) => item.id}
          contentContainerStyle={{ padding: 16, paddingBottom: 110 }}
          refreshControl={
            <RefreshControl
              refreshing={transfers.isRefetching && !transfers.isLoading}
              onRefresh={() => { transfers.refetch().catch(() => undefined); }}
            />
          }
          renderItem={({ item }) => (
            <Pressable
              onPress={() => router.push({ pathname: '/transfers/[id]', params: { id: item.id } })}
              className="mb-2.5 rounded-2xl border border-border bg-card p-3.5 gap-1.5 active:bg-muted"
            >
              <View className="flex-row items-center justify-between gap-2">
                <UText className="font-bold" numberOfLines={1}>
                  {item.code}
                </UText>
                <StatusBadge status={item.status} />
              </View>
              <UText variant="caption" numberOfLines={1}>
                {item.fromStore?.name} → {item.toStore?.name}
              </UText>
              <View className="flex-row items-center justify-between gap-2">
                <UText variant="caption">{formatDateTime(item.createdAt)}</UText>
                {item.lines && <UText variant="caption">{item.lines.length} line(s)</UText>}
              </View>
            </Pressable>
          )}
          ListFooterComponent={
            <ListPagination page={transfers.data?.page ?? 1} pageSize={transfers.data?.pageSize ?? 20} total={transfers.data?.total ?? 0} onChange={setPage} />
          }
        />
      )}

      {canCreate && (
        <View className="absolute bottom-5 right-5">
          <Pressable
            onPress={() => router.push('/transfers/new')}
            className="h-14 w-14 rounded-full bg-primary items-center justify-center active:opacity-85"
            accessibilityLabel="New transfer"
          >
            <Plus size={26} color="#FFFFFF" />
          </Pressable>
        </View>
      )}

      <Sheet open={statusOpen} onClose={() => setStatusOpen(false)} title="Filter by status">
        <View className="gap-2">
          <ChipSelect
            options={STATUS_OPTIONS}
            value={status || null}
            onChange={(value) => { setPage(1); setStatus((value as string) ?? ''); setStatusOpen(false); }}
          />
          <Button variant="outline" onPress={() => { setStatus(''); setPage(1); setStatusOpen(false); }}>
            Show all
          </Button>
        </View>
      </Sheet>
    </View>
  );
}
