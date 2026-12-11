import { useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { ChevronLeft, PackageSearch } from 'lucide-react-native';
import { apiAction } from '@/api/client';
import { formatMoney } from '@/lib';
import { useStoreContext } from '@/features/stores/api';
import { UText, Button } from '@/components/ui/primitives';
import { Input } from '@/components/ui/inputs';
import { Sheet } from '@/components/ui/overlays';
import { Spinner } from '@/components/ui/overlays';
import { cn } from '@/lib/cn';

/* --------------------------------------------------------- picker shapes */

type PickerAxis = { attributeId: string; name: string; values: Array<{ id: string; value: string }> };
type PickerVariant = {
  id: string;
  stockItemId: string | null;
  sku: string;
  label: string;
  sellingPrice: string;
  unitPrice: string;
  imageUrl: string | null;
  isActive: boolean;
  attributeValueIds: string[];
};
type PickerProduct = {
  id: string;
  title: string;
  baseSku: string;
  imageUrl: string | null;
  categoryName: string;
  brandName: string | null;
  priceRange: { min: string; max: string } | null;
  axes: PickerAxis[];
  variants: PickerVariant[];
};
type PurchasePickerProduct = {
  id: string;
  title: string;
  baseSku: string;
  imageUrl: string | null;
  categoryName: string;
  brandName: string | null;
  variants: Array<{
    stockItemId: string;
    sku: string;
    label: string;
    chips: string[];
    imageUrl: string | null;
    defaultUnitCost: string | null;
  }>;
};
type FlatStockItem = {
  id: string;
  sku: string;
  title: string;
  variantLabel?: string | null;
  sellingPrice?: string;
  discountPrice?: string | null;
  imageUrl?: string | null;
};

export type PickedItem = {
  stockItemId: string;
  sku: string;
  /** Display title: product + variant label. */
  title: string;
  /** Unit price for orders (discount price applied); purchase cost when relevant. */
  unitPrice: string;
  defaultCost?: string | null;
  imageUrl?: string | null;
};

export type PickerMode = 'order' | 'purchase' | 'stock';

/**
 * Searchable product picker sheet.
 *
 * Orders pick a product then resolve an attribute combination to one variant;
 * purchases expand a product into variant rows; transfers pick flat stock items.
 */
export function ProductPickerSheet({
  open,
  onClose,
  onAdd,
  mode = 'order',
}: {
  open: boolean;
  onClose: () => void;
  onAdd: (item: PickedItem) => void;
  mode?: PickerMode;
}) {
  const { activeStoreId } = useStoreContext();
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [expanded, setExpanded] = useState<PickerProduct | PurchasePickerProduct | null>(null);
  const [axisValues, setAxisValues] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rows, setRows] = useState<Array<PickerProduct | PurchasePickerProduct | FlatStockItem>>([]);
  const [pageCount, setPageCount] = useState(1);

  const reset = () => {
    setQuery('');
    setPage(1);
    setExpanded(null);
    setAxisValues({});
    setError(null);
    setRows([]);
  };

  const close = () => {
    reset();
    onClose();
  };

  const search = async (text: string, currentPage: number, sequence?: number) => {
    // A response is only applied when it still belongs to the latest request.
    const fresh = () => sequence === undefined || sequence === sequenceRef.current;
    if (text.trim().length < 1) {
      setRows([]);
      setError(null);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      if (mode === 'order') {
        const result = await apiAction<{ rows: PickerProduct[]; pageCount: number }>('orders/search-products', {
          q: text,
          page: currentPage,
          storeId: activeStoreId ?? undefined,
        });
        if (!fresh()) return;
        setRows(result.rows);
        setPageCount(Math.max(1, result.pageCount));
      } else if (mode === 'purchase') {
        const result = await apiAction<{ rows: PurchasePickerProduct[]; pageCount: number }>('purchases/search-products', {
          q: text,
          page: currentPage,
        });
        if (!fresh()) return;
        setRows(result.rows);
        setPageCount(Math.max(1, result.pageCount));
      } else {
        const result = await apiAction<FlatStockItem[]>('catalogue/search-stock-items', {
          query: text,
          storeId: activeStoreId ?? undefined,
        });
        if (!fresh()) return;
        setRows(result);
        setPageCount(1);
      }
    } catch (err) {
      if (!fresh()) return;
      setError(err instanceof Error ? err.message : 'Search failed.');
      setRows([]);
    } finally {
      if (fresh()) setLoading(false);
    }
  };

  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sequenceRef = useRef(0);

  useEffect(
    () => () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    },
    [],
  );

  const changeQuery = (text: string) => {
    setQuery(text);
    setPage(1);
    setExpanded(null);
    // Debounce + drop stale responses so rapid typing never fires duplicate
    // or out-of-order requests.
    if (debounceRef.current) clearTimeout(debounceRef.current);
    const sequence = ++sequenceRef.current;
    debounceRef.current = setTimeout(() => {
      search(text, 1, sequence);
    }, 300);
  };

  const openProduct = async (product: PickerProduct) => {
    if (product.axes.length === 0) {
      const variant = product.variants.find((item) => item.stockItemId) ?? product.variants[0];
      if (variant?.stockItemId) {
        onAdd({
          stockItemId: variant.stockItemId,
          sku: variant.sku,
          title: product.title,
          unitPrice: variant.unitPrice,
          imageUrl: variant.imageUrl ?? product.imageUrl,
        });
        close();
      }
      return;
    }
    setLoading(true);
    try {
      const detail = await apiAction<PickerProduct | null>('orders/product-detail', { productId: product.id });
      if (detail) {
        setExpanded(detail);
        const defaults: Record<string, string> = {};
        for (const axis of detail.axes) {
          if (axis.values.length > 0) defaults[axis.attributeId] = axis.values[0].id;
        }
        setAxisValues(defaults);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load the product.');
    } finally {
      setLoading(false);
    }
  };

  const resolvedVariant = useMemo(() => {
    if (!expanded || !('axes' in expanded) || expanded.axes.length === 0) return null;
    const wanted = expanded.axes.map((axis) => axisValues[axis.attributeId]).filter(Boolean);
    if (wanted.length !== expanded.axes.length) return null;
    return (
      expanded.variants.find(
        (variant) =>
          variant.stockItemId &&
          variant.attributeValueIds.length === wanted.length &&
          wanted.every((id) => variant.attributeValueIds.includes(id)),
      ) ?? null
    );
  }, [expanded, axisValues]);

  const addResolved = () => {
    if (!expanded || !('axes' in expanded) || !resolvedVariant?.stockItemId) return;
    onAdd({
      stockItemId: resolvedVariant.stockItemId,
      sku: resolvedVariant.sku,
      title: `${expanded.title}${resolvedVariant.label ? ` · ${resolvedVariant.label}` : ''}`,
      unitPrice: resolvedVariant.unitPrice,
      imageUrl: resolvedVariant.imageUrl ?? expanded.imageUrl,
    });
    close();
  };

  const isOrderMode = mode === 'order';
  const expandedAxes = expanded && 'axes' in expanded ? expanded.axes : [];
  const expandedVariants = expanded && 'variants' in expanded ? expanded.variants : [];

  return (
    <Sheet
      open={open}
      onClose={close}
      title={mode === 'purchase' ? 'Pick product for purchase' : mode === 'stock' ? 'Pick stock item' : 'Pick product'}
      footer={
        expanded && isOrderMode ? (
          <Button disabled={!resolvedVariant?.stockItemId} onPress={addResolved}>
            Add {resolvedVariant?.sku ?? 'variant'}
          </Button>
        ) : undefined
      }
    >
      <View className="gap-3">
        <Input
          value={query}
          onChangeText={changeQuery}
          placeholder="Search title or SKU…"
          autoCapitalize="none"
          autoCorrect={false}
          leftIcon={<PackageSearch size={18} color="#98A2B3" />}
        />

        {loading && <Spinner />}

        {!loading && error && (
          <UText variant="caption" className="text-destructive">
            {error}
          </UText>
        )}

        {!loading && query.trim().length === 0 && (
          <UText variant="caption">Type at least one character to search the catalogue.</UText>
        )}

        {/* Expanded product with attribute axes */}
        {expanded && isOrderMode && (
          <View className="rounded-xl border border-border p-3 gap-3">
            <View className="flex-row items-center gap-2">
              <Pressable onPress={() => setExpanded(null)} hitSlop={8}>
                <ChevronLeft size={20} color="#1D4ED8" />
              </Pressable>
              <UText className="font-semibold flex-1" numberOfLines={1}>
                {expanded.title}
              </UText>
            </View>
            {expandedAxes.map((axis) => (
              <View key={axis.attributeId} className="gap-1.5">
                <UText variant="label">{axis.name}</UText>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerClassName="gap-1.5">
                  {axis.values.map((value) => {
                    const active = axisValues[axis.attributeId] === value.id;
                    return (
                      <Pressable
                        key={value.id}
                        onPress={() => setAxisValues((current) => ({ ...current, [axis.attributeId]: value.id }))}
                        className={cn(
                          'rounded-full border px-3 py-1.5',
                          active ? 'bg-primary border-primary' : 'bg-card border-border',
                        )}
                      >
                        <UText className={cn('text-xs font-semibold', active ? 'text-primary-foreground' : 'text-muted-foreground')}>
                          {value.value}
                        </UText>
                      </Pressable>
                    );
                  })}
                </ScrollView>
              </View>
            ))}
            {resolvedVariant && (
              <UText variant="caption">
                {resolvedVariant.sku} · {formatMoney(resolvedVariant.unitPrice)}
              </UText>
            )}
          </View>
        )}

        {/* Purchase product expansion: variant rows */}
        {expanded && mode === 'purchase' && (
          <View className="gap-2">
            <View className="flex-row items-center gap-2">
              <Pressable onPress={() => setExpanded(null)} hitSlop={8}>
                <ChevronLeft size={20} color="#1D4ED8" />
              </Pressable>
              <UText className="font-semibold flex-1" numberOfLines={1}>
                {expanded.title}
              </UText>
            </View>
            {expandedVariants.map((variant) => {
              const item = variant as PurchasePickerProduct['variants'][number];
              if (!item.stockItemId) return null;
              return (
                <Pressable
                  key={item.stockItemId}
                  onPress={() => {
                    onAdd({
                      stockItemId: item.stockItemId!,
                      sku: item.sku,
                      title: `${expanded.title} · ${item.label}`,
                      unitPrice: item.defaultUnitCost ?? '0',
                      defaultCost: item.defaultUnitCost,
                      imageUrl: item.imageUrl,
                    });
                    close();
                  }}
                  className="rounded-xl border border-border p-3 flex-row items-center gap-2 active:bg-muted"
                >
                  <View className="flex-1 gap-0.5">
                    <UText className="font-medium" numberOfLines={1}>
                      {item.label || item.sku}
                    </UText>
                    <UText variant="caption" numberOfLines={1}>
                      {item.sku}
                      {item.chips.length ? ` · ${item.chips.join(' / ')}` : ''}
                    </UText>
                  </View>
                  {item.defaultUnitCost && <UText className="text-xs font-semibold">{formatMoney(item.defaultUnitCost)}</UText>}
                </Pressable>
              );
            })}
          </View>
        )}

        {/* Result list */}
        {!expanded && rows.length > 0 && (
          <View className="gap-2">
            {rows.map((row) => {
              if (mode === 'stock') {
                const item = row as FlatStockItem;
                return (
                  <Pressable
                    key={item.id}
                    onPress={() => {
                      onAdd({
                        stockItemId: item.id,
                        sku: item.sku,
                        title: `${item.title}${item.variantLabel ? ` · ${item.variantLabel}` : ''}`,
                        unitPrice: item.discountPrice ?? item.sellingPrice ?? '0',
                        imageUrl: item.imageUrl,
                      });
                      close();
                    }}
                    className="rounded-xl border border-border p-3 flex-row items-center gap-2 active:bg-muted"
                  >
                    <View className="flex-1 gap-0.5">
                      <UText className="font-medium" numberOfLines={1}>
                        {item.title}
                      </UText>
                      <UText variant="caption">{item.sku}</UText>
                    </View>
                    <UText className="text-xs font-semibold">{formatMoney(item.discountPrice ?? item.sellingPrice ?? '0')}</UText>
                  </Pressable>
                );
              }
              const product = row as PickerProduct | PurchasePickerProduct;
              return (
                <Pressable
                  key={product.id}
                  onPress={() => {
                    if (mode === 'order') openProduct(product as PickerProduct);
                    else setExpanded(product);
                  }}
                  className="rounded-xl border border-border p-3 flex-row items-center gap-2 active:bg-muted"
                >
                  <View className="flex-1 gap-0.5">
                    <UText className="font-medium" numberOfLines={1}>
                      {product.title}
                    </UText>
                    <UText variant="caption" numberOfLines={1}>
                      {product.baseSku} · {product.categoryName}
                      {product.brandName ? ` · ${product.brandName}` : ''}
                    </UText>
                  </View>
                  {'priceRange' in product && product.priceRange && (
                    <UText className="text-xs font-semibold">
                      {product.priceRange.min === product.priceRange.max
                        ? formatMoney(product.priceRange.min)
                        : `${formatMoney(product.priceRange.min)}–${formatMoney(product.priceRange.max)}`}
                    </UText>
                  )}
                </Pressable>
              );
            })}
            {pageCount > 1 && (
              <View className="flex-row items-center justify-between gap-2 py-1">
                <Button variant="outline" size="sm" disabled={page <= 1} onPress={() => { const next = page - 1; setPage(next); search(query, next); }}>
                  Prev
                </Button>
                <UText variant="caption">Page {page} of {pageCount}</UText>
                <Button variant="outline" size="sm" disabled={page >= pageCount} onPress={() => { const next = page + 1; setPage(next); search(query, next); }}>
                  Next
                </Button>
              </View>
            )}
          </View>
        )}

        {!loading && query.trim().length >= 1 && rows.length === 0 && !error && (
          <UText variant="caption">No products matched “{query}”.</UText>
        )}
      </View>
    </Sheet>
  );
}
