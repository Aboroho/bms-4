import type { Metadata } from 'next';
import Link from 'next/link';
import { Wallet } from 'lucide-react';
import { requirePermission } from '@/lib/auth/session';
import { PageHeader } from '@/components/shared/page-header';
import { DataTable, type Column } from '@/components/shared/data-table-shell';
import { Pagination } from '@/components/shared/pagination';
import { ResponsiveFilters, FilterField } from '@/components/shared/responsive-filters';
import { filterInputClass } from '@/components/shared/filters-bar';
import { StatusBadge } from '@/components/shared/status-badge';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { AddPaymentDialog, PaymentWarningChips } from '@/features/payments/ui/components//payment-sync-dialogs';
import { listCourierPayments, paymentProviders, paymentQuickCounts, paymentWarnings, type PaymentRow } from '@/features/payments/server';
import { availableProviders, providerSupportsPayments } from '@/integrations/courier';
import { dec, formatMoney } from '@/lib/money';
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

function receivedTotalSource(row: PaymentRow): string {
  if (row.apiTotalReceived !== null) return 'Courier API';
  return row.amount.greaterThan(0) ? 'Manual entry' : 'Not reported';
}

function collectedTotalSource(row: PaymentRow): string {
  return row.apiTotalCollected !== null ? 'Courier API' : 'Not reported';
}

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

  const canCreate = user.isAdministrator || user.permissions.has('payments.create');
  const paymentProvidersForDialogs = availableProviders().map((entry) => ({
    id: entry.info.id,
    name: entry.info.name,
    supportsPayments: providerSupportsPayments(entry),
  }));

  const query = (overrides: Record<string, string | undefined>) => {
    const search = new URLSearchParams();
    const base: Record<string, string | undefined> = { ...filters, ...overrides };
    for (const [key, value] of Object.entries(base)) if (value) search.set(key, value);
    return search;
  };

  const activeFilterCount = [quick, status, method, provider, matching, discrepancy, createdFrom, createdTo, paidFrom, paidTo].filter(Boolean).length;
  const clearHref = quick ? `/courier-payment?quick=${encodeURIComponent(quick)}` : '/courier-payment';
  const quickHref = (key: string) => {
    const search = query({ quick: key || undefined, page: undefined });
    return search.toString() ? `/courier-payment?${search.toString()}` : '/courier-payment';
  };
  const makeHref = (nextPage: number) => {
    const search = query({});
    search.set('page', String(nextPage));
    return `/courier-payment?${search.toString()}`;
  };

  const columns: Column<PaymentRow>[] = [
    {
      key: 'payment',
      header: 'Payment ID',
      cell: (row) => (
        <div className="min-w-0">
          <Link href={`/courier-payment/${row.id}`} className="font-mono text-sm font-medium hover:underline">
            {row.paymentId}
          </Link>
          <p className="text-xs text-muted-foreground">{row.provider}</p>
        </div>
      ),
    },
    {
      key: 'collected',
      header: 'Total collected',
      align: 'right',
      hideOnMobile: true,
      hideInCompact: true,
      cell: (row) => {
        const value = row.apiTotalCollected;
        const source = collectedTotalSource(row);
        return (
          <div className="text-right tabular-nums">
            <span className="font-medium">{value === null ? '—' : formatMoney(value)}</span>
            <span className="block text-xs text-muted-foreground">{source}</span>
          </div>
        );
      },
    },
    {
      key: 'received',
      header: 'Total received',
      align: 'right',
      cell: (row) => {
        const source = receivedTotalSource(row);
        return (
          <div className="text-right tabular-nums">
            <span className="font-medium">{formatMoney(row.apiTotalReceived ?? row.amount)}</span>
            <span className="block text-xs text-muted-foreground">{source}</span>
          </div>
        );
      },
    },
    { key: 'method', header: 'Payment method', hideOnMobile: true, hideInCompact: true, cell: (row) => <span className="text-sm">{row.method ?? '—'}</span> },
    { key: 'due', header: 'Due bills', align: 'right', hideOnMobile: true, hideInCompact: true, cell: (row) => <span className="tabular-nums">{row.dueBills ?? '—'}</span> },
    { key: 'paidBills', header: 'Paid bills', align: 'right', hideOnMobile: true, hideInCompact: true, cell: (row) => <span className="tabular-nums">{row.paidBills ?? '—'}</span> },
    {
      key: 'charges',
      header: 'Courier charges',
      align: 'right',
      hideOnMobile: true,
      hideInCompact: true,
      cell: (row) => {
        /*
         * Payment-level charges as the courier reported them. A fee the courier
         * never reported stays missing instead of being counted as zero, so a
         * partially reported statement is marked as a lower bound.
         */
        const parts = [row.deliveryCharge, row.codCharge, row.otherCharge, row.returnCharge];
        const reported = parts.filter((value): value is NonNullable<typeof value> => value !== null);
        if (reported.length === 0) return <span className="tabular-nums text-muted-foreground">—</span>;
        const total = reported.reduce((running, value) => running.plus(value), dec(0));
        const partial = reported.length < parts.length;
        return (
          <div className="text-right tabular-nums text-muted-foreground">
            <span>{`${partial ? '≥ ' : ''}${formatMoney(total)}`}</span>
            <span className="block text-xs">Courier API</span>
          </div>
        );
      },
    },
    {
      key: 'status',
      header: 'API status',
      cell: (row) => (
        <div className="space-y-1">
          <StatusBadge status={row.apiStatus} label={row.apiStatusLabel ?? row.apiStatus ?? 'Not reported'} />
          <p className="text-xs text-muted-foreground">Record: {row.status.toLowerCase().replaceAll('_', ' ')}</p>
        </div>
      ),
    },
    { key: 'created', header: 'API created date', hideOnMobile: true, hideInCompact: true, cell: (row) => <span className="text-xs">{row.apiCreatedAt ? formatDate(row.apiCreatedAt) : '—'}</span> },
    { key: 'ready', header: 'Ready date', hideOnMobile: true, hideInCompact: true, cell: (row) => <span className="text-xs">{row.apiReadyAt ? formatDate(row.apiReadyAt) : '—'}</span> },
    { key: 'paid', header: 'Paid date', hideOnMobile: true, hideInCompact: true, cell: (row) => <span className="text-xs">{row.paidAt ? formatDate(row.paidAt) : '—'}</span> },
    {
      key: 'orders',
      header: 'Matched / total',
      align: 'right',
      cell: (row) => (
        <div className="text-right tabular-nums">
          <span>{row.matchedOrderCount ?? row._count.associations} / {row.totalOrderCount ?? row._count.associations}</span>
          {(row.removedOrderCount ?? 0) > 0 ? <span className="block text-xs text-muted-foreground">{row.removedOrderCount} removed</span> : null}
          {(row.unmatchedOrderCount ?? 0) > 0 ? <span className="block text-xs text-warning">{row.unmatchedOrderCount} unmatched</span> : null}
        </div>
      ),
    },
    { key: 'warnings', header: 'Warnings', cell: (row) => <PaymentWarningChips warnings={paymentWarnings(row)} /> },
    {
      key: 'actions',
      header: 'Actions',
      interactive: true,
      cell: (row) => (
        <div className="flex flex-wrap items-center gap-1">
          <Button asChild size="sm" variant="outline">
            <Link href={`/courier-payment/${row.id}`}>View</Link>
          </Button>
          {!row.isVerified || row.status === 'UNVERIFIED' ? (
            <Button asChild size="sm" variant="secondary">
              <Link href={`/courier-payment/${row.id}`}>Verify</Link>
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
        description="Add a courier payment by the payment ID printed on the courier statement. The app fetches only that payment, then reconciles its consignments by exact consignment ID. Payment totals come from the courier API; order totals belong to Payment Batches."
        breadcrumbs={[{ label: 'Courier Payment' }]}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {canCreate ? <AddPaymentDialog providers={paymentProvidersForDialogs} /> : null}
          </div>
        }
      />

      {/* Quick filters (spec 12.1) */}
      <div className="scrollbar-thin -mx-1 hidden gap-1 overflow-x-auto px-1 pb-1 md:flex">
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
              <span className={cn('rounded-full px-1.5 text-xs tabular-nums', active ? 'bg-primary-foreground/20' : 'bg-muted text-muted-foreground')}>{count}</span>
            </Link>
          );
        })}
      </div>

      <ResponsiveFilters defaultHeight={0.68}
        action="/courier-payment"
        activeCount={activeFilterCount}
        clearHref={clearHref}
        title="Filter payments"
        description="Narrow courier payments by status, method, matching, and dates."
        search={
          <form method="get" action="/courier-payment" className="flex w-full items-center gap-2">
            {quick ? <input type="hidden" name="quick" value={quick} /> : null}
            {status ? <input type="hidden" name="status" value={status} /> : null}
            {method ? <input type="hidden" name="method" value={method} /> : null}
            {provider ? <input type="hidden" name="provider" value={provider} /> : null}
            {matching ? <input type="hidden" name="matching" value={matching} /> : null}
            {discrepancy ? <input type="hidden" name="discrepancy" value={discrepancy} /> : null}
            {createdFrom ? <input type="hidden" name="createdFrom" value={createdFrom} /> : null}
            {createdTo ? <input type="hidden" name="createdTo" value={createdTo} /> : null}
            {paidFrom ? <input type="hidden" name="paidFrom" value={paidFrom} /> : null}
            {paidTo ? <input type="hidden" name="paidTo" value={paidTo} /> : null}
            <div className="relative min-w-0 flex-1">
              <label htmlFor="q" className="sr-only">Search payments</label>
              <input id="q" name="q" defaultValue={q} placeholder="Search payment id, order no, consignment…" className={`${filterInputClass()} w-full`} />
            </div>
            <Button type="submit" size="sm" variant="secondary" className="shrink-0">Search</Button>
          </form>
        }
      >
        {q ? <input type="hidden" name="q" value={q} /> : null}
        <FilterField label="Quick view">
          <select id="quick" name="quick" defaultValue={quick} className={`${filterInputClass()} w-full`}>
            {QUICK_FILTERS.map((entry) => <option key={entry.key || 'all'} value={entry.key}>{entry.label}</option>)}
          </select>
        </FilterField>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <FilterField label="Status">
            <select id="status" name="status" defaultValue={status} className={`${filterInputClass()} w-full`}>
              <option value="">Any status</option>
              <option value="UNVERIFIED">Pending / Unverified</option>
              <option value="UNPAID">Unpaid</option>
              <option value="PARTIAL">Partial</option>
              <option value="PAID">Paid</option>
              <option value="CANCELLED_PAYMENT">Cancelled</option>
            </select>
          </FilterField>
          <FilterField label="Payment method">
            <select id="method" name="method" defaultValue={method} className={`${filterInputClass()} w-full`}>
              <option value="">Any method</option>
              {METHODS.map((entry) => (
                <option key={entry} value={entry}>{entry}</option>
              ))}
            </select>
          </FilterField>
          <FilterField label="Courier">
            <select id="provider" name="provider" defaultValue={provider} className={`${filterInputClass()} w-full`}>
              <option value="">Any courier</option>
              {providers.map((name) => (
                <option key={name} value={name}>{name}</option>
              ))}
            </select>
          </FilterField>
          <FilterField label="Matching">
            <select id="matching" name="matching" defaultValue={matching} className={`${filterInputClass()} w-full`}>
              <option value="">Any</option>
              <option value="MATCHED">Matched</option>
              <option value="UNMATCHED">Has unmatched</option>
            </select>
          </FilterField>
          <FilterField label="Discrepancy">
            <select id="discrepancy" name="discrepancy" defaultValue={discrepancy} className={`${filterInputClass()} w-full`}>
              <option value="">Any</option>
              <option value="ANY">Has discrepancy</option>
            </select>
          </FilterField>
        </div>
        <div className="space-y-2">
          <p className="text-xs font-medium text-muted-foreground">Created date</p>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <FilterField label="From">
              <input id="createdFrom" name="createdFrom" type="date" defaultValue={createdFrom} className={`${filterInputClass()} w-full`} />
            </FilterField>
            <FilterField label="To">
              <input id="createdTo" name="createdTo" type="date" defaultValue={createdTo} className={`${filterInputClass()} w-full`} />
            </FilterField>
          </div>
        </div>
        <div className="space-y-2">
          <p className="text-xs font-medium text-muted-foreground">Paid date</p>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <FilterField label="From">
              <input id="paidFrom" name="paidFrom" type="date" defaultValue={paidFrom} className={`${filterInputClass()} w-full`} />
            </FilterField>
            <FilterField label="To">
              <input id="paidTo" name="paidTo" type="date" defaultValue={paidTo} className={`${filterInputClass()} w-full`} />
            </FilterField>
          </div>
        </div>
      </ResponsiveFilters>
      {total > 0 ? (
        <p className="text-xs text-muted-foreground">
          Showing {total} batch(es) · received {formatMoney(totals._sum.amount ?? 0)} · unallocated {formatMoney(totals._sum.unallocatedAmount ?? 0)}
        </p>
      ) : null}

      <DataTable
        columns={columns}
        rows={rows}
        compact
        compactLabel={(row) => row.paymentId}
        getRowKey={(row) => row.id}
        mobileCard={(row) => {
          const warnings = paymentWarnings(row);
          const totalCollected = row.apiTotalCollected;
          const collectedSource = collectedTotalSource(row);
          const receivedSource = receivedTotalSource(row);
          return (
            <div className="space-y-2">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <Link href={`/courier-payment/${row.id}`} className="font-mono text-sm font-semibold underline-offset-4 hover:underline">
                    {row.paymentId}
                  </Link>
                  <p className="mt-0.5 text-xs text-muted-foreground">{row.provider}</p>
                </div>
                <div className="shrink-0 text-right">
                  <p className="text-sm font-semibold tabular-nums">Received {formatMoney(row.apiTotalReceived ?? row.amount)}</p>
                  <p className="text-xs text-muted-foreground">{receivedSource}</p>
                  <p className="mt-1 text-xs tabular-nums text-muted-foreground">Collected {totalCollected === null ? '—' : formatMoney(totalCollected)}</p>
                  <p className="text-xs text-muted-foreground">{collectedSource}</p>
                  <div className="mt-1 space-y-1">
                    <StatusBadge status={row.apiStatus} label={row.apiStatusLabel ?? row.apiStatus ?? 'Not reported'} />
                    <p className="text-xs text-muted-foreground">Record: {row.status.toLowerCase().replaceAll('_', ' ')}</p>
                  </div>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                <span>{row.totalOrderCount ?? row._count.associations} total consignments</span>
                <span>{row.matchedOrderCount ?? row._count.associations} matched</span>
                {(row.removedOrderCount ?? 0) > 0 ? <span>{row.removedOrderCount} removed</span> : null}
                {(row.unmatchedOrderCount ?? 0) > 0 ? <span>{row.unmatchedOrderCount} unmatched</span> : null}
                {row.apiCreatedAt ? <span>API created {formatDate(row.apiCreatedAt)}</span> : null}
                {row.apiReadyAt ? <span>Ready {formatDate(row.apiReadyAt)}</span> : null}
                {row.paidAt ? <span>Paid {formatDate(row.paidAt)}</span> : null}
                <span>Record created {formatDate(row.createdAt)}</span>
                {row.method ? <span>{row.method}</span> : null}
              </div>
              {warnings.length > 0 ? <PaymentWarningChips warnings={warnings} /> : null}
              <div className="flex flex-wrap gap-1.5 pt-0.5">
                <Button asChild size="sm" variant="outline"><Link href={`/courier-payment/${row.id}`}>View</Link></Button>
                {!row.isVerified || row.status === 'UNVERIFIED' ? (
                  <Button asChild size="sm" variant="secondary"><Link href={`/courier-payment/${row.id}`}>Verify</Link></Button>
                ) : null}
              </div>
            </div>
          );
        }}
        emptyTitle={Boolean(q || status) ? 'No payments match this view' : 'No courier payments yet'}
        emptyDescription={Boolean(q || status) ? 'Nothing matches that search and status. Clear the filters to see every payment.' : 'Courier remittances are automatically matched to orders using exact consignment IDs.'}
        emptyClearHref={Boolean(q || provider || status || quick) ? '/courier-payment' : null}
        emptyIcon={Wallet}
        emptyAction={
          canCreate ? (
            <Button asChild size="sm">
              <Link href="/courier-payment?quick=UNVERIFIED">Show unverified</Link>
            </Button>
          ) : undefined
        }
        footer={<Pagination page={page} pageSize={PAGE_SIZE} total={total} makeHref={makeHref} />}
      />

      {quick === 'WARNINGS' ? (
        <Badge variant="warning" className="text-xs">
          Payments needing attention — unmatched courier rows, unverified imports, or orders whose settlement does not agree with the batch.
        </Badge>
      ) : null}
    </div>
  );
}
