import type { Metadata } from 'next';
import Link from 'next/link';
import { Plus, ShoppingBag } from 'lucide-react';
import type { OrderInternalStatus } from '@prisma/client';
import { requirePermission, getStoreContext } from '@/lib/auth/session';
import { PageHeader } from '@/components/shared/page-header';
import { DataTable, type Column } from '@/components/shared/data-table-shell';
import { Pagination } from '@/components/shared/pagination';
import { FiltersBar, filterInputClass } from '@/components/shared/filters-bar';
import { StatusBadge } from '@/components/shared/status-badge';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { listOrders, orderStatusCounts } from '@/features/orders/service';
import { INTERNAL_STATUS_LABELS } from '@/features/orders/status';
import { formatMoney } from '@/lib/money';
import { formatDate } from '@/lib/dates';
import { formatPhone } from '@/lib/validation/phone';
import { cn } from '@/lib/utils';

export const metadata: Metadata = { title: 'Orders' };

const PAGE_SIZE = 25;

const STAGES: Array<{ key: string; label: string; statuses: OrderInternalStatus[] }> = [
  { key: 'all', label: 'All', statuses: [] },
  { key: 'new', label: 'New', statuses: ['PENDING'] },
  { key: 'preorder', label: 'Pre-order', statuses: ['PRE_ORDER'] },
  { key: 'hold', label: 'On hold', statuses: ['ON_HOLD'] },
  { key: 'confirmed', label: 'Confirmed', statuses: ['CONFIRMED'] },
  { key: 'ready', label: 'Ready', statuses: ['READY_TO_DISPATCH'] },
  { key: 'dispatched', label: 'Dispatched', statuses: ['DISPATCHED'] },
  { key: 'delivered', label: 'Delivered', statuses: ['DELIVERED', 'PARTIALLY_DELIVERED'] },
  { key: 'returns', label: 'Returns', statuses: ['RETURN_PROCESSING', 'RETURNED', 'DAMAGED'] },
  { key: 'exchange', label: 'Exchange', statuses: ['EXCHANGE_PROCESSING', 'PARTIALLY_EXCHANGED', 'EXCHANGED'] },
  { key: 'cancelled', label: 'Cancelled', statuses: ['CANCELLED'] },
];

