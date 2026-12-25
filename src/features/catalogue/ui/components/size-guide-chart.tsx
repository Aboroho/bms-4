import type { EffectiveSizeGuide } from '@/features/catalogue/domain/size-guide';

/**
 * The size guide, rendered as the actual chart.
 *
 * The effective guide is resolved by the existing rule — a product-level
 * override first, the category guide as fallback — and this renders its real
 * columns, rows and notes, not just its title. The table scrolls inside its
 * own container so a wide chart never makes the page scroll sideways on a
 * phone.
 */
export function SizeGuideChart({ guide, categoryName }: { guide: EffectiveSizeGuide; categoryName?: string }) {
  const sourceLabel =
    guide.source === 'PRODUCT' ? 'Product-specific size guide' : `Category size guide${guide.categoryName || categoryName ? ` (${guide.categoryName ?? categoryName})` : ''}`;

  return (
    <div className="space-y-2" data-testid="size-guide-chart">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <h4 className="text-sm font-semibold">{guide.title?.trim() ? guide.title : 'Size guide'}</h4>
        <span className="text-xs text-muted-foreground">{sourceLabel}</span>
      </div>

      <div className="overflow-x-auto rounded-lg border">
        <table className="w-full min-w-max border-collapse text-sm">
          <caption className="sr-only">{guide.title ?? 'Size guide chart'}</caption>
          <thead>
            <tr className="bg-muted/50">
              {guide.chart.columns.map((column, index) => (
                <th key={`${column}-${index}`} scope="col" className="border-b px-3 py-2 text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {guide.chart.rows.map((row, rowIndex) => (
              <tr key={rowIndex} className="odd:bg-muted/20">
                {row.map((cell, cellIndex) =>
                  cellIndex === 0 ? (
                    <th key={cellIndex} scope="row" className="border-b px-3 py-2 text-left text-sm font-medium last:border-b-0">
                      {cell || '—'}
                    </th>
                  ) : (
                    <td key={cellIndex} className="border-b px-3 py-2 text-sm tabular-nums last:border-b-0">
                      {cell || '—'}
                    </td>
                  ),
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {guide.notes?.trim() ? <p className="text-xs text-muted-foreground">{guide.notes}</p> : null}
    </div>
  );
}
