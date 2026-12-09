import type { Metadata } from 'next';
import Link from 'next/link';
import { BarChart3, Download, Package, ShoppingBag, TrendingUp, Truck, Wallet } from 'lucide-react';
import { requirePermission, getStoreContext } from '@/lib/auth/session';
import { PageHeader } from '@/components/shared/page-header';
import { StatCard } from '@/components/shared/stat-card';
import { FiltersBar, filterInputClass } from '@/components/shared/filters-bar';
import { StatusBadge } from '@/components/shared/status-badge';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { courierPerformance, inventoryValue, profitSummary, receivables, salesSummary, topProducts } from '@/features/reports/service';
import { defaultReportRange } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { INTERNAL_STATUS_LABELS } from '@/features/orders/status';

export const metadata: Metadata = { title: 'Reports' };

export default async function ReportsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePermission('reports.view');
  const context = await getStoreContext();
  const params = await searchParams;
  const first = (key: string) => (Array.isArray(params[key]) ? params[key]?.[0] : params[key]) ?? '';
  const defaults = defaultReportRange();
  const from = /^\d{4}-\d{2}-\d{2}$/.test(first('from')) ? first('from') : defaults.from;
  const to = /^\d{4}-\d{2}-\d{2}$/.test(first('to')) ? first('to') : defaults.to;
  const range = { from, to };
  const storeIds = context.isAllStores ? null : [context.activeStoreId];
  const showCosts = user.isAdministrator || user.permissions.has('costs.view');

  const [sales, courier, profit, stock, top, owed] = await Promise.all([
    salesSummary(storeIds, range),
    courierPerformance(storeIds, range),
    profitSummary(user, storeIds, range),
    inventoryValue(storeIds, showCosts),
    topProducts(storeIds, range),
    receivables(storeIds),
  ]);
  const peakDay = Math.max(1, ...sales.daily.map((day) => Number(day.collectable)));
  const canExport = user.isAdministrator || user.permissions.has('reports.export');
  const scopeLabel = context.isAllStores ? 'all stores' : context.stores.find((store) => store.id === context.activeStoreId)?.name ?? 'store';

  return (
    <div className="space-y-5">
      <PageHeader
        title="Reports"
        description={`Order book, courier performance and settlement exposure for ${scopeLabel}. Revenue counts delivered value, not orders merely placed.`}
        breadcrumbs={[{ label: 'Insight' }, { label: 'Reports' }]}
        actions={
          canExport ? (
            <Button asChild variant="outline">
              <Link href={`/reports/export?from=${from}&to=${to}`}>
                <Download className="size-4" /> Export CSV
              </Link>
            </Button>
          ) : undefined
        }
      />

      <FiltersBar>
        <form method="get" action="/reports" className="flex flex-1 flex-wrap items-end gap-2">
          <div className="space-y-1">
            <label htmlFor="from" className="text-xs font-medium text-muted-foreground">
              From
            </label>
            <input id="from" type="date" name="from" defaultValue={from} className={filterInputClass()} />
          </div>
          <div className="space-y-1">
            <label htmlFor="to" className="text-xs font-medium text-muted-foreground">
              To
            </label>
            <input id="to" type="date" name="to" defaultValue={to} className={filterInputClass()} />
          </div>
          <Button type="submit" size="sm" variant="secondary">
            Apply
          </Button>
          <span className="pb-2 text-[11px] text-muted-foreground">Business days in Asia/Dhaka</span>
        </form>
      </FiltersBar>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="Orders placed" value={sales.orders} icon={ShoppingBag} hint={`${formatMoney(sales.collectable)} customer pays`} />
        <StatCard label="Collected" value={formatMoney(sales.collected)} icon={Wallet} tone="success" hint={sales.refunded.greaterThan(0) ? `${formatMoney(sales.refunded)} refunded` : 'No refunds in this window'} />
        <StatCard
          label="Awaiting courier money"
          value={formatMoney(owed.collectable.minus(owed.collected))}
          icon={Truck}
          tone={owed.orders > 0 ? 'warning' : 'default'}
          hint={`${owed.orders} delivered order(s) not fully settled`}
        />
        <StatCard
          label={profit ? 'Gross profit' : 'Stock value'}
          value={profit ? formatMoney(profit.grossProfit) : formatMoney(stock.retail)}
          icon={TrendingUp}
          tone={profit && profit.grossProfit.lessThan(0) ? 'destructive' : 'default'}
          hint={profit ? `${profit.margin ?? 0}% margin on ${formatMoney(profit.revenue)}` : 'Retail value of stock on hand'}
        />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader className="flex-row items-center justify-between space-y-0">
            <CardTitle className="text-base">Daily order value</CardTitle>
            <span className="text-xs text-muted-foreground">peak {formatMoney(peakDay)}</span>
          </CardHeader>
          <CardContent>
            {sales.daily.length === 0 ? (
              <p className="py-8 text-center text-sm text-muted-foreground">No orders in this window.</p>
            ) : (
              <div className="flex h-40 items-end gap-1">
                {sales.daily.map((day) => (
                  <div key={day.day} className="group relative flex flex-1 flex-col items-center justify-end" title={`${day.day}: ${formatMoney(day.collectable)} (${day.orders} orders)`}>
                    <div
                      className="w-full rounded-t bg-primary/70 transition-colors group-hover:bg-primary"
                      style={{ height: `${Math.max(4, (Number(day.collectable) / peakDay) * 100)}%` }}
                    />
                    <span className="mt-1 rotate-45 text-[9px] text-muted-foreground">{day.day.slice(5)}</span>
                  </div>
                ))}
              </div>
            )}
            <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
              <span>Delivery charges {formatMoney(sales.delivery)}</span>
              <span>Discounts {formatMoney(sales.discounts)}</span>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Courier outcomes</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="grid grid-cols-3 gap-2 text-center">
              <div className="rounded-lg border p-2">
                <p className="text-lg font-semibold tabular-nums">{courier.delivered}</p>
                <p className="text-[11px] text-muted-foreground">Delivered</p>
              </div>
              <div className="rounded-lg border p-2">
                <p className="text-lg font-semibold tabular-nums">{courier.returned}</p>
                <p className="text-[11px] text-muted-foreground">Returned</p>
              </div>
              <div className="rounded-lg border p-2">
                <p className="text-lg font-semibold tabular-nums">{courier.inTransit}</p>
                <p className="text-[11px] text-muted-foreground">In transit</p>
              </div>
            </div>
            <div className="space-y-1">
              <div className="flex justify-between text-xs">
                <span className="text-muted-foreground">Delivery success rate</span>
                <span className="font-medium tabular-nums">{courier.successRate === null ? '—' : `${courier.successRate}%`}</span>
              </div>
              <Progress value={courier.successRate ?? 0} />
            </div>
            {courier.flagged > 0 ? (
              <p className="rounded-md border border-destructive/40 bg-destructive/5 p-2 text-xs text-destructive">
                {courier.flagged} order(s) where the courier status conflicts with the internal workflow.{" "}
                <Link href="/orders?flag=courier_sync" className="underline">
                  Review them
                </Link>
              </p>
            ) : (
              <p className="text-xs text-muted-foreground">No courier/internal conflicts in this window.</p>
            )}
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-[1fr_360px]">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Top products</CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            {top.length === 0 ? (
              <p className="py-8 text-center text-sm text-muted-foreground">No dispatched sales in this window.</p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow className="bg-muted/40 hover:bg-muted/40">
                    <TableHead className="pl-6">Product</TableHead>
                    <TableHead className="text-right">Units</TableHead>
                    <TableHead className="pr-6 text-right">Value</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {top.map((product) => (
                    <TableRow key={product.stockItemId}>
                      <TableCell className="pl-6">
                        <p className="text-sm font-medium">{product.title}</p>
                        <p className="font-mono text-xs text-muted-foreground">{product.sku}</p>
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{product.units}</TableCell>
                      <TableCell className="pr-6 text-right font-medium tabular-nums">{formatMoney(product.value)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>

        <div className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Stock on hand</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 text-sm">
              <Row label="Units" value={String(stock.units)} />
              <Row label="Retail value" value={formatMoney(stock.retail)} />
              {stock.cost ? <Row label="Cost value" value={formatMoney(stock.cost)} /> : null}
              {stock.potentialMargin !== null ? <Row label="Potential margin" value={`${stock.potentialMargin}%`} /> : null}
              {!showCosts ? <p className="text-xs text-muted-foreground">Costs need the costs.view permission.</p> : null}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Order mix</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 text-sm">
              {sales.byStatus.length === 0 ? (
                <p className="text-xs text-muted-foreground">Nothing placed in this window.</p>
              ) : (
                sales.byStatus.map((row) => (
                  <div key={row.status} className="flex items-center justify-between gap-2">
                    <StatusBadge status={row.status} />
                    <span className="text-xs tabular-nums text-muted-foreground">
                      {row.orders} · {formatMoney(row.value)}
                    </span>
                  </div>
                ))
              )}
              <div className="flex flex-wrap gap-1 pt-1">
                {sales.byChannel.map((row) => (
                  <Badge key={row.channel} variant="outline">
                    {row.channel.replaceAll('_', ' ').toLowerCase()} {row.orders}
                  </Badge>
                ))}
              </div>
            </CardContent>
          </Card>

          {profit ? (
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-1.5 text-base">
                  <BarChart3 className="size-4" /> Profitability
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-2 text-sm">
                <Row label="Revenue" value={formatMoney(profit.revenue)} />
                <Row label="Cost of goods" value={formatMoney(profit.cost)} />
                <Row label="Refunded" value={formatMoney(profit.refunded)} />
                <Row label="Gross profit" value={formatMoney(profit.grossProfit)} strong />
                <p className="text-[11px] text-muted-foreground">
                  Costs come from the snapshot taken when each line was sold, so later cost changes never rewrite this number.
                </p>
              </CardContent>
            </Card>
          ) : (
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-1.5 text-base">
                  <Package className="size-4" /> Profit hidden
                </CardTitle>
              </CardHeader>
              <CardContent>
                <p className="text-xs text-muted-foreground">Margin requires the reports.profit permission.</p>
              </CardContent>
            </Card>
          )}
        </div>
      </div>

      <p className="text-[11px] text-muted-foreground">
        Statuses in the order mix use the internal dimension only: {Object.values(INTERNAL_STATUS_LABELS).slice(0, 3).join(', ')}… Courier and settlement are reported separately on purpose.
      </p>
    </div>
  );
}

function Row({ label, value, strong = false }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={`flex justify-between gap-2 ${strong ? 'font-semibold' : ''}`}>
      <span className={strong ? '' : 'text-muted-foreground'}>{label}</span>
      <span className="tabular-nums">{value}</span>
    </div>
  );
}
