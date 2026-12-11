import { useMemo, useState } from 'react';
import { Pressable, RefreshControl, View } from 'react-native';
import { FlashList } from '@shopify/flash-list';
import { router } from 'expo-router';
import { Plus } from 'lucide-react-native';
import { formatDate, formatMoney } from '@/lib';
import { can } from '@/lib/permissions';
import { useAuth } from '@/store/auth';
import { usePurchases, type PurchaseFilters } from '@/features/purchases/api';
import { useStoreContext } from '@/features/stores/api';
import { ChipSelect, ListPagination, SearchBar, StatusBadge } from '@/components/shared/controls';
import { EmptyState, ErrorState, LoadingState, NoResultsState } from '@/components/shared/states';
import { AppHeader } from '@/components/shared/layout';
import { Sheet } from '@/components/ui/overlays';
import { Button, UText } from '@/components/ui/primitives';

const STATUS_OPTIONS = [
  { value: '', label: 'All' },
  { value: 'PENDING', label: 'Pending' },
  { value: 'PARTIALLY_RECEIVED', label: 'Partial' },
  { value: 'RECEIVED', label: 'Received' },
  { value: 'CANCELLED', label: 'Cancelled' },
];

export default function PurchasesScreen() {
  const me = useAuth((s) => s.me);
  const storeContext = useStoreContext();
  const canCreate = can(me, 'purchases.create');

  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [statusOpen, setStatusOpen] = useState(false);

  const filters: PurchaseFilters = useMemo(
    () => ({ q: search || undefined, status: status || undefined, page, pageSize: 20 }),
    [search, status, page],
  );
  const purchases = usePurchases(filters, storeContext.activeStoreId);
  const rows = purchases.data?.rows ?? [];

  return (
    <View className="flex-1 bg-background">
      <AppHeader
        title="Purchases"
        subtitle="Supplier receipts & stock-in"
        right={
          <Pressable onPress={() => setStatusOpen(true)} hitSlop={8} className="px-3 py-2 rounded-xl bg-muted">
            <UText className="text-xs font-semibold text-primary">Status</UText>
          </Pressable>
        }
      />
      <View className="bg-card border-b border-border px-4 pb-3">
        <SearchBar value={search} onChange={(value) => { setPage(1); setSearch(value); }} placeholder="Search code or supplier…" />
      </View>

      {purchases.isLoading ? (
        <LoadingState label="Loading purchases…" />
      ) : purchases.isError ? (
        <ErrorState error={purchases.error} onRetry={() => purchases.refetch()} />
      ) : rows.length === 0 ? (
        search || status ? (
          <NoResultsState onClear={() => { setSearch(''); setStatus(''); setPage(1); }} />
        ) : (
          <EmptyState
            title="No purchases"
            message={canCreate ? 'Record a supplier purchase to receive stock.' : 'Purchases will appear here.'}
            action={canCreate ? <Button onPress={() => router.push('/purchases/new')}>New purchase</Button> : undefined}
          />
        )
      ) : (
        <FlashList
          data={rows}
          keyExtractor={(item) => item.id}
          contentContainerStyle={{ padding: 16, paddingBottom: 110 }}
          refreshControl={
            <RefreshControl
              refreshing={purchases.isRefetching && !purchases.isLoading}
              onRefresh={() => { purchases.refetch().catch(() => undefined); }}
            />
          }
          renderItem={({ item }) => (
            <Pressable
              onPress={() => router.push({ pathname: '/purchases/[id]', params: { id: item.id } })}
              className="mb-2.5 rounded-2xl border border-border bg-card p-3.5 gap-1.5 active:bg-muted"
            >
              <View className="flex-row items-center justify-between gap-2">
                <UText className="font-bold" numberOfLines={1}>
                  {item.code}
                </UText>
                <StatusBadge status={item.status} />
              </View>
              <UText variant="caption" numberOfLines={1}>
                {item.supplierName || 'No supplier'} · {formatDate(item.purchaseDate)}
              </UText>
              <View className="flex-row items-center justify-between gap-2">
                <UText variant="caption">{item.store?.name}</UText>
                {item.declaredTotal != null && <UText className="text-xs font-semibold">{formatMoney(item.declaredTotal)}</UText>}
              </View>
            </Pressable>
          )}
          ListFooterComponent={
            <ListPagination page={purchases.data?.page ?? 1} pageSize={purchases.data?.pageSize ?? 20} total={purchases.data?.total ?? 0} onChange={setPage} />
          }
        />
      )}

      {canCreate && (
        <View className="absolute bottom-5 right-5">
          <Pressable
            onPress={() => router.push('/purchases/new')}
            className="h-14 w-14 rounded-full bg-primary items-center justify-center active:opacity-85"
            accessibilityLabel="New purchase"
          >
            <Plus size={26} color="#FFFFFF" />
          </Pressable>
        </View>
      )}

      <Sheet open={statusOpen} onClose={() => setStatusOpen(false)} title="Filter by status">
        <ChipSelect
          options={STATUS_OPTIONS}
          value={status || null}
          onChange={(value) => { setPage(1); setStatus((value as string) ?? ''); setStatusOpen(false); }}
        />
      </Sheet>
    </View>
  );
}
