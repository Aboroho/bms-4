import { useMemo, useState } from 'react';
import { Pressable, RefreshControl, View } from 'react-native';
import { FlashList } from '@shopify/flash-list';
import { router, useLocalSearchParams } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { BookOpenCheck, CheckSquare, Plus, Square, X } from 'lucide-react-native';
import { formatDateTime, formatMoney } from '@/lib';
import { statusLabel, statusTone } from '@/lib/status';
import { can } from '@/lib/permissions';
import { useAuth } from '@/store/auth';
import { useOrders, useBulkChangeStatus, useBulkBookCourier, type OrderFilters } from '@/features/orders/api';
import { changeableTargets } from '@/features/orders/status';
import { useStoreContext } from '@/features/stores/api';
import { Badge } from '@/components/ui/overlays';
import { Button, UText } from '@/components/ui/primitives';
import { ChipSelect, ListPagination, SearchBar, StatusBadge } from '@/components/shared/controls';
import { EmptyState, ErrorState, LoadingState, NoResultsState } from '@/components/shared/states';
import { AppHeader } from '@/components/shared/layout';
import { Sheet } from '@/components/ui/overlays';
import { Select } from '@/components/ui/inputs';
import { cn } from '@/lib/cn';

const STATUS_FILTER_OPTIONS = [
  { value: '', label: 'All' },
  { value: 'PENDING', label: 'Pending' },
  { value: 'CONFIRMED', label: 'Confirmed' },
  { value: 'READY_TO_DISPATCH', label: 'Ready' },
  { value: 'DISPATCHED', label: 'Dispatched' },
  { value: 'DELIVERED', label: 'Delivered' },
  { value: 'RETURN_PROCESSING', label: 'Returning' },
  { value: 'CANCELLED', label: 'Cancelled' },
];

const FLAG_OPTIONS = [
  { value: 'courier_sync', label: 'Courier sync' },
  { value: 'courier_conflict', label: 'Courier conflict' },
  { value: 'pending_inspection', label: 'Pending inspection' },
  { value: 'exchange_not_received', label: 'Exchange not received' },
  { value: 'delivery_attention', label: 'Delivery attention' },
];

const CHANNEL_OPTIONS = [
  { value: 'FACEBOOK', label: 'Facebook' },
  { value: 'IN_STORE', label: 'In store' },
  { value: 'OTHER', label: 'Other' },
];

