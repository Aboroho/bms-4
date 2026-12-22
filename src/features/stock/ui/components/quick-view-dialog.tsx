'use client';

import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { STOCK_BUCKETS, type StockProductRow, type StockVariantRow } from '@/features/stock/shared';
import { MatrixValue, ScopedQuantityText } from './stock-figure';

/**
 * Read-only stock matrix for a base product with at most two attribute
 * dimensions.
 *
 * The axis with fewer distinct values becomes the horizontal columns so a
 * wide table stays readable; a combination that has no variant is rendered as
 * an empty cell rather than an invented product or a zero quantity.
 */
export function QuickViewDialog({
  product,
  hiddenValueIds,
  onOpenChange,
}: {
  product: StockProductRow | null;
  /** Values the active attribute filters have excluded, so the matrix agrees with the list. */
  hiddenValueIds?: ReadonlySet<string>;
  onOpenChange: (product: StockProductRow | null) => void;
}) {
  const isHidden = (valueId: string) => Boolean(hiddenValueIds?.has(valueId));
  const axes = (product?.axes ?? []).map((axis) => ({
    ...axis,
    values: axis.values.filter((value) => !isHidden(value.id)),
  }));

  const findVariant = (valueIds: string[]): StockVariantRow | null => {
    if (!product) return null;
    return (
      product.variants.find(
        (variant) =>
          valueIds.length === variant.attributeValueIds.length &&
          valueIds.every((id) => variant.attributeValueIds.includes(id)) &&
          !variant.attributeValueIds.some((id) => isHidden(id)),
      ) ?? null
    );
  };

  const render = () => {
    if (!product) return null;

    if (axes.length === 0) {
      const variant = product.variants[0];
      if (!variant) return null;
      return (
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">
            <span className="font-mono">{variant.sku}</span> · {variant.label ?? 'Default'}
          </p>
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {STOCK_BUCKETS.map((bucket) => (
              <div key={bucket.key} className="rounded-md border p-2">
                <dt className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{bucket.label}</dt>
                <dd className="text-sm font-medium">
                  <ScopedQuantityText value={variant.figures[bucket.key]} />
                </dd>
              </div>
            ))}
          </dl>
        </div>
      );
    }

    if (axes.length === 1) {
      const axis = axes[0]!;
      return (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[26rem] text-sm">
            <thead>
              <tr className="border-b text-left text-xs uppercase tracking-wide text-muted-foreground">
                <th className="py-2 pr-3 font-medium">{axis.name}</th>
                {STOCK_BUCKETS.map((bucket) => (
                  <th key={bucket.key} className="py-2 pr-3 text-right font-medium">
                    {bucket.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {axis.values.map((value) => {
                const variant = findVariant([value.id]);
                return (
                  <tr key={value.id} className="border-b border-border/60 last:border-0">
                    <td className="py-2 pr-3 font-medium">{value.value}</td>
                    {STOCK_BUCKETS.map((bucket) => (
                      <td key={bucket.key} className="py-2 pr-3 text-right">
                        {variant ? <MatrixValue value={variant.figures[bucket.key]} /> : <span className="text-muted-foreground">—</span>}
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      );
    }

    const [vertical, horizontal] =
      axes[0]!.values.length >= axes[1]!.values.length ? [axes[0]!, axes[1]!] : [axes[1]!, axes[0]!];

    return (
      <div className="space-y-2">
        <p className="text-xs text-muted-foreground">
          Each cell lists {STOCK_BUCKETS.map((bucket) => bucket.label).join(', ')} as{' '}
          <span className="font-medium text-foreground">order scope (visible scope)</span>. An empty cell has no variant for that
          combination.
        </p>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[30rem] text-sm">
            <thead>
              <tr className="border-b text-xs uppercase tracking-wide text-muted-foreground">
                <th className="py-2 pr-3 text-left font-medium">
                  {vertical.name} / {horizontal.name}
                </th>
                {horizontal.values.map((value) => (
                  <th key={value.id} className="py-2 pl-3 text-center font-medium">
                    {value.value}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {vertical.values.map((rowValue) => (
                <tr key={rowValue.id} className="border-b border-border/60 last:border-0">
                  <th scope="row" className="py-2 pr-3 text-left font-medium">
                    {rowValue.value}
                  </th>
                  {horizontal.values.map((columnValue) => {
                    const variant = findVariant([rowValue.id, columnValue.id]);
                    return (
                      <td key={columnValue.id} className="py-1.5 pl-3 align-top">
                        {variant ? (
                          <div className="space-y-0.5 text-center text-xs">
                            {STOCK_BUCKETS.map((bucket) => (
                              <div key={bucket.key}>{<MatrixValue value={variant.figures[bucket.key]} />}</div>
                            ))}
                          </div>
                        ) : (
                          <span className="block text-center text-muted-foreground">—</span>
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    );
  };

  return (
    <ResponsiveDialog
      open={product !== null}
      onOpenChange={(open) => {
        if (!open) onOpenChange(null);
      }}
      title="Quick view"
      description={product ? `${product.title} · ${product.baseSku}` : undefined}
      mobileDefaultHeight={0.8}
      maxWidth="max-w-3xl"
      footer={null}
    >
      {render()}
    </ResponsiveDialog>
  );
}
