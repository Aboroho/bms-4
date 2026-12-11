import { useMemo, useState } from 'react';
import { Pressable, RefreshControl, View } from 'react-native';
import { FlashList } from '@shopify/flash-list';
import { router } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Image } from 'expo-image';
import { Plus } from 'lucide-react-native';
import { formatMoney } from '@/lib';
import { can } from '@/lib/permissions';
import { useAuth } from '@/store/auth';
import { useProducts, type ProductFilters } from '@/features/products/api';
import { useStoreContext } from '@/features/stores/api';
import { Badge, Sheet } from '@/components/ui/overlays';
import { Button, UText } from '@/components/ui/primitives';
import { ChipSelect, ListPagination, SearchBar, StatusBadge } from '@/components/shared/controls';
import { EmptyState, ErrorState, LoadingState, NoResultsState } from '@/components/shared/states';
import { AppHeader } from '@/components/shared/layout';

const STATUS_OPTIONS = [
  { value: '', label: 'All' },
  { value: 'ACTIVE', label: 'Active' },
  { value: 'INACTIVE', label: 'Inactive' },
  { value: 'ARCHIVED', label: 'Archived' },
];

const TYPE_OPTIONS = [
  { value: '', label: 'All types' },
  { value: 'REGULAR', label: 'Regular' },
  { value: 'VARIANT', label: 'Variant' },
];

const STOCK_OPTIONS = [
  { value: '', label: 'Any stock' },
  { value: 'IN_STOCK', label: 'In stock' },
  { value: 'LOW', label: 'Low' },
  { value: 'OUT', label: 'Out of stock' },
];

export default function ProductsScreen() {
  const me = useAuth((s) => s.me);
  const storeContext = useStoreContext();
  const canCreate = can(me, 'products.create');

  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [type, setType] = useState('');
  const [stock, setStock] = useState('');
  const [page, setPage] = useState(1);
  const [filtersOpen, setFiltersOpen] = useState(false);

  const filters: ProductFilters = useMemo(
    () => ({ q: search || undefined, status: status || undefined, type: type || undefined, stock: stock || undefined, page, pageSize: 20 }),
    [search, status, type, stock, page],
  );

  const products = useProducts(filters, storeContext.activeStoreId);
  const rows = products.data?.rows ?? [];
  const filterCount = [status, type, stock].filter(Boolean).length;

  const reset = (fn: () => void) => {
    setPage(1);
    fn();
  };

  return (
    <SafeAreaView edges={['top']} className="flex-1 bg-background">
      <AppHeader
        title="Products"
        subtitle={products.data ? `${products.data.total} products` : undefined}
        showBack={false}
      />

      <View className="bg-card border-b border-border px-4 pb-3 gap-2.5">
        <SearchBar
          value={search}
          onChange={(value) => reset(() => setSearch(value))}
          placeholder="Search title or SKU…"
          onFilterPress={() => setFiltersOpen(true)}
          filterCount={filterCount}
        />
        <ChipSelect options={TYPE_OPTIONS} value={type || null} onChange={(value) => reset(() => setType((value as string) ?? ''))} />
      </View>

      {products.isLoading ? (
        <LoadingState label="Loading products…" />
      ) : products.isError ? (
        <ErrorState error={products.error} onRetry={() => products.refetch()} />
      ) : rows.length === 0 ? (
        filterCount > 0 || search ? (
          <NoResultsState onClear={() => reset(() => { setSearch(''); setStatus(''); setType(''); setStock(''); })} />
        ) : (
          <EmptyState
            title="No products yet"
            message={canCreate ? 'Create your first product to start selling.' : undefined}
            action={canCreate ? <Button onPress={() => router.push('/products/new')}>Add product</Button> : undefined}
          />
        )
      ) : (
        <FlashList
          data={rows}
          keyExtractor={(item) => item.id}
          contentContainerStyle={{ padding: 16, paddingBottom: 110 }}
          refreshControl={
            <RefreshControl
              refreshing={products.isRefetching && !products.isLoading}
              onRefresh={() => { products.refetch().catch(() => undefined); }}
            />
          }
          renderItem={({ item }) => (
            <Pressable
              onPress={() => router.push({ pathname: '/products/[id]', params: { id: item.id } })}
              className="mb-2.5 rounded-2xl border border-border bg-card p-3.5 flex-row gap-3 items-center"
            >
              {item.primaryImage ? (
                <Image source={{ uri: item.primaryImage }} style={{ width: 52, height: 52, borderRadius: 12 }} contentFit="cover" transition={150} />
              ) : (
                <View className="h-[52px] w-[52px] rounded-xl bg-muted items-center justify-center">
                  <UText variant="caption">SKU</UText>
                </View>
              )}
              <View className="flex-1 gap-1">
                <View className="flex-row items-center gap-1.5">
                  <UText className="font-semibold flex-1" numberOfLines={1}>
                    {item.title}
                  </UText>
                  <StatusBadge status={item.status} />
                </View>
                <UText variant="caption" numberOfLines={1}>
                  {item.baseSku} · {item.categoryName}
                  {item.brandName ? ` · ${item.brandName}` : ''}
                </UText>
                <View className="flex-row items-center gap-2">
                  <UText className="text-sm font-bold">{formatMoney(item.sellingPrice)}</UText>
                  <Badge tone={item.stockOnHand > 0 ? 'success' : 'danger'}>{item.stockOnHand} in stock</Badge>
                  {item.productType === 'VARIANT' && <Badge tone="info">{item.variantCount} variants</Badge>}
                </View>
              </View>
            </Pressable>
          )}
          ListFooterComponent={
            <ListPagination page={products.data?.page ?? 1} pageSize={products.data?.pageSize ?? 20} total={products.data?.total ?? 0} onChange={setPage} />
          }
        />
      )}

      {canCreate && (
        <View className="absolute bottom-5 right-5">
          <Pressable
            onPress={() => router.push('/products/new')}
            className="h-14 w-14 rounded-full bg-primary items-center justify-center active:opacity-85"
            accessibilityLabel="Add product"
          >
            <Plus size={26} color="#FFFFFF" />
          </Pressable>
        </View>
      )}

      <Sheet open={filtersOpen} onClose={() => setFiltersOpen(false)} title="Product filters">
        <View className="gap-5">
          <View className="gap-2">
            <UText variant="label">Status</UText>
            <ChipSelect options={STATUS_OPTIONS} value={status || null} onChange={(value) => reset(() => setStatus((value as string) ?? ''))} />
          </View>
          <View className="gap-2">
            <UText variant="label">Stock</UText>
            <ChipSelect options={STOCK_OPTIONS} value={stock || null} onChange={(value) => reset(() => setStock((value as string) ?? ''))} />
          </View>
          <Button variant="outline" onPress={() => reset(() => { setStatus(''); setType(''); setStock(''); })}>
            Clear filters
          </Button>
        </View>
      </Sheet>
    </SafeAreaView>
  );
}