export default function OrdersScreen() {
  const params = useLocalSearchParams<{ status?: string; flag?: string }>();
  const me = useAuth((s) => s.me);
  const storeContext = useStoreContext();

  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<string>(typeof params.status === 'string' ? params.status : '');
  const [flag, setFlag] = useState<string>(typeof params.flag === 'string' ? params.flag : '');
  const [channel, setChannel] = useState('');
  const [page, setPage] = useState(1);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [selectMode, setSelectMode] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [bulkTarget, setBulkTarget] = useState<string | null>(null);
  const [bulkBookOpen, setBulkBookOpen] = useState(false);
  const [bulkProvider, setBulkProvider] = useState('steadfast');

  const canCreate = can(me, 'orders.create');
  const canBulkStatus = can(me, 'orders.view');
  const canBulkCourier = can(me, 'orders.courier');

  const filters: OrderFilters = useMemo(
    () => ({
      q: search || undefined,
      status: status || undefined,
      flag: flag || undefined,
      channel: channel || undefined,
      page,
      pageSize: 25,
    }),
    [search, status, flag, channel, page],
  );

  const orders = useOrders(filters);
  const bulkStatus = useBulkChangeStatus();
  const bulkBook = useBulkBookCourier();

  const rows = orders.data?.rows ?? [];
  const statusCounts = orders.data?.statusCounts ?? {};
  const filterCount = [status, flag, channel].filter(Boolean).length;

  const toggleSelect = (id: string) =>
    setSelected((current) => (current.includes(id) ? current.filter((item) => item !== id) : [...current, id]));

  const resetPageAnd = (fn: () => void) => {
    setPage(1);
    fn();
  };

  const exitSelectMode = () => {
    setSelectMode(false);
    setSelected([]);
  };

  const renderItem = ({ item }: { item: (typeof rows)[number] }) => {
    const isSelected = selected.includes(item.id);
    return (
      <Pressable
        onPress={() => (selectMode ? toggleSelect(item.id) : router.push({ pathname: '/orders/[id]', params: { id: item.id } }))}
       
        className={cn('mb-2.5 rounded-2xl border bg-card p-3.5', selectMode && isSelected ? 'border-primary border-2' : 'border-border')}
      >
        <View className="flex-row items-center gap-2">
          {selectMode && (
            <View className={cn('h-5 w-5 rounded-md border items-center justify-center', isSelected ? 'bg-primary border-primary' : 'border-input')}>
              {isSelected ? <CheckSquare size={14} color="#FFFFFF" /> : <Square size={14} color="#98A2B3" />}
            </View>
          )}
          <UText className="font-bold flex-1" numberOfLines={1}>
            {item.code}
          </UText>
          <StatusBadge status={item.internalStatus} />
        </View>

        <View className="flex-row items-center justify-between gap-2 mt-1.5">
          <UText variant="caption" numberOfLines={1} className="flex-1">
            {item.customerName || 'Walk-in'}
            {item.customerPhone ? ` · ${item.customerPhone}` : ''}
          </UText>
          <UText className="text-sm font-semibold">{formatMoney(item.customerCollectable)}</UText>
        </View>

        <View className="flex-row flex-wrap items-center gap-1.5 mt-2">
          <StatusBadge status={item.courierStatus} />
          <StatusBadge status={item.settlementStatus} />
          {item.channel && <Badge>{item.channel.replace('_', ' ')}</Badge>}
          {item.isExchange && <Badge tone="info">Exchange</Badge>}
          {item.attentionNeeded && <Badge tone="danger">Attention</Badge>}
          {item.store?.name && <Badge>{item.store.name}</Badge>}
        </View>

        <UText variant="caption" className="mt-1.5">
          {formatDateTime(item.createdAt)}
          {item.consignment?.trackingCode ? ` · ${item.consignment.trackingCode}` : ''}
        </UText>
      </Pressable>
    );
  };

  const bulkTargets = useMemo(() => {
    const statuses = new Set<string>();
    for (const id of selected) {
      const order = rows.find((row) => row.id === id);
      if (order) for (const target of changeableTargets(order.internalStatus)) statuses.add(target);
    }
    return [...statuses].sort();
  }, [selected, rows]);

  return (
    <SafeAreaView edges={['top']} className="flex-1 bg-background">
      <AppHeader
        title={selectMode ? `${selected.length} selected` : 'Orders'}
        subtitle={orders.data ? `${orders.data.total} orders` : undefined}
        showBack={false}
        right={
          selectMode ? (
            <Button variant="ghost" size="sm" onPress={exitSelectMode} labelClassName="text-foreground">
              <X size={16} color="#101828" /> Done
            </Button>
          ) : (
            <View className="flex-row gap-1">
              {canBulkStatus && rows.length > 0 && (
                <Button
                  variant="ghost"
                  size="sm"
                  onPress={() => setSelectMode(true)}
                  icon={<CheckSquare size={17} color="#1D4ED8" />}
                  labelClassName="text-primary"
                >
                  Select
                </Button>
              )}
            </View>
          )
        }
      />

      <View className="bg-card border-b border-border px-4 pb-3 gap-2.5">
        <SearchBar value={search} onChange={(value) => resetPageAnd(() => setSearch(value))} placeholder="Search code, name, phone…" onFilterPress={() => setFiltersOpen(true)} filterCount={filterCount} />
        <View className="flex-row items-center gap-2">
          <View className="flex-1">
            <ChipSelect
              options={STATUS_FILTER_OPTIONS}
              value={status || null}
              onChange={(value) => resetPageAnd(() => setStatus((value as string) ?? ''))}
            />
          </View>
        </View>
      </View>

      {orders.isLoading ? (
        <LoadingState label="Loading orders…" />
      ) : orders.isError ? (
        <ErrorState error={orders.error} onRetry={() => orders.refetch()} />
      ) : rows.length === 0 ? (
        filterCount > 0 || search ? (
          <NoResultsState
            onClear={() =>
              resetPageAnd(() => {
                setSearch('');
                setStatus('');
                setFlag('');
                setChannel('');
              })
            }
          />
        ) : (
          <EmptyState
            title="No orders yet"
            message={canCreate ? 'Create the first order to get started.' : 'Orders will appear here.'}
            action={
              canCreate ? (
                <Button onPress={() => router.push('/orders/new')}>
                  <Plus size={16} color="#FFFFFF" /> New order
                </Button>
              ) : undefined
            }
          />
        )
      ) : (
        <FlashList
          data={rows}
          keyExtractor={(item) => item.id}
          renderItem={renderItem}
          contentContainerStyle={{ padding: 16, paddingBottom: 110 }}
          refreshControl={<RefreshControl refreshing={orders.isRefetching && !orders.isLoading} onRefresh={() => { orders.refetch().catch(() => undefined); }} />}
          ListFooterComponent={
            <ListPagination page={orders.data?.page ?? 1} pageSize={orders.data?.pageSize ?? 25} total={orders.data?.total ?? 0} onChange={setPage} />
          }
        />
      )}

      {canCreate && !selectMode && (
        <View className="absolute bottom-5 right-5">
          <Pressable
            onPress={() => router.push('/orders/new')}
            className="h-14 w-14 rounded-full bg-primary items-center justify-center shadow-lg active:opacity-85"
            accessibilityLabel="New order"
          >
            <Plus size={26} color="#FFFFFF" />
          </Pressable>
        </View>
      )}

      {selectMode && selected.length > 0 && (
        <View className="absolute bottom-0 left-0 right-0 border-t border-border bg-card px-4 py-3 gap-2">
          <View className="flex-row gap-2">
            <Button variant="outline" size="md" className="flex-1" onPress={() => setBulkTarget(bulkTargets[0] ?? null)} disabled={bulkTargets.length === 0}>
              Change status…
            </Button>
            {canBulkCourier && (
              <Button variant="outline" size="md" className="flex-1" icon={<BookOpenCheck size={16} color="#101828" />} onPress={() => setBulkBookOpen(true)}>
                Book courier
              </Button>
            )}
          </View>
        </View>
      )}

      {/* Filters sheet */}
      <Sheet open={filtersOpen} onClose={() => setFiltersOpen(false)} title="Order filters">
        <View className="gap-5">
          <View className="gap-2">
            <UText variant="label">Channel</UText>
            <ChipSelect options={CHANNEL_OPTIONS} value={channel || null} onChange={(value) => resetPageAnd(() => setChannel((value as string) ?? ''))} />
          </View>
          <View className="gap-2">
            <UText variant="label">Operational flag</UText>
            <ChipSelect options={FLAG_OPTIONS} value={flag || null} onChange={(value) => resetPageAnd(() => setFlag((value as string) ?? ''))} />
          </View>
          <Button
            variant="outline"
            onPress={() =>
              resetPageAnd(() => {
                setChannel('');
                setFlag('');
                setStatus('');
              })
            }
          >
            Clear filters
          </Button>
        </View>
      </Sheet>

      {/* Bulk status change */}
      <Sheet open={bulkTarget !== null} onClose={() => setBulkTarget(null)} title={`Change status for ${selected.length} order(s)`}>
        <View className="gap-4">
          <UText variant="caption">
            Only transitions available on every selected order are offered. The backend re-checks each transition and permission.
          </UText>
          <View className="gap-2">
            {bulkTargets.map((target) => (
              <Button
                key={target}
                variant={target === 'CANCELLED' ? 'destructive' : 'primary'}
                size="md"
                loading={bulkStatus.isPending && bulkTarget === target}
                onPress={() =>
                  bulkStatus.mutate(
                    { orderIds: selected, target },
                    {
                      onSuccess: () => {
                        setBulkTarget(null);
                        exitSelectMode();
                      },
                    },
                  )
                }
              >
                {statusLabel(target)}
              </Button>
            ))}
          </View>
          {bulkStatus.isError && (
            <UText variant="caption" className="text-destructive">
              {bulkStatus.error instanceof Error ? bulkStatus.error.message : 'Bulk change failed.'}
            </UText>
          )}
        </View>
      </Sheet>

      {/* Bulk courier booking */}
      <Sheet open={bulkBookOpen} onClose={() => setBulkBookOpen(false)} title="Book courier for selected orders">
        <View className="gap-4">
          <Select
            value={bulkProvider}
            onChange={setBulkProvider}
            options={[
              { value: 'steadfast', label: 'Steadfast' },
              { value: 'demo', label: 'Demo provider' },
              { value: 'manual', label: 'Manual' },
            ]}
            placeholder="Choose provider"
          />
          <UText variant="caption">Orders that fail store or courier checks are reported back without failing the batch.</UText>
          <Button
            loading={bulkBook.isPending}
            onPress={() =>
              bulkBook.mutate(
                { orderIds: selected, provider: bulkProvider },
                {
                  onSuccess: (result) => {
                    setBulkBookOpen(false);
                    exitSelectMode();
                  },
                },
              )
            }
          >
            Book {selected.length} order(s)
          </Button>
          {bulkBook.isError && (
            <UText variant="caption" className="text-destructive">
              {bulkBook.error instanceof Error ? bulkBook.error.message : 'Booking failed.'}
            </UText>
          )}
        </View>
      </Sheet>
    </SafeAreaView>
  );
}
