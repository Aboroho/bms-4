import Link from 'next/link';
import { cn } from '@/lib/utils';
import { EmptyState } from '@/components/ui/empty-state';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Skeleton } from '@/components/ui/skeleton';
import type { LucideIcon } from 'lucide-react';

export type Column<T> = {
  key: string;
  header: React.ReactNode;
  cell: (row: T) => React.ReactNode;
  className?: string;
  align?: 'left' | 'right' | 'center';
  hideOnMobile?: boolean;
};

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
}) {
  if (rows.length === 0) {
    return <EmptyState icon={emptyIcon} title={emptyTitle} description={emptyDescription} action={emptyAction} />;
  }
  return (
    <div className={cn('overflow-hidden rounded-xl border bg-card', className)}>
      {bulkBar ? <div className="border-b bg-muted/20 px-4 py-2">{bulkBar}</div> : null}
      {/* Desktop table */}
      <div className="hidden md:block">
        <Table>
          <TableHeader>
            <TableRow className="bg-muted/40 hover:bg-muted/40">
              {columns.map((column) => (
                <TableHead key={column.key} className={cn(column.align === 'right' && 'text-right', column.align === 'center' && 'text-center', column.className)}>
                  {column.header}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => {
              const href = getRowHref?.(row);
              return (
                <TableRow key={getRowKey(row)} className={cn(href && 'cursor-pointer')}>
                  {columns.map((column, index) => (
                    <TableCell key={column.key} className={cn(column.align === 'right' && 'text-right', column.align === 'center' && 'text-center', column.className)}>
                      {index === 0 && href ? (
                        <Link href={href} className="block focus-visible:underline" aria-label="Open record">
                          {column.cell(row)}
                        </Link>
                      ) : (
                        column.cell(row)
                      )}
                    </TableCell>
                  ))}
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
            <Link key={getRowKey(row)} href={getRowHref?.(row) ?? '#'} className="block space-y-1 p-4">
              {columns
                .filter((column) => !column.hideOnMobile)
                .map((column) => (
                  <div key={column.key} className="flex items-center justify-between gap-3 text-sm">
                    <span className="text-muted-foreground">{column.header}</span>
                    <span className="text-right">{column.cell(row)}</span>
                  </div>
                ))}
            </Link>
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
