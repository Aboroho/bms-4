import * as React from 'react';
import Link from 'next/link';
import { cn } from '@/lib/utils';
import { ExpandableRowPair } from '@/components/shared/expandable-row-pair';
import { EmptyState } from '@/components/ui/empty-state';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Skeleton } from '@/components/ui/skeleton';
import type { LucideIcon } from 'lucide-react';

const HEAD_ALIGN = {
  left: 'text-left',
  right: 'text-right',
  center: 'text-center',
} as const;

const CELL_ALIGN = {
  left: 'text-left',
  right: 'text-right tabular-nums',
  center: 'text-center',
} as const;

export type Column<T> = {
  key: string;
  header: React.ReactNode;
  cell: (row: T) => React.ReactNode;
  className?: string;
  align?: 'left' | 'right' | 'center';
  hideOnMobile?: boolean;
  /**
   * Set on columns that own their own links or controls (a name that opens the
   * record, a checkbox, a row action). The shell then leaves the cell alone
   * instead of wrapping it in the row-wide "open record" link, which used to
   * turn a selection checkbox into a navigation control.
   */
  interactive?: boolean;
  /** Header text for the mobile card layout, when the heading is not plain text. */
  mobileLabel?: string;
};

/**
 * A row that opens in place to show detail without leaving the list.
 *
 * Rendering is passed as pre-built nodes keyed by row id, not as a function.
 * The shell owns the open/closed state (so it has to be a client component), and
 * a function cannot cross the server-to-client boundary from a server page.
 * Passing the nodes themselves keeps every page server-rendered.
 *
 * The expander gets its own leading cell so it can never be mistaken for the
 * row's navigation link or its selection checkbox.
 */
export type ExpandRow = {
  /** Markup for each row, keyed by the value `getRowKey` returns for it. */
  content: Record<string, React.ReactNode>;
  /** Toggle label per row id, for screen readers. */
  labels?: Record<string, string>;
};

/**
 * Numeric columns get right alignment and tabular figures, so digits line up
 * in a column instead of drifting with the width of each glyph.
 */
export function numericColumn<T>(column: Omit<Column<T>, 'align'> & { align?: 'right' }): Column<T> {
  return { ...column, align: 'right', className: cn('tabular-nums', column.className) };
}

/**
 * Lightweight server-rendered table. Rows link to the detail page by default,
 * while interactive controls inside cells stop propagation themselves.
 */
