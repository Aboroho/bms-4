import { useMemo, useState } from 'react';
import { Pressable, RefreshControl, View } from 'react-native';
import { FlashList } from '@shopify/flash-list';
import { router } from 'expo-router';
import { Plus } from 'lucide-react-native';
import { formatDateTime } from '@/lib';
import { can } from '@/lib/permissions';
import { useAuth } from '@/store/auth';
import { useCustomers, type CustomerFilters } from '@/features/customers/api';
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

export default function CustomersScreen() {
  const me = useAuth((s) => s.me);
  const canCreate = can(me, 'customers.create');

  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [statusOpen, setStatusOpen] = useState(false);

  const filters: CustomerFilters = useMemo(
    () => ({ q: search || undefined, status: status || undefined, page, pageSize: 20 }),
    [search, status, page],
  );
  const customers = useCustomers(filters);
  const rows = customers.data?.rows ?? [];

  return (
    <View className="flex-1 bg-background">
      <AppHeader
        title="Customers"
        subtitle="Directory & order history"
        right={
          <Pressable onPress={() => setStatusOpen(true)} hitSlop={8} className="px-3 py-2 rounded-xl bg-muted">
            <UText className="text-xs font-semibold text-primary">Filter</UText>
          </Pressable>
        }
      />
      <View className="bg-card border-b border-border px-4 pb-3">
        <SearchBar value={search} onChange={(value) => { setPage(1); setSearch(value); }} placeholder="Search name, phone, email…" />
      </View>

      {customers.isLoading ? (
        <LoadingState label="Loading customers…" />
      ) : customers.isError ? (
        <ErrorState error={customers.error} onRetry={() => customers.refetch()} />
      ) : rows.length === 0 ? (
        search || status ? (
          <NoResultsState onClear={() => { setSearch(''); setStatus(''); setPage(1); }} />
        ) : (
          <EmptyState
            title="No customers"
            message={canCreate ? 'Add a customer to speed up order entry.' : 'Customers will appear here.'}
            action={canCreate ? <Button onPress={() => router.push('/customers/new')}>New customer</Button> : undefined}
          />
        )
      ) : (
        <FlashList
          data={rows}
          keyExtractor={(item) => item.id}
          contentContainerStyle={{ padding: 16, paddingBottom: 110 }}
          refreshControl={
            <RefreshControl
              refreshing={customers.isRefetching && !customers.isLoading}
              onRefresh={() => { customers.refetch().catch(() => undefined); }}
            />
          }
          renderItem={({ item }) => (
            <Pressable
              onPress={() => router.push({ pathname: '/customers/[id]', params: { id: item.id } })}
              className="mb-2.5 rounded-2xl border border-border bg-card p-3.5 gap-1 active:bg-muted"
            >
              <View className="flex-row items-center justify-between gap-2">
                <UText className="font-bold" numberOfLines={1}>
                  {item.name}
                </UText>
                <UText variant="caption" className={item.status === 'ARCHIVED' ? 'text-muted-foreground' : 'text-success'}>
                  {item.status === 'ARCHIVED' ? 'Archived' : 'Active'}
                </UText>
              </View>
              <UText variant="caption">
                {item.code} · {item.primaryPhone}
              </UText>
              <View className="flex-row items-center justify-between gap-2">
                <UText variant="caption">
                  {item.orderCount != null ? `${item.orderCount} orders` : ''}
                  {item.lastOrderAt ? ` · last ${formatDateTime(item.lastOrderAt)}` : ''}
                </UText>
              </View>
            </Pressable>
          )}
          ListFooterComponent={
            <ListPagination page={customers.data?.page ?? 1} pageSize={customers.data?.pageSize ?? 20} total={customers.data?.total ?? 0} onChange={setPage} />
          }
        />
      )}

      {canCreate && (
        <View className="absolute bottom-5 right-5">
          <Pressable
            onPress={() => router.push('/customers/new')}
            className="h-14 w-14 rounded-full bg-primary items-center justify-center active:opacity-85"
            accessibilityLabel="New customer"
          >
            <Plus size={26} color="#FFFFFF" />
          </Pressable>
        </View>
      )}

      <Sheet open={statusOpen} onClose={() => setStatusOpen(false)} title="Filter customers">
        <ChipSelect
          options={STATUS_OPTIONS}
          value={status || null}
          onChange={(value) => { setPage(1); setStatus((value as string) ?? ''); setStatusOpen(false); }}
        />
      </Sheet>
    </View>
  );
}
