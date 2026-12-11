import { useMemo, useState } from 'react';
import { Pressable, RefreshControl, View } from 'react-native';
import { FlashList } from '@shopify/flash-list';
import { router } from 'expo-router';
import { Plus } from 'lucide-react-native';
import { formatDate } from '@/lib';
import { can } from '@/lib/permissions';
import { useAuth } from '@/store/auth';
import { useSuppliers, type SupplierFilters } from '@/features/suppliers/api';
import { ChipSelect, ListPagination, SearchBar } from '@/components/shared/controls';
import { EmptyState, ErrorState, LoadingState, NoResultsState } from '@/components/shared/states';
import { AppHeader } from '@/components/shared/layout';
import { Sheet } from '@/components/ui/overlays';
import { Button, UText } from '@/components/ui/primitives';

const STATUS_OPTIONS = [
  { value: '', label: 'All' },
  { value: 'ACTIVE', label: 'Active' },
  { value: 'ARCHIVED', label: 'Archived' },
];

export default function SuppliersScreen() {
  const me = useAuth((s) => s.me);
  const canCreate = can(me, 'suppliers.manage');

  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [statusOpen, setStatusOpen] = useState(false);

  const filters: SupplierFilters = useMemo(() => ({ q: search || undefined, status: status || undefined }), [search, status]);
  const suppliers = useSuppliers(filters);
  const rows = suppliers.data?.rows ?? [];

  return (
    <View className="flex-1 bg-background">
      <AppHeader
        title="Suppliers"
        subtitle="Vendor directory"
        right={
          <Pressable onPress={() => setStatusOpen(true)} hitSlop={8} className="px-3 py-2 rounded-xl bg-muted">
            <UText className="text-xs font-semibold text-primary">Filter</UText>
          </Pressable>
        }
      />
      <View className="bg-card border-b border-border px-4 pb-3">
        <SearchBar value={search} onChange={(value) => { setPage(1); setSearch(value); }} placeholder="Search suppliers…" />
      </View>

      {suppliers.isLoading ? (
        <LoadingState label="Loading suppliers…" />
      ) : suppliers.isError ? (
        <ErrorState error={suppliers.error} onRetry={() => suppliers.refetch()} />
      ) : rows.length === 0 ? (
        search || status ? (
          <NoResultsState onClear={() => { setSearch(''); setStatus(''); setPage(1); }} />
        ) : (
          <EmptyState
            title="No suppliers"
            message={canCreate ? 'Add a supplier to link purchases to it.' : 'Suppliers will appear here.'}
            action={canCreate ? <Button onPress={() => router.push('/suppliers/new')}>New supplier</Button> : undefined}
          />
        )
      ) : (
        <FlashList
          data={rows}
          keyExtractor={(item) => item.id}
          contentContainerStyle={{ padding: 16, paddingBottom: 40 }}
          refreshControl={
            <RefreshControl
              refreshing={suppliers.isRefetching && !suppliers.isLoading}
              onRefresh={() => { suppliers.refetch().catch(() => undefined); }}
            />
          }
          renderItem={({ item }) => (
            <Pressable
              onPress={() => router.push({ pathname: '/suppliers/[id]', params: { id: item.id } })}
              className="mb-2.5 rounded-2xl border border-border bg-card p-3.5 gap-1 active:bg-muted"
            >
              <View className="flex-row items-center justify-between gap-2">
                <UText className="font-bold" numberOfLines={1}>
                  {item.name}
                </UText>
                <UText variant="caption" className={item.isActive ? 'text-success' : 'text-muted-foreground'}>
                  {item.isActive ? 'Active' : 'Archived'}
                </UText>
              </View>
              <UText variant="caption" numberOfLines={1}>
                {item.code}
                {item.phone ? ` · ${item.phone}` : ''}
              </UText>
              <UText variant="caption">
                {item.purchaseCount != null ? `${item.purchaseCount} purchases` : ''}
                {item.lastPurchaseAt ? ` · last ${formatDate(item.lastPurchaseAt.slice(0, 10))}` : ''}
              </UText>
            </Pressable>
          )}
          ListFooterComponent={
            <ListPagination page={suppliers.data?.page ?? 1} pageSize={suppliers.data?.pageSize ?? 20} total={suppliers.data?.total ?? 0} onChange={setPage} />
          }
        />
      )}

      {canCreate && (
        <View className="absolute bottom-5 right-5">
          <Pressable
            onPress={() => router.push('/suppliers/new')}
            className="h-14 w-14 rounded-full bg-primary items-center justify-center active:opacity-85"
            aria-label="New supplier"
          >
            <Plus size={26} color="#FFFFFF" />
          </Pressable>
        </View>
      )}

      <Sheet open={statusOpen} onClose={() => setStatusOpen(false)} title="Filter suppliers">
        <ChipSelect
          options={STATUS_OPTIONS}
          value={status || null}
          onChange={(value) => { setPage(1); setStatus((value as string) ?? ''); setStatusOpen(false); }}
        />
      </Sheet>
    </View>
  );
}