export function DataTable<T>({
  columns,
  rows,
  getRowHref,
  getRowKey,
  emptyTitle,
  emptyDescription,
  emptyIcon,
  emptyAction,
  mobileCard,
  className,
  footer,
  bulkBar,
  emptyClearHref,
  expandRow,
}: {
  columns: Column<T>[];
  rows: T[];
  getRowHref?: (row: T) => string;
  getRowKey: (row: T) => string;
  emptyTitle: string;
  emptyDescription?: string;
  emptyIcon?: LucideIcon;
  emptyAction?: React.ReactNode;
  mobileCard?: (row: T) => React.ReactNode;
  className?: string;
  footer?: React.ReactNode;
  /** Selection toolbar; rendered above the table when the page supports bulk actions. */
  bulkBar?: React.ReactNode;
  /**
   * What the empty state should offer when filters are the reason it is empty.
   * Pages pass `null` when nothing is filtered, so the "clear" link never shows
   * on a genuinely empty list.
   */
  emptyClearHref?: string | null;
  /** Render a row that expands in place (order lines, history, and so on). */
  expandRow?: ExpandRow;
}) {
  if (rows.length === 0) {
    const action =
      emptyClearHref ? (
        <Button asChild size="sm" variant="outline">
          <Link href={emptyClearHref}>Clear filters</Link>
        </Button>
      ) : (
        emptyAction
      );
    return <EmptyState icon={emptyIcon} title={emptyTitle} description={emptyDescription} action={action} />;
  }
  return (
    <div className={cn('overflow-hidden rounded-xl border bg-card', className)}>
      {bulkBar ? <div className="border-b bg-muted/20 px-4 py-2">{bulkBar}</div> : null}
      {/* Desktop table — sticky header, always-visible horizontal scrollbar */}
      <div className="scrollbar-table hidden max-h-[calc(100dvh-22rem)] overflow-y-auto md:block">
        <Table>
          <TableHeader
            /*
             * Sticky at the top of the scroll container with a solid backdrop and a
             * shadow line: without the shadow the header and the rows underneath it
             * merge as content scrolls behind.
             */
            className="sticky top-0 z-10 bg-muted shadow-[inset_0_-1px_0_0_var(--color-border)] [&_tr]:border-b-0"
          >
            <TableRow className="bg-muted hover:bg-muted">
              {/* Keep the header aligned with the body's expander cell. */}
              {expandRow ? <TableHead className="w-9 pr-0" aria-label="Expand" /> : null}
              {columns.map((column) => (
                <TableHead key={column.key} className={cn(HEAD_ALIGN[column.align ?? 'left'], column.className)}>
                  {column.header}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => {
              const href = getRowHref?.(row);
              // A row only reads as clickable when clicking it actually goes
              // somewhere. Pages whose rows select or hold their own links get a
              // plain cursor, so the pointer never promises a navigation that
              // does not happen.
              const rowNavigates = Boolean(href) && !columns.some((column) => column.interactive);
              const rowKey = getRowKey(row);
              const cells = (
                <>
                  {columns.map((column, index) => (
                    <TableCell key={column.key} className={cn(CELL_ALIGN[column.align ?? 'left'], column.className)}>
                      {index === 0 && href && !column.interactive ? (
                        <Link href={href} className="block focus-visible:underline" aria-label="Open record">
                          {column.cell(row)}
                        </Link>
                      ) : (
                        column.cell(row)
                      )}
                    </TableCell>
                  ))}
                </>
              );
              /*
               * Expanding is the only part of the table that needs state, so it
               * lives in a small client component. The cells are rendered here,
               * on the server: `Column.cell` is a function, and functions cannot
               * cross into a client component.
               */
              if (expandRow) {
                return (
                  <ExpandableRowPair
                    key={rowKey}
                    cells={cells}
                    detail={expandRow.content[rowKey]}
                    label={expandRow.labels?.[rowKey] ?? 'row'}
                    columnCount={columns.length + 1}
                  />
                );
              }
              return (
                <TableRow key={rowKey} className={cn(rowNavigates && 'cursor-pointer')}>
                  {cells}
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
      {/* Mobile cards */}
      <div className="divide-y md:hidden">
        {rows.map((row) =>
          mobileCard ? (
            <div key={getRowKey(row)}>{mobileCard(row)}</div>
          ) : (
            <MobileRow
              key={getRowKey(row)}
              href={columns.some((column) => column.interactive) ? undefined : getRowHref?.(row)}
            >
              {/* First column is the row's identity: give it the full width, then
                  label/value pairs below so nothing is a mystery on a phone. */}
              {columns[0] ? <div className="text-sm font-medium">{columns[0].cell(row)}</div> : null}
              {columns
                .filter((column, index) => index > 0 && !column.hideOnMobile)
                .map((column) => (
                  <div key={column.key} className="flex items-baseline justify-between gap-3 text-sm">
                    <span className="shrink-0 text-xs text-muted-foreground">{column.mobileLabel ?? column.header}</span>
                    <span className={cn('min-w-0 text-right', column.align === 'right' && 'tabular-nums')}>{column.cell(row)}</span>
                  </div>
                ))}
            </MobileRow>
          ),
        )}
      </div>
      {footer ? <div className="border-t bg-muted/20 px-4 py-3">{footer}</div> : null}
    </div>
  );
}

export function TableSkeleton({ rows = 8, columns = 5 }: { rows?: number; columns?: number }) {
  return (
    <div className="overflow-hidden rounded-xl border bg-card">
      <div className="space-y-3 p-4">
        {Array.from({ length: rows }).map((_, rowIndex) => (
          <div key={rowIndex} className="flex items-center gap-4">
            {Array.from({ length: columns }).map((__, colIndex) => (
              <Skeleton key={colIndex} className={cn('h-5', colIndex === 0 ? 'w-40' : 'flex-1')} />
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * The mobile row. It is a link only when the row has no interactive cells of its
 * own: nesting a checkbox or a second link inside an anchor makes the whole card
 * swallow clicks that were meant for the control.
 */
function MobileRow({ href, children }: { href?: string; children: React.ReactNode }) {
  const className = 'block space-y-1.5 p-4';
  if (!href) return <div className={className}>{children}</div>;
  return (
    <Link href={href} className={className}>
      {children}
    </Link>
  );
}
