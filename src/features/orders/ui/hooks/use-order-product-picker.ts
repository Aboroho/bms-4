'use client';

import * as React from 'react';
import { toast } from 'sonner';
import { useIsMobile } from '@/components/shared/responsive-dialog';
import { orderPickerStockScopesAction, orderProductDetailAction, searchOrderProductsAction } from '@/features/orders/server/picker.actions';
import type { PickerProduct, PickerProductSummary, PickerStockScope, PickerVariant } from '@/features/orders/application/queries/picker';
import { can } from '@/lib/auth/authorize';

export type PickedOrderLine = {
  /** Variant id is the identity: adding the same variant merges quantities. */
  variantId: string;
  stockItemId: string;
  sku: string;
  productTitle: string;
  variantLabel: string | null;
  imageUrl: string | null;
  chips: string[];
  unitPrice: string;
  listPrice: string;
  quantity: number;
  /** Line-level adjustment; unit price itself is never edited. */
  discountType?: 'FIXED' | 'PERCENT' | null;
  discountValue?: string | null;
};

export const LOW_STOCK = 5;

/**
 * Order product picker (spec 7.4 C).
 *
 * Modal on desktop, full-screen on mobile. Staff pick a base product, choose one
 * value per attribute, and the combination resolves to exactly one variant with
 * its price and store availability. Online orders may exceed availability (the
 * line becomes a pre-order); in-store orders cannot, because stock is deducted
 * on save.
 */

export type OrderProductPickerProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  storeId: string | null;
  channel: 'FACEBOOK' | 'IN_STORE' | 'OTHER' | 'WEBSITE';
  lines: PickedOrderLine[];
  onLinesChange: (lines: PickedOrderLine[]) => void;
  categories: Array<{ id: string; name: string }>;
  brands: Array<{ id: string; name: string }>;
  /**
   * Reports both availability figures the picker has just fetched: the selected
   * store and the combined visible scope. The form keeps them so that a line's
   * "short by X" and its On hold / Pre-order default are based on real stock
   * rather than on a number that was never loaded.
   */
  onStockScopesChange?: (scopes: Record<string, PickerStockScope>) => void;
};

