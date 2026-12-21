import Link from 'next/link';
import { cn } from '@/lib/utils';
import { formatMoney } from '@/lib/money';
import type { ReportResult } from '@/features/reports/application/report-engine';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

function display(value: string | number | null | undefined, money: boolean, percent: boolean): string {
  if (value === null || value === undefined || value === '') return '—';
  if (money) return formatMoney(value);
  if (typeof value === 'number') return percent ? `${value}%` : String(value);
  if (percent) return `${value}%`;
  return String(value);
}

/**
 * The report table with its totals row (spec 3). Numeric columns right-align and
 * use tabular figures so columns of money line up.
 */
export function ReportTable({ result }: { result: ReportResult }) {
  const { columns, rows, totals, showTotals, note } = result.table;

  const firstColumn = columns[0];
  const restColumns = columns.slice(1);

  return (
    <div className="space-y-2">
      {/*
        A seven-column money report cannot be read on a 390 px screen; shrinking
        it into a sideways-scrolling table left the heading pinned over data the
        reader could not see. Phones get one card per record instead, with the
        row label as the title and the figures as labelled pairs. The table stays
        for tablets and desktops, where the columns do fit.
      */}
      <div className="space-y-2 md:hidden">
        {rows.length === 0 ? (
          <p className="rounded-xl border bg-card px-4 py-8 text-center text-sm text-muted-foreground">Nothing to show for these filters.</p>
        ) : (
          rows.map((row, index) => {
            const title = display(row[firstColumn?.key ?? ''], Boolean(firstColumn?.money), Boolean(firstColumn?.percent));
            const id = firstColumn?.href ? row[firstColumn.href.idKey] : null;
            return (
              <article key={index} className="min-w-0 rounded-xl border bg-card p-3">
                <p className="min-w-0 break-words text-sm font-semibold leading-snug">
                  {firstColumn?.href && id ? (
                    <Link href={`${firstColumn.href.prefix}${String(id)}`} className="underline underline-offset-2 hover:text-primary">
                      {title}
                    </Link>
                  ) : (
                    title
                  )}
                </p>
                {restColumns.length > 0 ? (
                  <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1.5">
                    {restColumns.map((column) => (
                      <div key={column.key} className="min-w-0">
                        <dt className="text-xs text-muted-foreground">{column.label}</dt>
                        <dd className={cn('min-w-0 break-words text-sm', column.numeric && 'tabular-nums')}>
                          {display(row[column.key], Boolean(column.money), Boolean(column.percent))}
                        </dd>
                      </div>
                    ))}
                  </dl>
                ) : null}
              </article>
            );
          })
        )}
        {totals && showTotals !== false && rows.length > 0 ? (
          <article className="min-w-0 rounded-xl border-2 border-primary/25 bg-primary/[0.04] p-3">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Total</p>
            <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1.5">
              {columns.map((column) => (
                <div key={column.key} className="min-w-0">
                  <dt className="text-xs text-muted-foreground">{column.label}</dt>
                  <dd className={cn('min-w-0 break-words text-sm font-semibold', column.numeric && 'tabular-nums')}>
                    {display(totals[column.key], Boolean(column.money), Boolean(column.percent))}
                  </dd>
                </div>
              ))}
            </dl>
          </article>
        ) : null}
      </div>

      <div className="scrollbar-table hidden rounded-xl border bg-card md:block">
        <Table>
          <TableHeader>
            <TableRow className="bg-muted/40 hover:bg-muted/40">
              {columns.map((column, columnIndex) => (
                <TableHead
                  key={column.key}
                  className={cn(
                    'whitespace-nowrap',
                    column.numeric ? 'text-right' : '',
                    columnIndex === 0 && 'sticky left-0 z-20 bg-muted',
                  )}
                >
                  {column.label}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={Math.max(1, columns.length)} className="py-10 text-center text-sm text-muted-foreground">
                  Nothing to show for these filters.
                </TableCell>
              </TableRow>
            ) : (
              rows.map((row, index) => (
                <TableRow key={index}>
                  {columns.map((column, columnIndex) => {
                    const text = display(row[column.key], Boolean(column.money), Boolean(column.percent));
                    const id = column.href ? row[column.href.idKey] : null;
                    return (
                      <TableCell
                        key={column.key}
                        /*
                         * The first column is the row's label. Pinned to the left
                         * so it stays in view while a phone scrolls a wide report
                         * sideways; without it the figures have no subject.
                         */
                        className={cn(
                          'whitespace-nowrap',
                          column.numeric ? 'text-right tabular-nums' : '',
                          columnIndex === 0 && 'sticky left-0 z-10 bg-card',
                        )}
                      >
                        {column.href && id ? (
                          <Link href={`${column.href.prefix}${String(id)}`} className="underline underline-offset-2 hover:text-primary">
                            {text}
                          </Link>
                        ) : (
                          text
                        )}
                      </TableCell>
                    );
                  })}
                </TableRow>
              ))
            )}
          </TableBody>
          {totals && showTotals !== false && rows.length > 0 ? (
            <tfoot>
              <TableRow className="border-t-2 bg-muted/30 font-semibold hover:bg-muted/30">
                {columns.map((column, columnIndex) => (
                  <TableCell
                    key={column.key}
                    className={cn(
                      'whitespace-nowrap',
                      column.numeric ? 'text-right tabular-nums' : '',
                      columnIndex === 0 && 'sticky left-0 z-10 bg-muted',
                    )}
                  >
                    {display(totals[column.key], Boolean(column.money), Boolean(column.percent))}
                  </TableCell>
                ))}
              </TableRow>
            </tfoot>
          ) : null}
        </Table>
      </div>
      {note ? <p className="text-xs text-muted-foreground">{note}</p> : null}
    </div>
  );
}

/** A compact bar chart for reports whose first column is a category. */
export function ReportChart({ chart }: { chart: NonNullable<ReportResult['chart']> }) {
  if (chart.points.length === 0) return null;
  const peak = Math.max(1, ...chart.points.map((point) => Math.abs(point.value)));
  const peakValue = Math.max(...chart.points.map((point) => point.value));
  /*
   * Thirty business days of bars fit in 358 px; thirty date labels do not — they
   * held the row open at 1476 px and widened the whole page. Bars and labels are
   * two rows of equal `flex-1` cells so they line up, and only about eight dates
   * are labelled (the full date stays in each bar's title).
   */
  // A label per bar only works while the bars are wide enough to carry one;
  // past that the axis becomes a truncated smear ("1…"), so the range is
  // printed once under the plot instead.
  const dense = chart.points.length > 12;
  const shortLabel = (label: string) => (/^\d{4}-\d{2}-\d{2}$/.test(label) ? label.slice(5) : label);

  return (
    <div className="rounded-xl border bg-card p-4">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <p className="text-sm font-medium">{chart.label}</p>
        <span className="text-xs text-muted-foreground">peak {formatMoney(peakValue)}</span>
      </div>
      {/* Percentage heights need a definite height: `h-28` on the plot row. */}
      <div className="flex h-28 items-end gap-1 overflow-hidden">
        {chart.points.map((point, index) => (
          <div
            key={`${point.label}-${index}`}
            className="group flex h-full min-w-0 flex-1 items-end"
            title={`${point.label}: ${formatMoney(point.value)}`}
          >
            <div
              className={`w-full rounded-t transition-colors ${point.value < 0 ? 'bg-destructive/70 group-hover:bg-destructive' : 'bg-primary/70 group-hover:bg-primary'}`}
              style={{ height: `${Math.max(4, (Math.abs(point.value) / peak) * 100)}%` }}
            />
          </div>
        ))}
      </div>
      {dense ? (
        <div className="mt-1 flex items-center justify-between gap-2 text-xs text-muted-foreground" aria-hidden>
          <span>{shortLabel(chart.points[0].label)}</span>
          <span className="truncate">{shortLabel(chart.points[chart.points.length - 1].label)}</span>
        </div>
      ) : (
        <div className="mt-1 flex gap-1 overflow-hidden" aria-hidden>
          {chart.points.map((point, index) => (
            <span
              key={`${point.label}-label-${index}`}
              className="min-w-0 flex-1 truncate text-center text-xs text-muted-foreground"
            >
              {shortLabel(point.label)}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
