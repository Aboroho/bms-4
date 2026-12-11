import { useMemo, useState } from 'react';
import { Pressable, RefreshControl, View } from 'react-native';
import { FlashList } from '@shopify/flash-list';
import { router, useLocalSearchParams } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Image } from 'expo-image';
import { ChevronDown, ChevronRight, Plus } from 'lucide-react-native';
import { can } from '@/lib/permissions';
import { useAuth } from '@/store/auth';
import { useInventory, type InventoryFilters } from '@/features/inventory/api';
import { useStoreContext } from '@/features/stores/api';
import { statusLabel } from '@/lib/status';
import { Badge, Sheet } from '@/components/ui/overlays';
import { Button, UText } from '@/components/ui/primitives';
import { ChipSelect, ListPagination, SearchBar, StatusBadge } from '@/components/shared/controls';
import { EmptyState, ErrorState, LoadingState, NoResultsState } from '@/components/shared/states';
import { AppHeader, StatCard } from '@/components/shared/layout';
import { cn } from '@/lib/cn';

const STATUS_OPTIONS = [
  { value: '', label: 'All stock' },
  { value: 'NORMAL', label: 'Normal' },
  { value: 'LOW', label: 'Low' },
  { value: 'OUT', label: 'Out' },
  { value: 'NEGATIVE', label: 'Negative' },
];

