import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ArrowLeft, Info } from 'lucide-react';
import { requirePermission } from '@/lib/auth/session';
import { PageHeader } from '@/components/shared/page-header';
import { StatCard } from '@/components/shared/stat-card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { formatMoney } from '@/lib/money';
import { orderProfitDetail } from '@/features/reports/server';
import { StatusBadge } from '@/components/shared/status-badge';

export const metadata: Metadata = { title: 'Order profit' };

/**
 * Order P/L detail presents the shared calculation: total collected, captured linked exchange item cost, COD and courier delivery charges, and qualifying historical item cost. Refunds remain separately visible. Needs reports.profit.
 */
export default async function OrderProfitPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePermission('reports.profit');
  void user;
  const { id } = await params;
  const detail = await orderProfitDetail(id).catch(() => null);
  if (!detail) notFound();

  const { order, lines, totals, refunds } = detail;
  const isProfit = totals.profit.greaterThanOrEqualTo(0);

  return (
    <div className="space-y-5">
      <PageHeader
        title={`Profit · ${order.code}`}
        description={`${order.mode} order for ${order.storeName} on ${order.date}. ${detail.formula}.`}
        breadcrumbs={[
          { label: 'Insight' },
          { label: 'Reports', href: '/reports' },
          { label: 'Profit and loss', href: '/reports?report=profit-and-loss' },
          { label: order.code },
        ]}
        actions={
          <Button asChild variant="outline">
            <Link href={`/orders/${order.id}`}>
              <ArrowLeft className="size-4" /> Open order
            </Link>
          </Button>
        }
      />

      <div className="flex flex-wrap items-center gap-2">
        <Badge variant={order.mode === 'In store' ? 'outline' : 'info'}>{order.mode}</Badge>
        <StatusBadge status={order.status} />
        {order.courierStatus !== 'NOT_BOOKED' ? <Badge variant="outline">Courier {order.courierStatus.replaceAll('_', ' ').toLowerCase()}</Badge> : null}
      </div>

      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <StatCard label="Collected" value={formatMoney(totals.collected)} hint="What actually reached the business" />
        <StatCard label="Qualifying historical cost" value={formatMoney(totals.productCost)} hint="Delivered, Exchanged, and Exchange Processing quantities only" />
        <StatCard
          label={isProfit ? 'Profit' : 'Loss'}
          value={formatMoney(totals.profit.abs())}
          tone={isProfit ? 'success' : 'destructive'}
          hint={totals.marginOnNetReceived === null ? 'No received amount' : `${totals.marginOnNetReceived}% of net received`}
        />
        <StatCard
          label="Courier charges"
          value={formatMoney(totals.courierCharge)}
          hint="Courier delivery + COD charges only; customer-billed delivery is excluded from shared P/L"
        />
      </div>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">How this number is built</CardTitle>
        </CardHeader>
        <CardContent className="space-y-1.5 text-sm">
          <Line label="Total collected (every source)" value={formatMoney(totals.collected)} />
          <Line label="− Total charges (courier, manual, system)" value={formatMoney(totals.collected.minus(totals.netReceived))} />
          <Line label="= Net received" value={formatMoney(totals.netReceived)} />
          {totals.originalExchangedCost.greaterThan(0) ? (
            <Line label="+ Original exchanged item cost (captured at exchange creation)" value={formatMoney(totals.originalExchangedCost)} />
          ) : null}
          {order.mode === 'Online' ? (
            <>
              <Line label="− Courier delivery charge" value={formatMoney(totals.courierDeliveryCharge)} />
              <Line label="− COD charge" value={formatMoney(totals.codCharge)} />
            </>
          ) : null}
          <Line label="− Qualifying historical item cost" value={formatMoney(totals.productCost)} />
          <Line label="− Refunds" value={formatMoney(totals.refunds)} />
          {totals.customerDeliveryCharge.greaterThan(0) ? <Line label="Customer-billed delivery charge (not deducted)" value={formatMoney(totals.customerDeliveryCharge)} /> : null}
          {!totals.resolved ? (
            <p className="text-[11px] text-destructive">{totals.unresolvedReasons.join(' ')}</p>
          ) : null}
          <div className="mt-2 flex items-center justify-between border-t pt-2 font-semibold">
            <span>{isProfit ? 'Profit' : 'Loss'}</span>
            <span className={`tabular-nums ${isProfit ? 'text-success' : 'text-destructive'}`}>{formatMoney(totals.profit)}</span>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Lines</CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow className="bg-muted/40 hover:bg-muted/40">
                <TableHead className="pl-4">Product</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Qty</TableHead>
                <TableHead className="text-right">Sold</TableHead>
                <TableHead className="text-right">Revenue</TableHead>
                <TableHead className="text-right">Cost</TableHead>
                <TableHead className="pr-4 text-right">Contribution</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {lines.map((line) => (
                <TableRow key={line.id}>
                  <TableCell className="pl-4">
                    <p className="text-sm font-medium">{line.productTitle}</p>
                    <p className="font-mono text-xs text-muted-foreground">{line.sku}</p>
                  </TableCell>
                  <TableCell>
                    <Badge variant={line.delivered ? 'success' : 'outline'}>{line.status.replaceAll('_', ' ').toLowerCase()}</Badge>
                    {line.status === 'DAMAGED' ? <Badge variant="destructive" className="ml-1">write-off</Badge> : null}
                    {line.status === 'RETURNED' ? <Badge variant="warning" className="ml-1">restocked</Badge> : null}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{line.quantity}</TableCell>
                  <TableCell className="text-right tabular-nums">{line.soldUnits}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatMoney(line.revenue)}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatMoney(line.cost)}</TableCell>
                  <TableCell className={`pr-4 text-right font-medium tabular-nums ${line.contribution.lessThan(0) ? 'text-destructive' : ''}`}>
                    {formatMoney(line.contribution)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <p className="flex items-start gap-1.5 border-t p-3 text-[11px] text-muted-foreground">
            <Info className="mt-0.5 size-3.5 shrink-0" />
            Restocked returns give their cost back, so they read as zero revenue and zero cost. Damaged or never-delivered units keep their cost, which is why
            they show as a loss instead of vanishing.
          </p>
        </CardContent>
      </Card>

      {refunds.length > 0 ? (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Refund records</CardTitle>
          </CardHeader>
          <CardContent className="space-y-1.5 text-sm">
            {refunds.map((refund) => (
              <Line key={refund.code} label={`${refund.code} · ${refund.reasonKind.replaceAll('_', ' ').toLowerCase()}`} value={formatMoney(refund.amount)} />
            ))}
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}

function Line({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="text-muted-foreground">{label}</span>
      <span className="tabular-nums">{value}</span>
    </div>
  );
}
