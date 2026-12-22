import type { Metadata } from 'next';
import Link from 'next/link';
import { RotateCcw } from 'lucide-react';

import { PageHeader } from '@/components/shared/page-header';
import { DataTable, type Column } from '@/components/shared/data-table-shell';
import { ResponsiveFilters, FilterField } from '@/components/shared/responsive-filters';
import { StatusBadge } from '@/components/shared/status-badge';
import { Button } from '@/components/ui/button';
import { filterInputClass } from '@/components/shared/filters-bar';
import { listReturns } from '@/features/returns/server';
import { formatDateTime } from '@/lib/dates';
import { cn } from '@/lib/utils';
import { can, requirePermission } from '@/lib/auth/authorize';

export const metadata: Metadata = { title: 'Returns & exchanges' };

/**
 * A return is a line-status quantity now (§8–§12): there is no receipt
 * sub-table and no inspection lifecycle, so the stages mirror the line statuses
 * a returned quantity can occupy.
 */
const STAGES = [
  { key: 'ALL', label: 'All' },
  { key: 'RETURN_PROCESSING', label: 'In transit' },
  { key: 'RETURNED', label: 'Restocked' },
  { key: 'DAMAGED', label: 'Damaged' },
  { key: 'LOST', label: 'Lost' },
  { key: 'CANCELLED', label: 'Cancelled' },
];

const REASON_LABELS: Record<string, string> = {
  CUSTOMER_REJECTED: 'Customer rejected',
  WRONG_SIZE: 'Wrong size',
  DEFECTIVE: 'Defective',
  WRONG_ITEM: 'Wrong item',
  COURIER_RETURN: 'Courier return',
  OTHER: 'Other',
};

export default async function ReturnsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePermission('returns.view');
  const params = await searchParams;
  const first = (key: string) => (Array.isArray(params[key]) ? params[key]?.[0] : params[key]) ?? '';
  const status = first('status') || 'ALL';
  const q = first('q');
  const rows = await listReturns(user, { status, q });

  const columns: Column<(typeof rows)[number]>[] = [
    {
      key: 'return',
      header: 'Return',
      cell: (row) => (
        <div>
          <p className="font-mono text-sm font-medium">{row.code}</p>
          <p className="text-xs text-muted-foreground">{formatDateTime(row.createdAt)}</p>
        </div>
      ),
    },
    {
      key: 'order',
      header: 'Order',
      interactive: true,
      cell: (row) => (
        <div className="min-w-0">
          <Link href={`/orders/${row.order.id}`} className="font-mono text-sm underline-offset-2 hover:underline">
            {row.order.code}
          </Link>
          <p className="truncate text-xs text-muted-foreground">{row.order.customerName}</p>
        </div>
      ),
    },
    {
      key: 'item',
      header: 'Item',
      hideOnMobile: true,
      cell: (row) => (
        <div className="min-w-0">
          <p className="truncate text-sm">{row.orderLine.productTitle}</p>
          <p className="text-xs text-muted-foreground">
            {row.orderLine.variantLabel ? `${row.orderLine.variantLabel} · ` : ''}
            <span className="font-mono">{row.orderLine.sku}</span> × {row.quantity}
          </p>
        </div>
      ),
    },
    { key: 'reason', header: 'Reason', hideOnMobile: true, hideInCompact: true, cell: (row) => <span className="text-sm">{REASON_LABELS[row.reasonKind] ?? row.reasonKind}</span> },
    {
      key: 'quantity',
      header: 'Quantity',
      align: 'right',
      cell: (row) => <span className="text-sm font-medium tabular-nums">{row.quantity}</span>,
    },
    { key: 'status', header: 'Status', cell: (row) => <StatusBadge status={row.status} /> },
  ];

  return (
    <div className="space-y-4">
      <PageHeader
        title="Returns & exchanges"
        description="Returned quantities move through the order line's statuses; refunds are separate money documents."
        breadcrumbs={[{ label: 'Returns' }]}
      />

      <div className="scrollbar-thin -mx-1 hidden gap-1 overflow-x-auto px-1 pb-1 md:flex">
        {STAGES.map((stage) => (
          <Link
            key={stage.key}
            href={stage.key === 'ALL' ? '/returns' : `/returns?status=${stage.key}`}
            aria-current={status === stage.key ? 'page' : undefined}
            className={cn(
              'shrink-0 rounded-full border px-3 py-1 text-xs font-medium transition-colors',
              status === stage.key ? 'border-primary bg-primary text-primary-foreground' : 'bg-card hover:bg-accent',
            )}
          >
            {stage.label}
          </Link>
        ))}
      </div>

      <ResponsiveFilters defaultHeight={0.52}
        action="/returns"
        activeCount={status !== 'ALL' ? 1 : 0}
        clearHref="/returns"
        title="Filter returns"
        description="Narrow return history by line status."
        search={
          <form method="get" action="/returns" className="flex w-full items-center gap-2">
            {status !== 'ALL' ? <input type="hidden" name="status" value={status} /> : null}
            <div className="relative min-w-0 flex-1">
              <label htmlFor="q" className="sr-only">Search returns</label>
              <input id="q" name="q" defaultValue={q} placeholder="Search return or order number…" className={`${filterInputClass()} w-full`} />
            </div>
            <Button type="submit" size="sm" variant="secondary" className="shrink-0">Search</Button>
          </form>
        }
      >
        {q ? <input type="hidden" name="q" value={q} /> : null}
        <FilterField label="Status">
          <select id="status" name="status" defaultValue={status} className={`${filterInputClass()} w-full`}>
            {STAGES.map((stage) => <option key={stage.key} value={stage.key}>{stage.label}</option>)}
          </select>
        </FilterField>
      </ResponsiveFilters>

      <DataTable
        columns={columns}
        rows={rows}
        compact
        compactLabel={(row) => row.code}
        getRowKey={(row) => row.id}
        getRowHref={(row) => `/orders/${row.order.id}`}
        mobileCard={(row) => (
          <div className="space-y-2">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="font-mono text-sm font-semibold">{row.code}</p>
                <Link href={`/orders/${row.order.id}`} className="mt-0.5 block truncate text-xs text-muted-foreground underline-offset-2 hover:underline">
                  {row.order.code} · {row.order.customerName}
                </Link>
              </div>
              <StatusBadge status={row.status} />
            </div>
            <p className="truncate text-sm">{row.orderLine.productTitle}{row.orderLine.variantLabel ? ` · ${row.orderLine.variantLabel}` : ''}</p>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
              <span className="tabular-nums">Qty {row.quantity}</span>
              <span>{REASON_LABELS[row.reasonKind] ?? row.reasonKind}</span>
              <span>{row.orderLine.status.replaceAll('_', ' ').toLowerCase()}</span>
            </div>
            <p className="text-xs text-muted-foreground">{formatDateTime(row.createdAt)}</p>
          </div>
        )}
        emptyTitle={Boolean(q || (status && status !== 'ALL')) ? 'No returns match this view' : 'No returns yet'}
        emptyDescription={Boolean(q || (status && status !== 'ALL')) ? 'Nothing matches that search and status. Clear the filters to see every return.' : 'Returns start from a delivered order — open an order and start a return from there.'}
        emptyClearHref={Boolean(q || (status && status !== 'ALL')) ? '/returns' : null}
        emptyIcon={RotateCcw}
      />
    </div>
  );
}
