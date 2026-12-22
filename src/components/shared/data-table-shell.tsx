import * as React from 'react';
import Link from 'next/link';
import { cn } from '@/lib/utils';
import { ExpandableRowPair, MobileDisclosure } from '@/components/shared/expandable-row-pair';
import { EmptyState } from '@/components/ui/empty-state';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Skeleton } from '@/components/ui/skeleton';
import type { LucideIcon } from 'lucide-react';
import { can } from '@/lib/auth/authorize';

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
  /** Hide this secondary field in compact operational rows and reveal it on expand. */
  hideInCompact?: boolean;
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
  hideBulkBarOnMobile = false,
  emptyClearHref,
  expandRow,
  mobileExpandRow,
  mobileDetailLabel,
  mobileContainerClassName,
  mobileItemClassName,
  mobileDisclosureClassName,
  mobileDisclosureOpenClassName,
  mobileCardRendersSelection,
  hideSelectionOnMobile = false,
  compact = false,
  compactDetail,
  compactLabel,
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
  /** Keep bulk-action controls desktop-only while retaining their desktop behavior. */
  hideBulkBarOnMobile?: boolean;
  /**
   * What the empty state should offer when filters are the reason it is empty.
   * Pages pass `null` when nothing is filtered, so the "clear" link never shows
   * on a genuinely empty list.
   */
  emptyClearHref?: string | null;
  /** Render a row that expands in place (order lines, history, and so on). */
  expandRow?: ExpandRow;
  /** Mobile-only expand content (falls back to expandRow content). */
  mobileExpandRow?: (row: T) => React.ReactNode;
  mobileDetailLabel?: (row: T) => string;
  mobileContainerClassName?: string;
  mobileItemClassName?: string;
  mobileDisclosureClassName?: string;
  mobileDisclosureOpenClassName?: string;
  /** When true, the mobileCard renders its own selection control (no auto control). */
  mobileCardRendersSelection?: boolean;
  /** Hide all row-selection controls on phone cards while retaining desktop selection. */
  hideSelectionOnMobile?: boolean;
  /** Use condensed desktop rows with secondary columns revealed in an expander. */
  compact?: boolean;
  /** Optional grouped detail rendered below secondary columns in compact mode. */
  compactDetail?: (row: T) => React.ReactNode;
  /** A short record identifier for accessible expand/collapse controls. */
  compactLabel?: (row: T) => string;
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

  /*
   * Selection checkboxes are the leading column on bulk-action lists. The first
   * *identity* column, not that checkbox, is the useful one to pin while a
   * tablet scrolls the table sideways.
   */
  const visibleColumns = compact ? columns.filter((column) => !column.hideInCompact) : columns;
  const hasExpander = compact || Boolean(expandRow);
  const pinnedColumnIndex = visibleColumns.findIndex((column) => column.key !== 'select');
  const selectionColumnIndex = visibleColumns.findIndex((column) => column.key === 'select');
  const hasSelectionColumn = selectionColumnIndex >= 0;
  const pinnedIdentityOffset = hasExpander
      ? hasSelectionColumn
      ? 'md:left-20'
      : 'md:left-10'
    : hasSelectionColumn
      ? 'md:left-10'
      : 'md:left-0';
  const selectionOffset = hasExpander ? 'md:left-10' : 'md:left-0';

  return (
    <div className={cn(
      'overflow-hidden rounded-2xl border bg-card shadow-sm shadow-foreground/[0.025]',
      compact && 'border-0 bg-transparent shadow-none md:overflow-hidden md:rounded-2xl md:border md:bg-card md:shadow-sm',
      className,
    )}>
      {bulkBar ? <div className={cn('border-b bg-muted/30 px-4 py-2.5', hideBulkBarOnMobile && 'hidden md:block')}>{bulkBar}</div> : null}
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
              {hasExpander ? <TableHead className="sticky left-0 z-30 w-10 bg-muted pr-1" aria-label="Expand" /> : null}
              {visibleColumns.map((column, index) => (
                <TableHead
                  key={column.key}
                  className={cn(
                    HEAD_ALIGN[column.align ?? 'left'],
                    column.className,
                    index === pinnedColumnIndex && cn('md:sticky md:z-20 md:bg-muted', pinnedIdentityOffset),
                    index === selectionColumnIndex && cn('md:sticky md:z-20 md:bg-muted', selectionOffset),
                  )}
                >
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
              const rowNavigates = Boolean(href) && !columns.some((column) => column.interactive || column.key === 'select');
              const rowKey = getRowKey(row);
              const cells = (
                <>
                  {visibleColumns.map((column, index) => (
                    <TableCell
                      key={column.key}
                      /*
                       * On a tablet the table scrolls sideways. Pinning the first
                       * non-selection column keeps the row's identity (the order
                       * number, the product) visible while figures scroll under
                       * it, so a number is never left without its subject.
                       */
                      className={cn(
                        CELL_ALIGN[column.align ?? 'left'],
                        column.className,
                        index === pinnedColumnIndex && cn('md:sticky md:z-10 md:bg-card', pinnedIdentityOffset),
                        index === selectionColumnIndex && cn('md:sticky md:z-10 md:bg-card', selectionOffset),
                      )}
                    >
                      {index === pinnedColumnIndex && rowNavigates && href && !column.interactive ? (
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
               * Compact detail is assembled here on the server. Only the
               * disclosure state crosses into the tiny client row component;
               * column renderers and feature logic remain server-side.
               */
              if (hasExpander) {
                const compactColumns = compact ? columns.filter((column) => column.hideInCompact && column.key !== 'select') : [];
                const detailSections: React.ReactNode[] = [];
                if (compactColumns.length > 0) {
                  detailSections.push(
                    <dl key="compact-fields" className="grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-3">
                      {compactColumns.map((column) => (
                        <div key={column.key} className="min-w-0 space-y-1">
                          <dt className="text-xs font-semibold uppercase tracking-[0.12em] text-muted-foreground">
                            {column.mobileLabel ?? column.header}
                          </dt>
                          <dd className={cn('min-w-0 break-words text-sm text-foreground', column.align === 'right' && 'tabular-nums')}>
                            {column.cell(row)}
                          </dd>
                        </div>
                      ))}
                    </dl>,
                  );
                }
                const customDetail = compactDetail?.(row);
                if (customDetail) detailSections.push(<div key="custom-detail">{customDetail}</div>);
                const expandedContent = expandRow?.content[rowKey];
                if (expandedContent) detailSections.push(<div key="expanded-content" className="border-t border-border/70 pt-3">{expandedContent}</div>);
                const detail = <div className="space-y-3">{detailSections}</div>;
                return (
                  <ExpandableRowPair
                    key={rowKey}
                    cells={cells}
                    detail={detail}
                    label={compactLabel?.(row) ?? 'record'}
                    columnCount={visibleColumns.length + 1}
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
      {/*
       * Mobile cards.
       *
       * This is a layout of its own, not the desktop table squeezed: the row's
       * identity gets a full-width header, and the remaining columns become
       * label/value pairs so a number is never unattributed. Columns marked
       * `hideOnMobile` move into a "More details" disclosure, so the compact
       * card stays readable without hiding the underlying data; row selection
       * and expandable detail remain available on the card.
       */}
      <div className={cn('md:hidden', mobileContainerClassName ?? (compact ? 'space-y-2 p-1 sm:space-y-3' : 'divide-y'))}>
        {rows.map((row) => {
          const rowKey = getRowKey(row);
          const interactive = columns.some((column) => column.interactive || column.key === 'select');
          const selectionColumn = hideSelectionOnMobile ? undefined : columns.find((column) => column.key === 'select');
          const hiddenColumns = columns.filter((column) => (column.hideOnMobile || (compact && column.hideInCompact)) && column.key !== 'select');
          const hiddenDetails = hiddenColumns.length > 0 ? (
            <dl className="grid grid-cols-2 gap-x-3 gap-y-2">
              {hiddenColumns.map((column) => (
                <div key={column.key} className="flex min-w-0 flex-col gap-0.5">
                  <dt className="text-xs uppercase tracking-wide text-muted-foreground">{column.mobileLabel ?? column.header}</dt>
                  <dd className={cn('min-w-0 break-words text-sm', column.align === 'right' && 'tabular-nums')}>{column.cell(row)}</dd>
                </div>
              ))}
            </dl>
          ) : null;
          const rowExpansion = mobileExpandRow ? mobileExpandRow(row) : expandRow?.content[rowKey];
          const customDetail = compactDetail?.(row);
          const expandedSections = [rowExpansion, customDetail].filter(Boolean);
          const expandedDetail = expandedSections.length > 0 ? (
            <div className="space-y-3">
              {expandedSections.map((section, index) => <div key={index}>{section}</div>)}
            </div>
          ) : null;
          const detail = hiddenDetails && expandedDetail ? (
            <div className="space-y-3">
              {hiddenDetails}
              <div className="border-t border-border/70 pt-3">{expandedDetail}</div>
            </div>
          ) : hiddenDetails ?? expandedDetail;
          const detailLabel = mobileDetailLabel ? mobileDetailLabel(row) : (expandRow?.labels?.[rowKey] ?? (hiddenDetails ? 'More details' : 'Show details'));
          const showAutoSelection = selectionColumn && !mobileCardRendersSelection;
          return (
            <MobileRow
              key={rowKey}
              href={interactive ? undefined : getRowHref?.(row)}
              /*
               * Hidden desktop columns remain available behind a mobile
               * disclosure instead of disappearing from the phone entirely.
               * Expandable row content is combined with the same panel.
               */
              detail={detail}
              detailLabel={detailLabel}
              className={mobileItemClassName ?? (compact ? 'overflow-hidden rounded-xl border bg-card shadow-sm shadow-foreground/[0.025]' : undefined)}
              disclosureClassName={mobileDisclosureClassName}
              disclosureOpenClassName={mobileDisclosureOpenClassName}
            >
              {mobileCard ? (
                showAutoSelection ? (
                  <div className="flex min-w-0 items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">{mobileCard(row)}</div>
                    <MobileSelectionControl row={row} column={selectionColumn} />
                  </div>
                ) : (
                  mobileCard(row)
                )
              ) : (
                <MobileColumns row={row} columns={columns} compact={compact} hideSelection={hideSelectionOnMobile} />
              )}
            </MobileRow>
          );
        })}
      </div>
      {footer ? <div className="border-t bg-muted/20 px-4 py-3">{footer}</div> : null}
    </div>
  );
}

export function TableSkeleton({ rows = 8, columns = 5 }: { rows?: number; columns?: number }) {
  return (
    <div className="overflow-hidden rounded-2xl border bg-card shadow-sm shadow-foreground/[0.025]">
      <div className="hidden space-y-4 p-4 md:block">
        <div className="flex items-center gap-4 border-b pb-3">
          {Array.from({ length: columns }).map((_, colIndex) => (
            <Skeleton key={colIndex} className={cn('h-3', colIndex === 0 ? 'w-32' : 'flex-1')} />
          ))}
        </div>
        {Array.from({ length: rows }).map((_, rowIndex) => (
          <div key={rowIndex} className="flex items-center gap-4">
            {Array.from({ length: columns }).map((__, colIndex) => (
              <Skeleton key={colIndex} className={cn('h-5', colIndex === 0 ? 'w-40' : 'flex-1')} />
            ))}
          </div>
        ))}
      </div>
      <div className="space-y-2 p-2 md:hidden">
        {Array.from({ length: Math.min(rows, 6) }).map((_, rowIndex) => (
          <div key={rowIndex} className="space-y-3 rounded-xl border p-4">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 flex-1 space-y-2">
                <Skeleton className="h-4 w-2/3" />
                <Skeleton className="h-3 w-1/3" />
              </div>
              <Skeleton className="h-6 w-16 rounded-full" />
            </div>
            <div className="grid grid-cols-2 gap-3">
              {Array.from({ length: Math.max(2, Math.min(columns - 1, 4)) }).map((__, colIndex) => (
                <div key={colIndex} className="space-y-1.5">
                  <Skeleton className="h-2.5 w-12" />
                  <Skeleton className="h-4 w-20" />
                </div>
              ))}
            </div>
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
 *
 * A row that can expand wraps its content in a disclosure instead, because the
 * toggle has to sit beside the content rather than inside the anchor.
 */
function MobileRow({
  href,
  detail,
  detailLabel,
  children,
  className,
  disclosureClassName,
  disclosureOpenClassName,
}: {
  href?: string;
  detail?: React.ReactNode;
  detailLabel?: string;
  children: React.ReactNode;
  className?: string;
  disclosureClassName?: string;
  disclosureOpenClassName?: string;
}) {
  if (detail) {
    return (
      <MobileDisclosure
        detail={detail}
        label={detailLabel ?? 'Show details'}
        className={cn('bg-card', className, disclosureClassName)}
        openClassName={disclosureOpenClassName}
      >
        {href ? (
          <Link href={href} className="mobile-data-card block space-y-1.5">
            {children}
          </Link>
        ) : (
          <div className="mobile-data-card space-y-1.5">{children}</div>
        )}
      </MobileDisclosure>
    );
  }
  const base = cn('mobile-data-card block space-y-1.5 p-4', className);
  if (!href) return <div className={base}>{children}</div>;
  return (
    <Link href={href} className={base}>
      {children}
    </Link>
  );
}

function MobileSelectionControl<T>({ row, column }: { row: T; column: Column<T> }) {
  return (
    <label className="flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-md hover:bg-accent" title="Select this row">
      {column.cell(row)}
    </label>
  );
}

/**
 * Renders a row's columns as a card: identity first, then the surviving
 * label/value pairs. A cell that is empty renders nothing rather than a dash
 * with an orphaned label.
 */
function MobileColumns<T>({ row, columns, compact, hideSelection }: { row: T; columns: Column<T>[]; compact: boolean; hideSelection: boolean }) {
  /*
   * The first cell that can carry the row's identity becomes the card header.
   * That is not always `columns[0]`: bulk selection sits first on some pages,
   * but it is a separate action and must remain reachable beside the identity.
   */
  const selection = hideSelection ? undefined : columns.find((column) => column.key === 'select');
  const isHidden = (column: Column<T>) => column.hideOnMobile || (compact && column.hideInCompact);
  const identity = columns.find((column) => !isHidden(column) && column.key !== 'select') ?? columns.find((column) => column.key !== 'select');
  const rest = columns.filter((column) => column !== identity && !isHidden(column) && column.key !== 'select');
  return (
    <>
      <div className="flex min-w-0 items-start justify-between gap-2">
        {identity ? <div className="min-w-0 flex-1 text-sm font-medium">{identity.cell(row)}</div> : null}
        {selection ? <MobileSelectionControl row={row} column={selection} /> : null}
      </div>
      {rest.length > 0 ? (
        <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 pt-1">
          {rest.map((column) => (
            <div key={column.key} className="flex min-w-0 flex-col gap-0.5">
              <dt className="text-xs uppercase tracking-wide text-muted-foreground">{column.mobileLabel ?? column.header}</dt>
              <dd className={cn('min-w-0 break-words text-sm', column.align === 'right' && 'tabular-nums')}>{column.cell(row)}</dd>
            </div>
          ))}
        </dl>
      ) : null}
    </>
  );
}