export default function InventoryScreen() {
  const params = useLocalSearchParams<{ stockStatus?: string }>();
  const me = useAuth((s) => s.me);
  const storeContext = useStoreContext();
  const canAdjust = can(me, 'inventory.adjust');

  const [search, setSearch] = useState('');
  const [stockStatus, setStockStatus] = useState(typeof params.stockStatus === 'string' ? params.stockStatus : '');
  const [page, setPage] = useState(1);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);

  const filters: InventoryFilters = useMemo(
    () => ({ q: search || undefined, stockStatus: stockStatus || undefined, page, pageSize: 30 }),
    [search, stockStatus, page],
  );

  const inventory = useInventory(filters, storeContext.activeStoreId);
  const rows = inventory.data?.rows ?? [];
  const summary = inventory.data?.summary;
  const filterCount = stockStatus ? 1 : 0;

  const reset = (fn: () => void) => {
    setPage(1);
    fn();
  };

  return (
    <SafeAreaView edges={['top']} className="flex-1 bg-background">
      <AppHeader
        title="Inventory"
        subtitle={storeContext.isAllStores ? 'All stores' : 'Stock in the selected store'}
      />

      <View className="bg-card border-b border-border px-4 pb-3 gap-2.5">
        <SearchBar
          value={search}
          onChange={(value) => reset(() => setSearch(value))}
          placeholder="Search SKU or product…"
          onFilterPress={() => setFiltersOpen(true)}
          filterCount={filterCount}
        />
        <View className="flex-row flex-wrap gap-3">
          <StatCard label="On hand" value={summary?.onHand ?? '—'} />
          <StatCard label="Available" value={summary?.available ?? '—'} tone="success" />
          <StatCard label="Reserved" value={summary?.reserved ?? '—'} tone="warning" />
        </View>
        <View className="flex-row flex-wrap gap-3">
          <StatCard label="Low variants" value={summary?.lowStockVariants ?? '—'} tone="warning" />
          <StatCard label="Out of stock" value={summary?.outOfStockVariants ?? '—'} tone="danger" />
          <StatCard label="In transit" value={summary?.inTransit ?? '—'} tone="info" />
        </View>
      </View>

      {inventory.isLoading ? (
        <LoadingState label="Loading inventory…" />
      ) : inventory.isError ? (
        <ErrorState error={inventory.error} onRetry={() => inventory.refetch()} />
      ) : rows.length === 0 ? (
        filterCount > 0 || search ? (
          <NoResultsState onClear={() => reset(() => { setSearch(''); setStockStatus(''); })} />
        ) : (
          <EmptyState title="No stock items" message="Products with active SKUs appear here." />
        )
      ) : (
        <FlashList
          data={rows}
          keyExtractor={(item) => item.productId}
          contentContainerStyle={{ padding: 16, paddingBottom: 110 }}
          refreshControl={
            <RefreshControl
              refreshing={inventory.isRefetching && !inventory.isLoading}
              onRefresh={() => { inventory.refetch().catch(() => undefined); }}
            />
          }
          renderItem={({ item }) => {
            const open = expanded === item.productId;
            return (
              <View className="mb-2.5 rounded-2xl border border-border bg-card overflow-hidden">
                <Pressable
                  onPress={() => setExpanded(open ? null : item.productId)}
                  className="p-3.5 flex-row gap-3 items-center active:bg-muted"
                >
                  {item.imageUrl ? (
                    <Image source={{ uri: item.imageUrl }} style={{ width: 44, height: 44, borderRadius: 10 }} contentFit="cover" />
                  ) : (
                    <View className="h-11 w-11 rounded-xl bg-muted items-center justify-center">
                      <UText variant="caption">SKU</UText>
                    </View>
                  )}
                  <View className="flex-1 gap-1">
                    <View className="flex-row items-center gap-1.5">
                      <UText className="font-semibold flex-1" numberOfLines={1}>
                        {item.title}
                      </UText>
                      <StatusBadge status={item.status} label={statusLabel(item.status)} />
                    </View>
                    <UText variant="caption">
                      {item.baseSku} · {item.variants.length} SKU(s)
                    </UText>
                    <View className="flex-row gap-2">
                      <Badge tone="info">Hand {item.onHand}</Badge>
                      <Badge tone={item.available > 0 ? 'success' : 'danger'}>Avail {item.available}</Badge>
                      {item.reserved > 0 && <Badge tone="warning">Res {item.reserved}</Badge>}
                    </View>
                  </View>
                  {open ? <ChevronDown size={18} color="#667085" /> : <ChevronRight size={18} color="#667085" />}
                </Pressable>

                {open && (
                  <View className="border-t border-border p-3 gap-2">
                    {item.variants.map((variant) => (
                      <Pressable
                        key={variant.stockItemId}
                        onPress={() =>
                          router.push({
                            pathname: '/inventory/variant',
                            params: { stockItemId: variant.stockItemId, storeId: storeContext.activeStoreId ?? '', title: `${item.title} · ${variant.sku}` },
                          } as never)
                        }
                        className="rounded-xl border border-border p-2.5 flex-row items-center gap-2 active:bg-muted"
                      >
                        <View className="flex-1 gap-0.5">
                          <UText className="text-sm font-medium" numberOfLines={1}>
                            {variant.sku}
                            {variant.variantLabel ? ` · ${variant.variantLabel}` : ''}
                          </UText>
                          <UText variant="caption" numberOfLines={1}>
                            {variant.attributes.length ? variant.attributes.join(' / ') : 'No attributes'}
                          </UText>
                        </View>
                        <View className="items-end gap-0.5">
                          <UText className="text-xs font-bold">{variant.available} available</UText>
                          <UText variant="caption">
                            hand {variant.onHand} · res {variant.reserved}
                          </UText>
                        </View>
                        <ChevronRight size={16} color="#98A2B3" />
                      </Pressable>
                    ))}
                    <View className="flex-row gap-2">
                      <Button
                        variant="ghost"
                        size="sm"
                        onPress={() => router.push({ pathname: '/products/[id]', params: { id: item.productId } })}
                      >
                        Open product
                      </Button>
                      {canAdjust && (
                        <Button
                          variant="ghost"
                          size="sm"
                          onPress={() =>
                            router.push({
                              pathname: '/inventory/adjust',
                              params: { stockItemId: item.variants[0]?.stockItemId ?? '', productId: item.productId },
                            } as never)
                          }
                        >
                          Adjust stock
                        </Button>
                      )}
                    </View>
                  </View>
                )}
              </View>
            );
          }}
          ListFooterComponent={
            <ListPagination page={inventory.data?.page ?? 1} pageSize={inventory.data?.pageSize ?? 30} total={inventory.data?.total ?? rows.length} onChange={setPage} />
          }
        />
      )}

      {/* Quick actions */}
      <View className={cn('absolute bottom-5 right-5 flex-row gap-3')}>
        <Pressable
          onPress={() => router.push('/inventory/adjustments')}
          className="h-14 w-14 rounded-full bg-card border border-border items-center justify-center active:opacity-85"
          accessibilityLabel="Adjustment history"
        >
          <UText className="text-xs font-bold text-primary">ADJ</UText>
        </Pressable>
        {canAdjust && (
          <Pressable
            onPress={() => router.push('/inventory/adjust')}
            className="h-14 w-14 rounded-full bg-primary items-center justify-center active:opacity-85"
            accessibilityLabel="New adjustment"
          >
            <Plus size={26} color="#FFFFFF" />
          </Pressable>
        )}
      </View>

      <Sheet open={filtersOpen} onClose={() => setFiltersOpen(false)} title="Inventory filters">
        <View className="gap-5">
          <View className="gap-2">
            <UText variant="label">Stock status</UText>
            <ChipSelect
              options={STATUS_OPTIONS}
              value={stockStatus || null}
              onChange={(value) => reset(() => setStockStatus((value as string) ?? ''))}
            />
          </View>
          <Button variant="outline" onPress={() => reset(() => setStockStatus(''))}>
            Clear filters
          </Button>
        </View>
      </Sheet>
    </SafeAreaView>
  );
}