export default async function OrdersPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePermission('orders.view');
  const context = await getStoreContext();
  const params = await searchParams;
  const first = (key: string) => (Array.isArray(params[key]) ? params[key]?.[0] : params[key]) ?? '';
  const q = first('q');
  const stage = first('stage') || 'all';
  const courier = first('courier');
  const settlement = first('settlement');
  const flag = first('flag');
  const page = Math.max(1, Number(first('page') || 1));
  const stageDef = STAGES.find((candidate) => candidate.key === stage) ?? STAGES[0];
  const status = stageDef.statuses.length === 1 ? stageDef.statuses[0] : 'ALL';

  const storeId = context.isAllStores ? null : context.activeStoreId;
  const [{ rows, total }, counts] = await Promise.all([
    listOrders({
      q,
      status: status as OrderInternalStatus | 'ALL',
      courierStatus: courier || undefined,
      settlement: settlement || undefined,
      flag: flag || undefined,
      storeId,
      page,
      pageSize: PAGE_SIZE,
    }),
    orderStatusCounts(storeId),
  ]);

  const makeHref = (nextPage: number) => {
    const search = new URLSearchParams();
    if (q) search.set('q', q);
    if (stage !== 'all') search.set('stage', stage);
    if (courier) search.set('courier', courier);
    if (settlement) search.set('settlement', settlement);
    if (flag) search.set('flag', flag);
    search.set('page', String(nextPage));
    return `/orders?${search.toString()}`;
  };
  const stageHref = (key: string) => {
    const search = new URLSearchParams();
    if (q) search.set('q', q);
    if (key !== 'all') search.set('stage', key);
    return `/orders?${search.toString()}`;
  };

  const columns: Column<(typeof rows)[number]>[] = [
    {
      key: 'order',
      header: 'Order',
      cell: (row) => (
        <div>
          <p className="font-mono text-sm font-medium">
            {row.code}
            {row.isExchange ? <Badge variant="info" className="ml-1.5">Exchange</Badge> : null}
          </p>
          <p className="text-xs text-muted-foreground">
            {row.store.name} · {formatDate(row.orderDate)}
          </p>
        </div>
      ),
    },
    {
      key: 'customer',
      header: 'Customer',
      cell: (row) => (
        <div className="min-w-0">
          <p className="truncate text-sm font-medium">{row.customerName}</p>
          <p className="text-xs tabular-nums text-muted-foreground">{formatPhone(row.customerPhone)}</p>
        </div>
      ),
    },
    {
      key: 'items',
      header: 'Items',
      align: 'center',
      cell: (row) => (
        <span className="text-sm tabular-nums">
          {row.lines.reduce((sum, line) => sum + line.quantity, 0)}
          <span className="text-muted-foreground"> ({row.lines.length})</span>
        </span>
      ),
      hideOnMobile: true,
    },
    { key: 'internal', header: 'Internal', cell: (row) => <StatusBadge status={row.internalStatus} /> },
    { key: 'courier', header: 'Courier', cell: (row) => <StatusBadge status={row.courierStatus} />, hideOnMobile: true },
    { key: 'settlement', header: 'Settlement', cell: (row) => <StatusBadge status={row.settlementStatus} />, hideOnMobile: true },
    { key: 'total', header: 'Collectable', align: 'right', cell: (row) => <span className="font-medium tabular-nums">{formatMoney(row.customerCollectable)}</span> },
  ];

  return (
    <div className="space-y-4">
      <PageHeader
        title="Orders"
        description="Internal, courier and settlement statuses move independently — a delivered consignment never silently settles an order."
        breadcrumbs={[{ label: 'Orders' }]}
        actions={
          user.permissions.has('orders.create') || user.isAdministrator ? (
            <Button asChild>
              <Link href="/orders/new">
                <Plus className="size-4" /> Create order
              </Link>
            </Button>
          ) : undefined
        }
      />

      <div className="scrollbar-thin -mx-1 flex gap-1 overflow-x-auto px-1 pb-1">
        {STAGES.map((stageItem) => {
          const count = stageItem.key === 'all' ? Object.values(counts).reduce((sum, value) => sum + value, 0) : stageItem.statuses.reduce((sum, statusKey) => sum + (counts[statusKey] ?? 0), 0);
          return (
            <Link
              key={stageItem.key}
              href={stageHref(stageItem.key)}
              aria-current={stage === stageItem.key ? 'page' : undefined}
              className={cn(
                'flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors',
                stage === stageItem.key ? 'border-primary bg-primary text-primary-foreground' : 'bg-card hover:bg-accent',
              )}
            >
              {stageItem.label}
              <span className={cn('rounded-full px-1.5 text-[10px] tabular-nums', stage === stageItem.key ? 'bg-primary-foreground/20' : 'bg-muted text-muted-foreground')}>{count}</span>
            </Link>
          );
        })}
      </div>

      <FiltersBar>
        <form method="get" action="/orders" className="flex flex-1 flex-wrap items-end gap-2">
          {stage !== 'all' ? <input type="hidden" name="stage" value={stage} /> : null}
          <div className="space-y-1">
            <label htmlFor="q" className="text-xs font-medium text-muted-foreground">
              Search
            </label>
            <input id="q" name="q" defaultValue={q} placeholder="Order no, name or phone" className={`${filterInputClass()} w-[230px]`} />
          </div>
          <div className="space-y-1">
            <label htmlFor="courier" className="text-xs font-medium text-muted-foreground">
              Courier
            </label>
            <select id="courier" name="courier" defaultValue={courier} className={filterInputClass()}>
              <option value="">Any</option>
              <option value="NOT_BOOKED">Not booked</option>
              <option value="BOOKED">Booked</option>
              <option value="IN_TRANSIT">In transit</option>
              <option value="DELIVERED">Delivered</option>
              <option value="PARTIAL_DELIVERED">Partially delivered</option>
              <option value="RETURNED">Returned</option>
              <option value="CANCELLED">Cancelled</option>
              <option value="UNKNOWN">Unknown</option>
            </select>
          </div>
          <div className="space-y-1">
            <label htmlFor="settlement" className="text-xs font-medium text-muted-foreground">
              Settlement
            </label>
            <select id="settlement" name="settlement" defaultValue={settlement} className={filterInputClass()}>
              <option value="">Any</option>
              <option value="UNSETTLED">Unsettled</option>
              <option value="IN_PAYMENT">In payment</option>
              <option value="SETTLED">Settled</option>
              <option value="NOT_APPLICABLE">Not applicable</option>
            </select>
          </div>
          <Button type="submit" size="sm" variant="secondary">
            Apply
          </Button>
          {flag ? (
            <Badge variant="warning" className="mb-1">
              Filtered: {flag.replaceAll('_', ' ')}
            </Badge>
          ) : null}
        </form>
      </FiltersBar>

      {total > 0 ? (
        <p className="text-xs text-muted-foreground">
          {total} order(s) · stages: {Object.entries(counts).filter(([, value]) => value > 0).map(([key, value]) => `${INTERNAL_STATUS_LABELS[key as OrderInternalStatus] ?? key} ${value}`).join(' · ')}
        </p>
      ) : null}

      <DataTable
        columns={columns}
        rows={rows}
        getRowKey={(row) => row.id}
        getRowHref={(row) => `/orders/${row.id}`}
        emptyTitle="No orders here"
        emptyDescription={q || stage !== 'all' || courier || settlement || flag ? 'Try clearing filters or another stage.' : 'Create your first order to start tracking sales.'}
        emptyIcon={ShoppingBag}
        emptyAction={
          user.permissions.has('orders.create') || user.isAdministrator ? (
            <Button asChild size="sm">
              <Link href="/orders/new">Create order</Link>
            </Button>
          ) : undefined
        }
        footer={<Pagination page={page} pageSize={PAGE_SIZE} total={total} makeHref={makeHref} />}
      />
    </div>
  );
}
