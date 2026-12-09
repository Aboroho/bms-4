import type { Metadata } from 'next';
import { Wallet } from 'lucide-react';
import { requirePermission } from '@/lib/auth/session';
import { PageHeader } from '@/components/shared/page-header';
import { DataTable, type Column } from '@/components/shared/data-table-shell';
import { Pagination } from '@/components/shared/pagination';
import { FiltersBar, filterInputClass } from '@/components/shared/filters-bar';
import { StatCard } from '@/components/shared/stat-card';
import { StatusBadge } from '@/components/shared/status-badge';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { RecordPaymentDialog } from '@/features/payments/components/record-payment-dialog';
import { listCourierPayments, paymentProviders, unsettledSummary, type PaymentRow } from '@/features/payments/service';
import { formatMoney } from '@/lib/money';
import { formatDate } from '@/lib/dates';

export const metadata: Metadata = { title: 'Courier payments' };

const PAGE_SIZE = 20;

export default async function PaymentsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePermission('payments.view');
  const params = await searchParams;
  const first = (key: string) => (Array.isArray(params[key]) ? params[key]?.[0] : params[key]) ?? '';
  const q = first('q');
  const provider = first('provider');
  const status = first('status');
  const page = Math.max(1, Number(first('page') || 1));

  const [{ rows, total, totals }, providers, summary] = await Promise.all([
    listCourierPayments({ q, provider, status, page, pageSize: PAGE_SIZE }),
    paymentProviders(),
    unsettledSummary(),
  ]);
  const canRecord = user.isAdministrator || user.permissions.has('payments.create');
  const outstanding = summary.received.minus(summary.matched);
  const makeHref = (nextPage: number) => {
    const search = new URLSearchParams();
    if (q) search.set('q', q);
    if (provider) search.set('provider', provider);
    if (status) search.set('status', status);
    search.set('page', String(nextPage));
    return `/payments?${search.toString()}`;
  };

  const columns: Column<PaymentRow>[] = [
    {
      key: 'payment',
      header: 'Batch',
      cell: (row) => (
        <div>
          <p className="text-sm font-medium">{row.provider}</p>
          <p className="font-mono text-xs text-muted-foreground">{row.paymentId}</p>
        </div>
      ),
    },
    { key: 'paidAt', header: 'Paid on', cell: (row) => <span className="text-sm">{row.paidAt ? formatDate(row.paidAt) : '—'}</span>, hideOnMobile: true },
    { key: 'amount', header: 'Received', align: 'right', cell: (row) => <span className="font-medium tabular-nums">{formatMoney(row.amount)}</span> },
    {
      key: 'deductions',
      header: 'Kept by courier',
      align: 'right',
      hideOnMobile: true,
      cell: (row) => {
        const deductions = Number(row.deliveryCharge ?? 0) + Number(row.codCharge ?? 0) + Number(row.otherCharge ?? 0) + Number(row.returnCharge ?? 0);
        return <span className="tabular-nums text-muted-foreground">{deductions > 0 ? formatMoney(deductions) : '—'}</span>;
      },
    },
    {
      key: 'open',
      header: 'Unmatched',
      align: 'right',
      cell: (row) => (
        <div className="flex flex-col items-end gap-0.5">
          <span className={`tabular-nums ${row.unallocatedAmount && Number(row.unallocatedAmount) > 0 ? 'font-medium text-warning-foreground dark:text-warning' : 'text-muted-foreground'}`}>
            {formatMoney(row.unallocatedAmount ?? 0)}
          </span>
          <span className="text-[11px] text-muted-foreground">{row._count.associations} order(s)</span>
        </div>
      ),
    },
    { key: 'status', header: 'Status', cell: (row) => (row.isVerified ? <Badge variant="success">Reconciled</Badge> : <StatusBadge status="UNPAID" />) },
  ];

  return (
    <div className="space-y-4">
      <PageHeader
        title="Courier payments"
        description="Batches the couriers transfer to you. Recording a batch does not settle orders — each order is matched to the amount the courier actually paid for it."
        breadcrumbs={[{ label: 'Payments' }]}
        actions={canRecord ? <RecordPaymentDialog providers={providers} /> : undefined}
      />

      <div className="grid gap-3 sm:grid-cols-3">
        <StatCard label="Received from couriers" value={formatMoney(summary.received)} icon={Wallet} hint="All recorded batches" />
        <StatCard label="Matched to orders" value={formatMoney(summary.matched)} tone="success" hint="Order settlement totals" />
        <StatCard
          label="Still unmatched"
          value={formatMoney(outstanding)}
          tone={outstanding.greaterThan(0) ? 'warning' : 'default'}
          hint={outstanding.greaterThan(0) ? 'Money received without an order match' : 'Every batch is fully matched'}
        />
      </div>

      <FiltersBar>
        <form method="get" action="/payments" className="flex flex-1 flex-wrap items-end gap-2">
          <div className="space-y-1">
            <label htmlFor="q" className="text-xs font-medium text-muted-foreground">
              Search
            </label>
            <input id="q" name="q" defaultValue={q} placeholder="Payment id or courier" className={`${filterInputClass()} w-[220px]`} />
          </div>
          <div className="space-y-1">
            <label htmlFor="provider" className="text-xs font-medium text-muted-foreground">
              Courier
            </label>
            <select id="provider" name="provider" defaultValue={provider} className={filterInputClass()}>
              <option value="">Any</option>
              {providers.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <label htmlFor="status" className="text-xs font-medium text-muted-foreground">
              Status
            </label>
            <select id="status" name="status" defaultValue={status} className={filterInputClass()}>
              <option value="">Any</option>
              <option value="PAID">Paid</option>
              <option value="PARTIAL">Partial</option>
              <option value="CANCELLED_PAYMENT">Cancelled</option>
            </select>
          </div>
          <Button type="submit" size="sm" variant="secondary">
            Apply
          </Button>
        </form>
      </FiltersBar>

      {total > 0 ? (
        <p className="text-xs text-muted-foreground">
          Showing {total} batch(es) · received {formatMoney(totals._sum.amount ?? 0)} · unmatched {formatMoney(totals._sum.unallocatedAmount ?? 0)}
        </p>
      ) : null}

      <DataTable
        columns={columns}
        rows={rows}
        getRowKey={(row) => row.id}
        getRowHref={(row) => `/payments/${row.id}`}
        emptyTitle="No courier payments yet"
        emptyDescription={q || provider || status ? 'Try clearing the filters.' : 'Record the next transfer a courier makes and match its orders here.'}
        emptyIcon={Wallet}
        emptyAction={canRecord ? <RecordPaymentDialog providers={providers} /> : undefined}
        footer={<Pagination page={page} pageSize={PAGE_SIZE} total={total} makeHref={makeHref} />}
      />
    </div>
  );
}
