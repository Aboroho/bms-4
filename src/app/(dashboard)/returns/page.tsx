import type { Metadata } from 'next';
import Link from 'next/link';
import { RotateCcw } from 'lucide-react';
import { requirePermission } from '@/lib/auth/session';
import { PageHeader } from '@/components/shared/page-header';
import { DataTable, type Column } from '@/components/shared/data-table-shell';
import { StatusBadge } from '@/components/shared/status-badge';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { filterInputClass } from '@/components/shared/filters-bar';
import { listReturns } from '@/features/returns/service';
import { formatDateTime } from '@/lib/dates';
import { cn } from '@/lib/utils';

export const metadata: Metadata = { title: 'Returns & exchanges' };

const STAGES = [
  { key: 'ALL', label: 'All' },
  { key: 'RETURN_PROCESSING', label: 'Expected / in transit' },
  { key: 'PARTIALLY_RECEIVED', label: 'Partly received' },
  { key: 'RECEIVED', label: 'Received' },
  { key: 'RESTOCKED', label: 'Restocked' },
  { key: 'DAMAGED', label: 'Damaged' },
  // Legacy records remain searchable while their previous inspection history is retained.
  { key: 'PENDING_INSPECTION', label: 'Legacy pending' },
  { key: 'PARTIALLY_INSPECTED', label: 'Legacy partial' },
  { key: 'INSPECTED', label: 'Legacy inspected' },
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
  await requirePermission('returns.manage');
  const params = await searchParams;
  const first = (key: string) => (Array.isArray(params[key]) ? params[key]?.[0] : params[key]) ?? '';
  const status = first('status') || 'ALL';
  const q = first('q');
  const rows = await listReturns({ status, q });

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
    { key: 'reason', header: 'Reason', hideOnMobile: true, cell: (row) => <span className="text-sm">{REASON_LABELS[row.reasonKind] ?? row.reasonKind}</span> },
    {
      key: 'stock',
      header: 'Expected · received · outstanding',
      align: 'center',
      cell: (row) => (
        <div className="space-y-1 text-xs tabular-nums">
          <p>{row.quantity} · {row.received} · <span className={row.outstanding ? 'text-warning-foreground dark:text-warning' : 'text-muted-foreground'}>{row.outstanding} left</span></p>
          <p><Badge variant="success">restocked {row.restockedQuantity}</Badge> <Badge variant="destructive">damaged {row.damagedQuantity}</Badge></p>
          {row.dispositionOutstanding > 0 ? <p className="text-warning-foreground dark:text-warning">legacy disposition pending {row.dispositionOutstanding}</p> : null}
        </div>
      ),
    },
    { key: 'status', header: 'Status', cell: (row) => <StatusBadge status={row.status} /> },
  ];

  return (
    <div className="space-y-4">
      <PageHeader
        title="Returns & exchanges"
        description="Track expected and received quantities, disposition returned units immediately, and record refunds separately."
        breadcrumbs={[{ label: 'Returns' }]}
      />

      <div className="scrollbar-thin -mx-1 flex gap-1 overflow-x-auto px-1 pb-1">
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

      <div className="flex flex-col gap-2 rounded-xl border bg-card p-3 sm:flex-row sm:items-center">
        <form method="get" action="/returns" className="flex w-full items-center gap-2">
          {status !== 'ALL' ? <input type="hidden" name="status" value={status} /> : null}
          <div className="relative min-w-0 flex-1">
            <label htmlFor="q" className="sr-only">Search returns</label>
            <input id="q" name="q" defaultValue={q} placeholder="Search return or order number…" className={`${filterInputClass()} w-full`} />
          </div>
          <Button type="submit" size="sm" variant="secondary" className="shrink-0">Search</Button>
          {q ? (
            <Button asChild type="button" variant="ghost" size="sm" className="shrink-0">
              <Link href={status !== 'ALL' ? `/returns?status=${status}` : '/returns'}>Clear</Link>
            </Button>
          ) : null}
        </form>
      </div>

      <DataTable
        columns={columns}
        rows={rows}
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
              <span className="tabular-nums">Received {row.received}</span>
              <span className={cn('tabular-nums', row.outstanding > 0 ? 'text-warning-foreground dark:text-warning' : '')}>{row.outstanding} left</span>
            </div>
            <p className="text-[11px] text-muted-foreground">{formatDateTime(row.createdAt)}</p>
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
