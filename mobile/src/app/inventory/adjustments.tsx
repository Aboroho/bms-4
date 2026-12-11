import { useMemo, useState } from 'react';
import { FlatList, Pressable, RefreshControl, View } from 'react-native';
import { router } from 'expo-router';
import { formatDateTime } from '@/lib';
import { useAdjustments, useAdjustmentDetail } from '@/features/inventory/api';
import { useStoreContext } from '@/features/stores/api';
import { AppHeader, DetailRow, SectionCard } from '@/components/shared/layout';
import { Badge, Sheet, Spinner } from '@/components/ui/overlays';
import { Button, UText } from '@/components/ui/primitives';
import { ChipSelect, ListPagination, SearchBar } from '@/components/shared/controls';
import { EmptyState, ErrorState, LoadingState, NoResultsState } from '@/components/shared/states';

const BUCKETS = [
  { value: '', label: 'All buckets' },
  { value: 'SELLABLE', label: 'Sellable' },
  { value: 'PENDING_INSPECTION', label: 'Inspection' },
  { value: 'DAMAGED', label: 'Damaged' },
];

/** Adjustment history with detail sheet and store-scoped pagination. */
export default function AdjustmentsScreen() {
  const storeContext = useStoreContext();
  const [search, setSearch] = useState('');
  const [bucket, setBucket] = useState('');
  const [page, setPage] = useState(1);
  const [detailId, setDetailId] = useState<string | null>(null);

  const filters = useMemo(
    () => ({ q: search || undefined, bucket: bucket || undefined, page, pageSize: 25 }),
    [search, bucket, page],
  );
  const adjustments = useAdjustments(filters, storeContext.activeStoreId);
  const rows = adjustments.data?.rows ?? [];

  return (
    <View className="flex-1 bg-background">
      <AppHeader title="Adjustments" subtitle="Inventory correction history" />
      <View className="bg-card border-b border-border px-4 pb-3 gap-2.5">
        <SearchBar value={search} onChange={(value) => { setPage(1); setSearch(value); }} placeholder="Search code or reason…" />
        <ChipSelect options={BUCKETS} value={bucket || null} onChange={(value) => { setPage(1); setBucket((value as string) ?? ''); }} />
      </View>

      {adjustments.isLoading ? (
        <LoadingState label="Loading adjustments…" />
      ) : adjustments.isError ? (
        <ErrorState error={adjustments.error} onRetry={() => adjustments.refetch()} />
      ) : rows.length === 0 ? (
        search || bucket ? (
          <NoResultsState onClear={() => { setSearch(''); setBucket(''); setPage(1); }} />
        ) : (
          <EmptyState
            title="No adjustments"
            message="Stock corrections you create appear here."
            action={
              <Button onPress={() => router.push('/inventory/adjust')}>New adjustment</Button>
            }
          />
        )
      ) : (
        <FlatList
          data={rows}
          keyExtractor={(item) => item.id}
          contentContainerStyle={{ padding: 16, paddingBottom: 40 }}
          refreshControl={
            <RefreshControl
              refreshing={adjustments.isRefetching && !adjustments.isLoading}
              onRefresh={() => { adjustments.refetch().catch(() => undefined); }}
            />
          }
          renderItem={({ item }) => (
            <Pressable onPress={() => setDetailId(item.id)} className="mb-2.5 rounded-2xl border border-border bg-card p-3.5 gap-1.5 active:bg-muted">
              <View className="flex-row items-center justify-between gap-2">
                <UText className="font-bold" numberOfLines={1}>
                  {item.code}
                </UText>
                <Badge tone={item.direction >= 0 ? 'success' : 'danger'}>
                  {item.direction >= 0 ? '+' : '−'}
                  {item.quantity}
                </Badge>
              </View>
              <UText variant="caption" numberOfLines={1}>
                {item.stockItem?.sku ?? '—'} · {item.bucket?.replace('_', ' ') ?? ''} · {item.reasonKind?.replace('_', ' ') ?? ''}
              </UText>
              <UText variant="caption">
                {formatDateTime(item.createdAt)}
                {item.store?.name ? ` · ${item.store.name}` : ''}
                {item.actorName ? ` · ${item.actorName}` : ''}
              </UText>
            </Pressable>
          )}
          ListFooterComponent={
            <ListPagination page={adjustments.data?.page ?? 1} pageSize={adjustments.data?.pageSize ?? 25} total={adjustments.data?.total ?? 0} onChange={setPage} />
          }
        />
      )}

      <AdjustmentDetailSheet id={detailId} onClose={() => setDetailId(null)} />
    </View>
  );
}

function AdjustmentDetailSheet({ id, onClose }: { id: string | null; onClose: () => void }) {
  const query = useAdjustmentDetail(id ?? '');
  return (
    <Sheet open={id != null} onClose={onClose} title="Adjustment detail">
      {query.isLoading || !query.data ? (
        query.isError ? (
          <ErrorState error={query.error} onRetry={() => query.refetch()} compact />
        ) : (
          <Spinner />
        )
      ) : (
        <SectionCard>
          <View className="flex-row items-center justify-between">
            <UText className="font-bold">{query.data.code}</UText>
            <Badge tone={query.data.direction >= 0 ? 'success' : 'danger'}>
              {query.data.direction >= 0 ? '+' : '−'}
              {query.data.quantity}
            </Badge>
          </View>
          <DetailRow label="Bucket" value={String(query.data.bucket ?? '').replace('_', ' ')} />
          <DetailRow label="Reason kind" value={String(query.data.reasonKind ?? '').replace('_', ' ')} />
          <DetailRow label="Reason" value={query.data.reason ?? undefined} />
          <DetailRow label="Note" value={query.data.note ?? undefined} />
          <DetailRow label="Store" value={query.data.store?.name ?? undefined} />
          <DetailRow label="Item" value={query.data.stockItem?.sku ?? undefined} />
          <DetailRow label="Created" value={formatDateTime(query.data.createdAt)} />
          <DetailRow label="Actor" value={query.data.actorName ?? undefined} />
        </SectionCard>
      )}
    </Sheet>
  );
}
