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

  return (
    <div className="space-y-2">
      <div className="overflow-x-auto rounded-xl border bg-card">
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
      {note ? <p className="text-[11px] text-muted-foreground">{note}</p> : null}
    </div>
  );
}

/** A compact bar chart for reports whose first column is a category. */
export function ReportChart({ chart }: { chart: NonNullable<ReportResult['chart']> }) {
  if (chart.points.length === 0) return null;
  const peak = Math.max(1, ...chart.points.map((point) => Math.abs(point.value)));
  const hasNegative = chart.points.some((point) => point.value < 0);
  return (
    <div className="rounded-xl border bg-card p-4">
      <div className="mb-3 flex items-center justify-between">
        <p className="text-sm font-medium">{chart.label}</p>
        <span className="text-xs text-muted-foreground">peak {formatMoney(Math.max(...chart.points.map((point) => point.value)))}</span>
      </div>
      <div className="flex h-36 items-end gap-1">
        {chart.points.map((point, index) => (
          <div key={`${point.label}-${index}`} className="group flex flex-1 flex-col items-center justify-end gap-1" title={`${point.label}: ${formatMoney(point.value)}`}>
            <div
              className={`w-full rounded-t transition-colors ${point.value < 0 ? 'bg-destructive/70 group-hover:bg-destructive' : 'bg-primary/70 group-hover:bg-primary'}`}
              style={{
                height: `${Math.max(4, (Math.abs(point.value) / peak) * 100)}%`,
                ...(hasNegative && point.value < 0 ? { alignSelf: 'flex-end' } : {}),
              }}
            />
            <span className="max-w-full truncate text-[9px] text-muted-foreground">{point.label.length > 10 ? `${point.label.slice(0, 9)}…` : point.label}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
