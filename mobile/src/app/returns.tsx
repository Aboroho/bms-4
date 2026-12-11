import { useMemo, useState } from 'react';
import { Pressable, RefreshControl, View } from 'react-native';
import { FlashList } from '@shopify/flash-list';
import { router } from 'expo-router';
import { useReturnsList } from '@/features/returns/api';
import { RETURN_STATUS_LABELS, statusTone } from '@/lib/status';
import { formatDateTime } from '@/lib';
import { ChipSelect, SearchBar, StatusBadge } from '@/components/shared/controls';
import { EmptyState, ErrorState, LoadingState, NoResultsState } from '@/components/shared/states';
import { AppHeader } from '@/components/shared/layout';
import { Button, UText } from '@/components/ui/primitives';
import { Badge } from '@/components/ui/overlays';

const STATUS_OPTIONS = [
  { value: 'ALL', label: 'All' },
  { value: 'RETURN_PROCESSING', label: 'Processing' },
  { value: 'PENDING_INSPECTION', label: 'Pending inspection' },
  { value: 'PARTIALLY_INSPECTED', label: 'Partial inspection' },
  { value: 'INSPECTED', label: 'Inspected' },
  { value: 'RECEIVED', label: 'Received' },
  { value: 'RESTOCKED', label: 'Restocked' },
  { value: 'DAMAGED', label: 'Damaged' },
];

export default function ReturnsScreen() {
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('ALL');
  const returns = useReturnsList(status, search);
  const rows = Array.isArray(returns.data) ? returns.data : [];

  return (
    <View className="flex-1 bg-background">
      <AppHeader title="Returns" subtitle="Return entries across all orders" />
      <View className="bg-card border-b border-border px-4 pb-3 gap-2.5">
        <SearchBar value={search} onChange={setSearch} placeholder="Search return or order code…" />
        <ChipSelect options={STATUS_OPTIONS} value={status} onChange={(value) => setStatus((value as string) ?? 'ALL')} />
      </View>

      {returns.isLoading ? (
        <LoadingState label="Loading returns…" />
      ) : returns.isError ? (
        <ErrorState error={returns.error} onRetry={() => returns.refetch()} />
      ) : rows.length === 0 ? (
        search || status !== 'ALL' ? (
          <NoResultsState onClear={() => { setSearch(''); setStatus('ALL'); }} />
        ) : (
          <EmptyState
            title="No returns"
            message="Start a return from an order's Returns tab when goods come back."
            action={<Button onPress={() => router.push('/orders')}>Go to orders</Button>}
          />
        )
      ) : (
        <FlashList
          data={rows}
          keyExtractor={(item) => item.id}
          contentContainerStyle={{ padding: 16 }}
          refreshControl={
            <RefreshControl
              refreshing={returns.isRefetching && !returns.isLoading}
              onRefresh={() => { returns.refetch().catch(() => undefined); }}
            />
          }
          renderItem={({ item }) => (
            <Pressable
              onPress={() => router.push({ pathname: '/orders/[id]', params: { id: item.order?.id ?? '', tab: 'returns' } })}
              className="mb-2.5 rounded-2xl border border-border bg-card p-3.5 gap-1.5 active:bg-muted"
            >
              <View className="flex-row items-center justify-between gap-2">
                <UText className="font-bold">{item.code}</UText>
                <StatusBadge status={item.status} />
              </View>
              <UText variant="caption" numberOfLines={1}>
                {item.order?.code} · {item.order?.customerName ?? '—'}
              </UText>
              <UText variant="caption" numberOfLines={1}>
                {item.orderLine?.productTitle ?? 'Item'}
                {item.orderLine?.variantLabel ? ` · ${item.orderLine.variantLabel}` : ''} · {item.orderLine?.sku ?? ''}
              </UText>
              <View className="flex-row items-center justify-between gap-2">
                <UText variant="caption">
                  {item.receivedQuantity ?? 0}/{item.quantity} received · {formatDateTime(item.createdAt)}
                </UText>
                <Badge tone={statusTone(item.status)}>{RETURN_STATUS_LABELS[item.status] ?? item.status}</Badge>
              </View>
            </Pressable>
          )}
        />
      )}
    </View>
  );
}