export function useOrderProductPicker({
  open,
  onOpenChange,
  storeId,
  channel,
  lines,
  onLinesChange,
  categories,
  brands,
  onStockScopesChange,
}: OrderProductPickerProps) {
  const inStore = channel === 'IN_STORE';
  const isMobile = useIsMobile();

  const [query, setQuery] = React.useState('');
  const [debounced, setDebounced] = React.useState('');
  const [categoryId, setCategoryId] = React.useState('');
  const [brandId, setBrandId] = React.useState('');
  const [availability, setAvailability] = React.useState('');
  const [page, setPage] = React.useState(1);
  const [loading, setLoading] = React.useState(false);
  // Collapsed rows are summaries; full variant detail loads on expansion into `detail`.
  const [rows, setRows] = React.useState<PickerProductSummary[]>([]);
  const [pageCount, setPageCount] = React.useState(1);
  const [error, setError] = React.useState<string | null>(null);

  const [expanded, setExpanded] = React.useState<string[]>([]);
  const [detail, setDetail] = React.useState<Record<string, PickerProduct>>({});
  const [detailLoading, setDetailLoading] = React.useState<Record<string, boolean>>({});
  const [detailError, setDetailError] = React.useState<Record<string, string>>({});
  const [choices, setChoices] = React.useState<Record<string, Record<string, string>>>({});
  const [available, setAvailable] = React.useState<Record<string, number>>({});
  /** AVAILABLE across the deduplicated order-creation + stock-visibility union. */
  const [visibleScope, setVisibleScope] = React.useState<Record<string, number>>({});
  const [panelOpen, setPanelOpen] = React.useState(true);
  const onStockScopesChangeRef = React.useRef(onStockScopesChange);
  onStockScopesChangeRef.current = onStockScopesChange;

  const applyScopes = React.useCallback((reported: Record<string, PickerStockScope>) => {
    const storeFigures: Record<string, number> = {};
    const visibleFigures: Record<string, number> = {};
    for (const [id, figure] of Object.entries(reported)) {
      storeFigures[id] = figure.store;
      visibleFigures[id] = figure.visible;
    }
    setAvailable((current) => ({ ...current, ...storeFigures }));
    setVisibleScope((current) => ({ ...current, ...visibleFigures }));
    onStockScopesChangeRef.current?.(reported);
  }, []);

  React.useEffect(() => {
    const handle = setTimeout(() => setDebounced(query.trim()), 220);
    return () => clearTimeout(handle);
  }, [query]);

  // Adjust paging during render when a filter changes (React's documented
  // pattern). Doing it in an effect queued a second identical search: the old
  // page request and then the page-1 request for the same filters.
  const filtersKey = `${debounced}|${categoryId}|${brandId}|${availability}|${storeId}|${isMobile}`;
  const [lastFiltersKey, setLastFiltersKey] = React.useState(filtersKey);
  if (filtersKey !== lastFiltersKey) {
    setLastFiltersKey(filtersKey);
    setPage(1);
  }

  React.useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    void searchOrderProductsAction({
      q: debounced,
      skuOnly: isMobile,
      categoryId: isMobile ? '' : categoryId,
      brandId: isMobile ? '' : brandId,
      availability: isMobile ? '' : availability,
      storeId,
      page,
    }).then((result) => {
      if (cancelled) return;
      setLoading(false);
      if (result.ok) {
        setRows(result.data.rows);
        setPageCount(result.data.pageCount);
        return;
      }
      setError(result.error);
      setRows([]);
    });
    return () => {
      cancelled = true;
    };
  }, [open, debounced, categoryId, brandId, availability, storeId, page, isMobile]);

  // Selected lines decide which stock items need availability figures.
  // Key by stable id set so quantity edits don't refetch the same availability.
  const lineIdsKey = React.useMemo(() => {
    const ids = [...new Set(lines.map((line) => line.stockItemId))].sort();
    return ids.join(',');
  }, [lines]);

  React.useEffect(() => {
    if (!open) return;
    const ids = lineIdsKey ? lineIdsKey.split(',') : [];
    if (ids.length === 0) return;
    let cancelled = false;
    void orderPickerStockScopesAction({ stockItemIds: ids, storeId }).then((result) => {
      if (cancelled || !result.ok) return;
      applyScopes(result.data);
    });
    return () => {
      cancelled = true;
    };
  }, [open, lineIdsKey, storeId, applyScopes]);

  // Reopening clears transient UI but keeps the caller's selection intact.
  React.useEffect(() => {
    if (open) return;
    setQuery('');
    setDebounced('');
    setCategoryId('');
    setBrandId('');
    setAvailability('');
    setPage(1);
    setExpanded([]);
  }, [open]);

  /*
   * Full variant detail for one product, loaded the first time its row is
   * expanded. List rows are summaries (base SKU, image, price range, unit
   * count), so expansion is the moment axes, variants and stock items are
   * fetched — once per product for the picker session. The result is cached
   * in `detail`, so collapsing and reopening a row (or switching the picker
   * away and back) does not fetch again; a failed load clears the requested
   * marker so the row can retry.
   */
  const detailRequestedRef = React.useRef<Set<string>>(new Set());
  const ensureDetail = (product: PickerProductSummary) => {
    if (detail[product.id] || detailRequestedRef.current.has(product.id)) return;
    detailRequestedRef.current.add(product.id);
    setDetailLoading((current) => ({ ...current, [product.id]: true }));
    setDetailError((current) => ({ ...current, [product.id]: '' }));
    void orderProductDetailAction(product.id)
      .then((result) => {
        setDetailLoading((current) => ({ ...current, [product.id]: false }));
        if (!result.ok || !result.data) {
          detailRequestedRef.current.delete(product.id);
          setDetailError((current) => ({
            ...current,
            [product.id]: result.ok ? 'This product is no longer available to order.' : result.error,
          }));
          return;
        }
        const loaded = result.data;
        setDetail((current) => ({ ...current, [product.id]: loaded }));
        const ids = loaded.variants.map((variant) => variant.stockItemId).filter((id): id is string => Boolean(id));
        if (ids.length > 0) {
          void orderPickerStockScopesAction({ stockItemIds: ids, storeId }).then((scopes) => {
            if (scopes.ok) applyScopes(scopes.data);
          });
        }
      })
      .catch(() => {
        setDetailLoading((current) => ({ ...current, [product.id]: false }));
        detailRequestedRef.current.delete(product.id);
        setDetailError((current) => ({ ...current, [product.id]: 'Could not load this product’s options.' }));
      });
  };

  const toggleProduct = (product: PickerProductSummary) => {
    setExpanded((current) => (current.includes(product.id) ? current.filter((id) => id !== product.id) : [...current, product.id]));
    ensureDetail(product);
  };

  /** Resolves the variant matching every chosen chip, or null for a partial pick. */
  const resolveVariant = (product: PickerProduct, picked: Record<string, string>): PickerVariant | null => {
    const values = product.axes.map((axis) => picked[axis.attributeId]);
    if (values.some((value) => !value)) return null;
    return (
      product.variants.find(
        (variant) =>
          variant.attributeValueIds.length === values.length && values.every((value) => variant.attributeValueIds.includes(value)),
      ) ?? null
    );
  };

  /**
   * Out of stock is selectable.
   *
   * Staff must be able to take an order for something that is due back — that
   * is what a pre-order is. The line is added with a warning toast and the
   * shortfall is visible in the selected panel and on the form, which is where
   * the order becomes a Pre-order. (In-store sales are the one exception: the
   * goods are handed over at the counter, so the line stays but is flagged.)
   */
  const addVariant = (product: PickerProduct, variant: PickerVariant) => {
    if (!variant.stockItemId) {
      toast.error(`${variant.sku} has no stock item and cannot be ordered.`);
      return;
    }
    const availableUnits = available[variant.stockItemId] ?? 0;
    /*
     * Counter stock cannot go negative, so an in-store sale of something that is
     * no Available stock is refused rather than quietly oversold.
     */
    if (inStore && availableUnits <= 0) {
      toast.error(`${variant.sku} is out of stock at this store, so it cannot be sold in-store.`);
      return;
    }
    const existing = lines.find((line) => line.variantId === variant.id);
    const nextQuantity = (existing?.quantity ?? 0) + 1;
    if (inStore && nextQuantity > availableUnits) {
      toast.error(`Only ${availableUnits} of ${variant.sku} available at this store.`);
      return;
    }
    // `available[id] === undefined` means the figure has not arrived; reserving
    // happens on the server, which is authoritative, so no claim is made here.
    if (available[variant.stockItemId] !== undefined && nextQuantity > availableUnits) {
      // Online: allowed, but the whole order sits on hold until the units land.
      // Say so once per line rather than once per click.
      if (!existing) {
        const shortBy = nextQuantity - Math.max(availableUnits, 0);
        toast.warning(
          `${variant.sku}: ${availableUnits <= 0 ? 'no stock at this store' : `only ${availableUnits} available`} — short by ${shortBy}. The whole order will wait until ${shortBy === 1 ? 'it arrives' : 'they arrive'}.`,
        );
      }
    }
    if (existing) {
      onLinesChange(lines.map((line) => (line.variantId === variant.id ? { ...line, quantity: nextQuantity } : line)));
      return;
    }
    onLinesChange([
      ...lines,
      {
        variantId: variant.id,
        stockItemId: variant.stockItemId,
        sku: variant.sku,
        productTitle: product.title,
        variantLabel: variant.label === 'Default' ? null : variant.label,
        imageUrl: variant.imageUrl ?? product.imageUrl,
        chips: product.axes
          .map((axis) => axis.values.find((value) => value.id === choices[product.id]?.[axis.attributeId])?.value)
          .filter((value): value is string => Boolean(value)),
        unitPrice: variant.unitPrice,
        listPrice: variant.sellingPrice,
        quantity: 1,
      },
    ]);
  };

  const setQuantity = (variantId: string, quantity: number) => {
    if (quantity <= 0) {
      onLinesChange(lines.filter((line) => line.variantId !== variantId));
      return;
    }
    onLinesChange(lines.map((line) => (line.variantId === variantId ? { ...line, quantity } : line)));
  };

  const totalUnits = lines.reduce((total, line) => total + line.quantity, 0);
  /*
   * Lines that exceed Available stock at this store. A line whose stock has
   * not been reported yet is not counted: it is unknown, not short, and treating
   * unknown as zero is what made the whole order look like a pre-order.
   */
  const shortLineCount = lines.filter(
    (line) => available[line.stockItemId] !== undefined && line.quantity > available[line.stockItemId],
  ).length;

  /*
   * Mobile uses a full-screen picker with its own title inside the scroll region;
   * desktop keeps the large centred dialog and its existing filter/list layout.
   */
  const title = 'Add products';
  const description = inStore
    ? 'A counter sale hands the goods over immediately: the units leave Available at save time. Anything beyond the sellable quantity is flagged before you can save.'
    : 'Choose a product, pick one value per attribute, then add the exact variant. Out-of-stock lines are taken as pre-orders.';

  return {
    inStore,
    isMobile,
    query,
    setQuery,
    debounced,
    setDebounced,
    categoryId,
    setCategoryId,
    brandId,
    setBrandId,
    availability,
    setAvailability,
    page,
    setPage,
    loading,
    setLoading,
    rows,
    setRows,
    pageCount,
    setPageCount,
    error,
    setError,
    expanded,
    setExpanded,
    detail,
    setDetail,
    detailLoading,
    detailError,
    choices,
    setChoices,
    available,
    setAvailable,
    visibleScope,
    applyScopes,
    panelOpen,
    setPanelOpen,
    onStockScopesChangeRef,
    lineIdsKey,
    ensureDetail,
    toggleProduct,
    resolveVariant,
    addVariant,
    setQuantity,
    totalUnits,
    shortLineCount,
    title,
    description,
    open,
    onOpenChange,
    lines,
    categories,
    brands,
  };
}

export type OrderProductPickerApi = ReturnType<typeof useOrderProductPicker>;
