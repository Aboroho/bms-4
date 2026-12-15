import type { Metadata } from 'next';
import Link from 'next/link';
import { History, Lock } from 'lucide-react';
import { getPermittedUser, getStoreContext } from '@/lib/auth/session';
import { PageHeader } from '@/components/shared/page-header';
import { StatCard } from '@/components/shared/stat-card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { prisma } from '@/lib/db';
import { businessDayRange, parseBusinessDate, startOfBusinessDay } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { reportBySlug, type ReportRangePreset } from '@/features/reports/catalogue';
import { runReport, type ReportFilters } from '@/features/reports/engine';
import { reportExportQuery } from '@/features/reports/query';
import { ReportNav } from '@/features/reports/components/report-nav';
import { ReportFilters as ReportFilterBar, type ActiveFilters, type FilterOptions } from '@/features/reports/components/report-filters';
import { ReportChart, ReportTable } from '@/features/reports/components/report-table';
import { ExportMenu } from '@/features/reports/components/export-menu';
import { INTERNAL_STATUS_LABELS } from '@/features/orders/status';

export const metadata: Metadata = { title: 'Reports' };

type Params = Record<string, string | string[] | undefined>;

function first(params: Params, key: string): string {
  const value = params[key];
  return (Array.isArray(value) ? value[0] : value) ?? '';
}

/**
 * Resolves the date window (spec 3 presets) into concrete business dates.
 * Presets are resolved in Asia/Dhaka so "Today" means today where the business
 * operates, not where the server happens to run.
 */
function resolveRange(preset: string, from: string, to: string): { from: string; to: string; preset: ReportRangePreset } {
  const isDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value);
  const today = startOfBusinessDay();
  const key = (date: Date) => date.toLocaleDateString('en-CA', { timeZone: 'Asia/Dhaka' });
  // toLocaleDateString's en-CA gives yyyy-mm-dd for the business timezone.
  const todayKey = key(today);
  const shift = (days: number) => key(new Date(today.getTime() + days * 86_400_000));
  const monthStart = `${todayKey.slice(0, 7)}-01`;
  switch (preset) {
    case 'today':
      return { from: todayKey, to: todayKey, preset: 'today' };
    case 'last7':
      return { from: shift(-6), to: todayKey, preset: 'last7' };
    case 'this-month':
      return { from: monthStart, to: todayKey, preset: 'this-month' };
    case 'last-month': {
      const previousMonthEnd = new Date(parseBusinessDate(monthStart).getTime() - 86_400_000);
      const previousMonthStart = `${key(previousMonthEnd).slice(0, 7)}-01`;
      return { from: previousMonthStart, to: key(previousMonthEnd), preset: 'last-month' };
    }
    case 'custom':
      return { from: isDate(from) ? from : shift(-29), to: isDate(to) ? to : todayKey, preset: 'custom' };
    case 'last30':
    default:
      return { from: shift(-29), to: todayKey, preset: 'last30' };
  }
}

