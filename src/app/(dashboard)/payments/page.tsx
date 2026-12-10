import type { Metadata } from 'next';
import Link from 'next/link';
import { Wallet } from 'lucide-react';
import { requirePermission } from '@/lib/auth/session';
import { PageHeader } from '@/components/shared/page-header';
import { DataTable, type Column } from '@/components/shared/data-table-shell';
import { Pagination } from '@/components/shared/pagination';
import { FiltersBar, filterInputClass, filterWidthClass } from '@/components/shared/filters-bar';
import { StatusBadge } from '@/components/shared/status-badge';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { AddPaymentDialog, PaymentWarningChips, SyncPaymentsDialog } from '@/features/payments/components/payment-sync-dialogs';
import { listCourierPayments, paymentProviders, paymentQuickCounts, paymentWarnings, type PaymentRow } from '@/features/payments/service';
import { availableProviders } from '@/integrations/courier';
import { formatMoney } from '@/lib/money';
import { formatDate } from '@/lib/dates';
import { cn } from '@/lib/utils';

export const metadata: Metadata = { title: 'Courier Payment' };

const PAGE_SIZE = 20;

/** Quick filters (spec 12.1) — the same slice of work each one selects. */
const QUICK_FILTERS: Array<{ key: string; label: string }> = [
  { key: '', label: 'All' },
  { key: 'UNVERIFIED', label: 'Unverified' },
  { key: 'UNPAID', label: 'Unpaid' },
  { key: 'PAID', label: 'Paid' },
  { key: 'WARNINGS', label: 'With warnings' },
];

const METHODS = ['Bank transfer', 'Cash', 'Cheque', 'Adjustment'];

export default async function CourierPaymentsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePermission('payments.view');
  const params = await searchParams;
  const first = (key: string) => (Array.isArray(params[key]) ? params[key]?.[0] : params[key]) ?? '';

  const q = first('q');
  const provider = first('provider');
  const status = first('status');
  const method = first('method');
  const matching = first('matching');
  const discrepancy = first('discrepancy');
  const createdFrom = first('createdFrom');
  const createdTo = first('createdTo');
  const paidFrom = first('paidFrom');
  const paidTo = first('paidTo');
  const quick = first('quick');
  const page = Math.max(1, Number(first('page') || 1));

  const filters = { q, provider, status, method, matching, discrepancy, createdFrom, createdTo, paidFrom, paidTo, quick };
  const [{ rows, total, totals }, providers, quickCounts] = await Promise.all([
    listCourierPayments({ ...filters, page, pageSize: PAGE_SIZE }),
    paymentProviders(),
    paymentQuickCounts(),
  ]);

  const canSync = user.isAdministrator || user.permissions.has('payments.sync');
  const canCreate = user.isAdministrator || user.permissions.has('payments.create');
  const paymentProvidersForDialogs = availableProviders().map((entry) => ({
    id: entry.info.id,
    name: entry.info.name,
    supportsPayments: Boolean(entry.fetchPayment),
  }));

  const query = (overrides: Record<string, string | undefined>) => {
    const search = new URLSearchParams();
    const base: Record<string, string | undefined> = { ...filters, ...overrides };
    for (const [key, value] of Object.entries(base)) if (value) search.set(key, value);
    return search;
  };
  const quickHref = (key: string) => {
    const search = query({ quick: key || undefined, page: undefined });
    return search.toString() ? `/payments?${search.toString()}` : '/payments';
  };
  const makeHref = (nextPage: number) => {
    const search = query({});
    search.set('page', String(nextPage));
    return `/payments?${search.toString()}`;
  };

  const columns: Column<PaymentRow>[] = [
    {
      key: 'payment',
      header: 'Payment ID',
      cell: (row) => (
        <div className="min-w-0">
          <Link href={`/payments/${row.id}`} className="font-mono text-sm font-medium hover:underline">
            {row.paymentId}
          </Link>
          <p className="text-xs text-muted-foreground">{row.provider}</p>
        </div>
      ),
    },
    { key: 'amount', header: 'Amount', align: 'right', cell: (row) => <span className="font-medium tabular-nums">{formatMoney(row.amount)}</span> },
    { key: 'method', header: 'Payment method', hideOnMobile: true, cell: (row) => <span className="text-sm">{row.method ?? '—'}</span> },
    { key: 'due', header: 'Due bills', align: 'right', hideOnMobile: true, cell: (row) => <span className="tabular-nums">{row.dueBills ?? '—'}</span> },
    { key: 'paidBills', header: 'Paid bills', align: 'right', hideOnMobile: true, cell: (row) => <span className="tabular-nums">{row.paidBills ?? '—'}</span> },
    {
      key: 'charges',
      header: 'Charges',
      align: 'right',
      hideOnMobile: true,
      cell: (row) => {
        const charges = Number(row.deliveryCharge ?? 0) + Number(row.codCharge ?? 0) + Number(row.otherCharge ?? 0) + Number(row.returnCharge ?? 0);
        return <span className="tabular-nums text-muted-foreground">{charges > 0 ? formatMoney(charges) : '—'}</span>;
      },
    },
    { key: 'status', header: 'Status', cell: (row) => <StatusBadge status={row.status} /> },
    { key: 'created', header: 'Created date', hideOnMobile: true, cell: (row) => <span className="text-xs">{formatDate(row.createdAt)}</span> },
    { key: 'paid', header: 'Paid date', hideOnMobile: true, cell: (row) => <span className="text-xs">{row.paidAt ? formatDate(row.paidAt) : '—'}</span> },
    { key: 'orders', header: 'Orders', align: 'right', cell: (row) => <span className="tabular-nums">{row._count.associations}</span> },
    { key: 'warnings', header: 'Warnings', cell: (row) => <PaymentWarningChips warnings={paymentWarnings(row)} /> },
    {
      key: 'actions',
      header: 'Actions',
      cell: (row) => (
        <div className="flex flex-wrap items-center gap-1">
          <Button asChild size="sm" variant="outline">
            <Link href={`/payments/${row.id}`}>View</Link>
          </Button>
          <Button asChild size="sm" variant="outline">
            <Link href={`/payments/${row.id}#match`}>Match Orders</Link>
          </Button>
          {!row.isVerified || row.status === 'UNVERIFIED' ? (
            <Button asChild size="sm" variant="secondary">
              <Link href={`/payments/${row.id}`}>Verify</Link>
            </Button>
          ) : null}
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-4">
      <PageHeader
        title="Courier Payment"
        description="Batches the couriers transfer to you. A batch never settles orders on its own — each order is matched to what the courier actually paid for it."
        breadcrumbs={[{ label: 'Courier Payment' }]}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {canSync ? <SyncPaymentsDialog providers={paymentProvidersForDialogs} /> : null}
            {canCreate ? <AddPaymentDialog providers={paymentProvidersForDialogs} /> : null}
          </div>
        }
      />

      {/* Quick filters (spec 12.1) */}
      <div className="scrollbar-thin -mx-1 flex gap-1 overflow-x-auto px-1 pb-1">
        {QUICK_FILTERS.map((entry) => {
          const active = quick === entry.key;
          const count = quickCounts[entry.key || 'ALL'] ?? 0;
          return (
            <Link
              key={entry.key || 'all'}
              href={quickHref(entry.key)}
              className={cn(
                'flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors',
                active ? 'border-primary bg-primary text-primary-foreground' : 'bg-card hover:bg-accent',
              )}
            >
              {entry.label}
              <span className={cn('rounded-full px-1.5 text-[10px] tabular-nums', active ? 'bg-primary-foreground/20' : 'bg-muted text-muted-foreground')}>{count}</span>
            </Link>
          );
        })}
      </div>

      <FiltersBar>
        <form method="get" action="/payments" className="flex flex-1 flex-wrap items-end gap-2">
          {quick ? <input type="hidden" name="quick" value={quick} /> : null}
          <div className="space-y-1">
            <label htmlFor="q" className="text-xs font-medium text-muted-foreground">
              Search
            </label>
            <input id="q" name="q" defaultValue={q} placeholder="Payment id, order no, consignment" className={`${filterInputClass()} ${filterWidthClass(230)}`} />
          </div>
          <div className="space-y-1">
            <label htmlFor="status" className="text-xs font-medium text-muted-foreground">
              Status
            </label>
            <select id="status" name="status" defaultValue={status} className={filterInputClass()}>
              <option value="">Any</option>
              <option value="UNVERIFIED">Pending / Unverified</option>
              <option value="UNPAID">Unpaid</option>
              <option value="PARTIAL">Partial</option>
              <option value="PAID">Paid</option>
              <option value="CANCELLED_PAYMENT">Cancelled</option>
            </select>
          </div>
          <div className="space-y-1">
            <label htmlFor="method" className="text-xs font-medium text-muted-foreground">
              Payment method
            </label>
            <select id="method" name="method" defaultValue={method} className={filterInputClass()}>
              <option value="">Any</option>
              {METHODS.map((entry) => (
                <option key={entry} value={entry}>
                  {entry}
                </option>
              ))}
            </select>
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
            <label htmlFor="matching" className="text-xs font-medium text-muted-foreground">
              Matching
            </label>
            <select id="matching" name="matching" defaultValue={matching} className={filterInputClass()}>
              <option value="">Any</option>
              <option value="MATCHED">Matched</option>
              <option value="UNMATCHED">Has unmatched</option>
            </select>
          </div>
          <div className="space-y-1">
            <label htmlFor="discrepancy" className="text-xs font-medium text-muted-foreground">
              Discrepancy
            </label>
            <select id="discrepancy" name="discrepancy" defaultValue={discrepancy} className={filterInputClass()}>
              <option value="">Any</option>
              <option value="ANY">Has discrepancy</option>
            </select>
          </div>
          <div className="space-y-1">
            <label htmlFor="createdFrom" className="text-xs font-medium text-muted-foreground">
              Created from
            </label>
            <input id="createdFrom" name="createdFrom" type="date" defaultValue={createdFrom} className={filterInputClass()} />
          </div>
          <div className="space-y-1">
            <label htmlFor="createdTo" className="text-xs font-medium text-muted-foreground">
              to
            </label>
            <input id="createdTo" name="createdTo" type="date" defaultValue={createdTo} className={filterInputClass()} />
          </div>
          <div className="space-y-1">
            <label htmlFor="paidFrom" className="text-xs font-medium text-muted-foreground">
              Paid from
            </label>
            <input id="paidFrom" name="paidFrom" type="date" defaultValue={paidFrom} className={filterInputClass()} />
          </div>
          <div className="space-y-1">
            <label htmlFor="paidTo" className="text-xs font-medium text-muted-foreground">
              to
            </label>
            <input id="paidTo" name="paidTo" type="date" defaultValue={paidTo} className={filterInputClass()} />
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
        emptyTitle={Boolean(q || status) ? 'No payments match this view' : 'No courier payments yet'}
        emptyDescription={Boolean(q || status) ? 'Nothing matches that search and status. Clear the filters to see every payment.' : 'Courier remittances land here to be matched against delivered orders.'}
        emptyClearHref={Boolean(q || provider || status || quick) ? '/payments' : null}
        emptyIcon={Wallet}
        emptyAction={
          canCreate ? (
            <Button asChild size="sm">
              <Link href="/payments?quick=UNVERIFIED">Show unverified</Link>
            </Button>
          ) : undefined
        }
        footer={<Pagination page={page} pageSize={PAGE_SIZE} total={total} makeHref={makeHref} />}
      />

      {quick === 'WARNINGS' ? (
        <Badge variant="warning" className="text-[11px]">
          Payments needing attention — unmatched references, unverified imports, or orders whose settlement does not agree with the batch.
        </Badge>
      ) : null}
    </div>
  );
}