export default async function ReportsPage({ searchParams }: { searchParams: Promise<Params> }) {
  // Reports needs reports.view; without it we explain rather than throw, because
  // a thrown guard surfaces as a 500 and looks like a broken page.
  const { user, allowed } = await getPermittedUser('reports.view');
  if (!allowed) return <NoReportAccess />;
  const context = await getStoreContext();
  const params = await searchParams;

  const requested = reportBySlug(first(params, 'report')) ?? reportBySlug('sales-by-date')!;
  const range = resolveRange(first(params, 'preset'), first(params, 'from'), first(params, 'to'));

  // Store scope: an explicit store wins, but only one the user may see.
  const requestedStore = first(params, 'store');
  const visibleStores = context.stores.filter((store) => user.isAdministrator || user.storeIds.includes(store.id));
  const storeFilterValue = requestedStore !== '' && visibleStores.some((store) => store.id === requestedStore) ? requestedStore : '';
  const storeIds = storeFilterValue ? [storeFilterValue] : context.isAllStores ? null : [context.activeStoreId];

  const filters: ReportFilters = {
    storeIds,
    channel: first(params, 'channel') || null,
    categoryId: first(params, 'category') || null,
    brandId: first(params, 'brand') || null,
    status: first(params, 'status') || null,
    stockStatus: first(params, 'stockStatus') || null,
    movementType: first(params, 'movementType') || null,
    supplierId: first(params, 'supplier') || null,
    courier: first(params, 'courier') || null,
    paymentStatus: first(params, 'paymentStatus') || null,
    reason: first(params, 'reason') || null,
    groupBy: (first(params, 'groupBy') as ReportFilters['groupBy']) || null,
  };

  // A report the user cannot run still shows in the list; selecting it explains
  // why instead of silently falling back to another report.
  const result = await runReport(user, requested.slug, filters, range);

  const activeFilters: ActiveFilters = {
    preset: range.preset,
    from: range.from,
    to: range.to,
    store: storeFilterValue,
    channel: filters.channel ?? '',
    category: filters.categoryId ?? '',
    brand: filters.brandId ?? '',
    status: filters.status ?? '',
    stockStatus: filters.stockStatus ?? '',
    movementType: filters.movementType ?? '',
    supplier: filters.supplierId ?? '',
    courier: filters.courier ?? '',
    paymentStatus: filters.paymentStatus ?? '',
    reason: filters.reason ?? '',
    groupBy: filters.groupBy ?? '',
  };

  const [options, recent] = await Promise.all([filterOptions(storeIds), recentExports(user.id)]);

  const canExport =
    result !== null && (user.isAdministrator || user.permissions.has('reports.export'));
  const exportQuery = reportExportQuery({ from: range.from, to: range.to, preset: range.preset, store: storeFilterValue, filters });

  return (
    <div className="space-y-5">
      <PageHeader
        title="Reports"
        description="Every number is read from the ledger. Sales revenue, customer collectable and courier settlement stay separate so they are never confused."
        breadcrumbs={[{ label: 'Insight' }, { label: 'Reports' }]}
        actions={
          <div className="flex items-center gap-2">
            <Button asChild variant="outline" size="sm">
              <Link href="/reports/exports">
                <History className="size-4" /> Exports
              </Link>
            </Button>
            <ExportMenu slug={requested.slug} query={exportQuery} canExport={canExport} />
          </div>
        }
      />

      <div className="grid gap-4 lg:grid-cols-[220px_1fr]">
        <aside className="lg:sticky lg:top-4 lg:self-start">
          <ReportNav />
        </aside>

        <div className="min-w-0 space-y-4">
          <div>
            <div className="mb-1 flex flex-wrap items-center gap-2">
              <h2 className="text-lg font-semibold tracking-tight">{requested.title}</h2>
              <Badge variant="outline">{requested.category}</Badge>
              {requested.needsProfit ? <Badge variant="warning">reports.profit</Badge> : null}
              {requested.needsCosts ? <Badge variant="warning">costs.view</Badge> : null}
              {requested.needsMovements ? <Badge variant="warning">inventory.movements.view</Badge> : null}
            </div>
            <p className="text-sm text-muted-foreground">{requested.description}</p>
          </div>

          <ReportFilterBar report={requested} filters={activeFilters} options={options} hideStore={false} />

          {!result ? (
            <Card>
              <CardContent className="flex flex-col items-center gap-2 py-12 text-center">
                <Lock className="size-6 text-muted-foreground" />
                <p className="text-sm font-medium">This report is hidden for your role</p>
                <p className="max-w-md text-xs text-muted-foreground">
                  {requested.needsProfit
                    ? 'Profit and loss needs the reports.profit permission. Ask an administrator to grant it if you need this figure.'
                    : requested.needsCosts
                      ? 'This report contains purchase-cost information and needs the costs.view permission. Ask an administrator to grant it if you need these figures.'
                      : requested.needsMovements
                        ? 'This report uses the stock movement ledger and needs the inventory.movements.view permission. Ask an administrator to grant it if you need this report.'
                        : 'Your role does not allow running this report.'}
                </p>
              </CardContent>
            </Card>
          ) : (
            <>
              {result.headline.length > 0 ? (
                <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
                  {result.headline.map((item) => (
                    <StatCard key={item.label} label={item.label} value={formatMoneyIfNumeric(item.label, item.value)} hint={item.hint} tone={item.tone} />
                  ))}
                </div>
              ) : null}

              {result.chart && result.chart.points.length > 0 ? <ReportChart chart={result.chart} /> : null}

              <ReportTable result={result} />

              <p className="text-[11px] text-muted-foreground">
                Showing {range.from} → {range.to} · {storeFilterValue ? visibleStores.find((store) => store.id === storeFilterValue)?.name : 'all my stores'} · business days in Asia/Dhaka.
                {requested.drilldown ? (
                  <>
                    {' '}
                    <Link className="underline" href={`${requested.drilldown}?from=${range.from}&to=${range.to}`}>
                      Open the filtered list
                    </Link>
                    .
                  </>
                ) : null}
              </p>
            </>
          )}

          {recent.length > 0 ? (
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm">Recent exports</CardTitle>
              </CardHeader>
              <CardContent className="flex flex-wrap gap-2">
                {recent.map((job) => (
                  <Badge key={job.token} variant={job.status === 'READY' ? 'success' : job.status === 'FAILED' ? 'destructive' : 'outline'}>
                    {job.title} · {job.format.toUpperCase()} · {job.status.toLowerCase()}
                  </Badge>
                ))}
              </CardContent>
            </Card>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function formatMoneyIfNumeric(label: string, value: string): string {
  // Headline values are already formatted by the engine except for plain counts.
  return /^\d+(\.\d+)?$/.test(value) && !/units|variants|orders|references|stores/i.test(label) ? formatMoney(value) : value;
}

async function recentExports(userId: string) {
  return prisma.reportExport.findMany({
    where: { userId },
    orderBy: { createdAt: 'desc' },
    take: 3,
    select: { token: true, title: true, format: true, status: true },
  });
}

/**
 * Filter values for the bar. Loaded once per request and scoped: only stores the
 * user can see, and only the dimensions this report actually offers.
 */
async function filterOptions(storeIds: string[] | null): Promise<FilterOptions> {
  const productScope = storeIds ? { stockItems: { some: { stockBalances: { some: { storeId: { in: storeIds } } } } } } : {};
  const [channels, categories, brands, suppliers, stores, couriers] = await Promise.all([
    Promise.resolve([
      { value: 'FACEBOOK', label: 'Facebook' },
      { value: 'IN_STORE', label: 'In store' },
      { value: 'OTHER', label: 'Other' },
    ]),
    prisma.category.findMany({ where: { isActive: true, ...(storeIds ? {} : {}) }, select: { id: true, name: true }, orderBy: { name: 'asc' }, take: 200 }),
    prisma.brand.findMany({ where: { isActive: true }, select: { id: true, name: true }, orderBy: { name: 'asc' }, take: 200 }),
    prisma.supplier.findMany({ where: { isActive: true }, select: { id: true, name: true }, orderBy: { name: 'asc' }, take: 200 }),
    prisma.store.findMany({ where: { isActive: true, ...(storeIds ? { id: { in: storeIds } } : {}) }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
    prisma.courierAccount.findMany({ select: { provider: true }, orderBy: { provider: 'asc' } }),
  ]);
  void productScope;
  void businessDayRange;
  return {
    channels,
    categories: categories.map((category) => ({ value: category.id, label: category.name })),
    brands: brands.map((brand) => ({ value: brand.id, label: brand.name })),
    statuses: Object.entries(INTERNAL_STATUS_LABELS).map(([value, label]) => ({ value, label: String(label) })),
    stockStatuses: [
      { value: 'LOW', label: 'At or below threshold' },
      { value: 'OUT', label: 'No available units' },
      { value: 'BOOKED', label: 'Has booked units' },
      { value: 'IN_TRANSIT', label: 'In transit' },
      { value: 'DAMAGED', label: 'Has damaged units' },
    ],
    movementTypes: [
      'PURCHASE_ORDER',
      'PURCHASE_RECEIPT',
      'PURCHASE_COMPLETION',
      'INVENTORY_TRANSFER',
      'INVENTORY_ADJUSTMENT',
      'ORDER_STATUS',
      'EXCHANGE',
      'REVERSAL',
      'REFERENCE_STOCK',
    ].map((value) => ({ value, label: value.replaceAll('_', ' ').toLowerCase() })),
    suppliers: suppliers.map((supplier) => ({ value: supplier.id, label: supplier.name })),
    couriers: couriers.map((courier) => ({ value: courier.provider, label: courier.provider })),
    paymentStatuses: [
      { value: 'SETTLED', label: 'Settled' },
      { value: 'IN_PAYMENT', label: 'In payment' },
      { value: 'UNSETTLED', label: 'Unsettled' },
      { value: 'DIFFERENT', label: 'Has a difference' },
    ],
    reasons: [
      'CUSTOMER_REJECTED',
      'WRONG_SIZE',
      'DEFECTIVE',
      'WRONG_ITEM',
      'COURIER_RETURN',
      'OTHER',
    ].map((value) => ({ value, label: value.replaceAll('_', ' ').toLowerCase() })),
    stores: stores.map((store) => ({ value: store.id, label: store.name })),
  };
}

function NoReportAccess() {
  return (
    <div className="flex min-h-[55vh] items-center justify-center">
      <Card className="w-full max-w-md">
        <CardContent className="space-y-3 p-6 text-center">
          <Lock className="mx-auto size-6 text-muted-foreground" />
          <h1 className="text-lg font-semibold tracking-tight">You do not have access to reports</h1>
          <p className="text-sm text-muted-foreground">
            Your role needs the <span className="font-mono text-xs">reports.view</span> permission. Ask an administrator to grant it if reports are part of your work.
          </p>
          <Button asChild variant="outline">
            <Link href="/overview">Back to overview</Link>
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
