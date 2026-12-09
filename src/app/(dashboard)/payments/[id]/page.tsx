import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Wallet } from 'lucide-react';
import { requirePermission } from '@/lib/auth/session';
import { PageHeader } from '@/components/shared/page-header';
import { StatusBadge } from '@/components/shared/status-badge';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Separator } from '@/components/ui/separator';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { EmptyState } from '@/components/ui/empty-state';
import { AllocateDialog, UnmatchButton } from '@/features/payments/components/allocate-dialog';
import { getCourierPayment, matchableOrders } from '@/features/payments/service';
import { DomainError } from '@/lib/errors';
import { formatMoney } from '@/lib/money';
import { formatDate, formatDateTime } from '@/lib/dates';

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const payment = await getCourierPayment(id).catch(() => null);
  return { title: payment ? `${payment.provider} ${payment.paymentId}` : 'Courier payment' };
}

export default async function PaymentDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePermission('payments.view');
  const { id } = await params;
  const payment = await getCourierPayment(id).catch((error) => {
    if (error instanceof DomainError && error.code === 'NOT_FOUND') notFound();
    throw error;
  });
  const canMatch = user.isAdministrator || user.permissions.has('payments.match');
  const open = payment.unallocatedAmount ?? payment.amount;
  const candidates = canMatch ? await matchableOrders(undefined, 60) : [];
  const deductions =
    Number(payment.deliveryCharge ?? 0) + Number(payment.codCharge ?? 0) + Number(payment.otherCharge ?? 0) + Number(payment.returnCharge ?? 0);
  const matched = payment.associations.reduce((total, association) => total + Number(association.amount), 0);

  return (
    <div className="space-y-5">
      <PageHeader
        title={`${payment.provider} · ${payment.paymentId}`}
        description={
          <span className="flex flex-wrap items-center gap-2 text-sm">
            {payment.paidAt ? <span className="text-muted-foreground">Paid {formatDate(payment.paidAt)}</span> : null}
            {payment.isVerified ? <Badge variant="success">Reconciled</Badge> : <StatusBadge status="UNPAID" />}
            <span className="text-muted-foreground">{payment.associations.length} order(s) matched</span>
          </span>
        }
        breadcrumbs={[{ label: 'Payments', href: '/payments' }, { label: payment.paymentId }]}
        actions={canMatch ? <AllocateDialog paymentId={payment.id} paymentOpen={open.toString()} orders={candidates.map((order) => ({ ...order, openAmount: order.openAmount.toString() }))} /> : undefined}
      />

      <div className="grid gap-4 lg:grid-cols-[1fr_320px]">
        <div className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Matched orders</CardTitle>
            </CardHeader>
            <CardContent className="p-0">
              {payment.associations.length === 0 ? (
                <EmptyState
                  icon={Wallet}
                  title="Nothing matched yet"
                  description="Match delivered orders to this batch. Until an order is matched, its settlement stays UNSETTLED no matter what the courier says."
                />
              ) : (
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow className="bg-muted/40 hover:bg-muted/40">
                        <TableHead className="pl-6">Order</TableHead>
                        <TableHead>Courier</TableHead>
                        <TableHead>Settlement</TableHead>
                        <TableHead className="text-right">Order pays</TableHead>
                        <TableHead className="text-right">Matched</TableHead>
                        {canMatch ? <TableHead className="pr-6 text-right">Action</TableHead> : null}
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {payment.associations.map((association) => (
                        <TableRow key={association.id}>
                          <TableCell className="pl-6">
                            <Link href={`/orders/${association.order.id}`} className="font-mono text-sm underline-offset-2 hover:underline">
                              {association.order.code}
                            </Link>
                            <p className="text-xs text-muted-foreground">{association.order.customerName ?? 'Customer'}</p>
                          </TableCell>
                          <TableCell>
                            <StatusBadge status={association.order.courierStatus} />
                          </TableCell>
                          <TableCell>
                            <StatusBadge status={association.order.settlementStatus} />
                          </TableCell>
                          <TableCell className="text-right tabular-nums text-muted-foreground">{formatMoney(association.order.customerCollectable)}</TableCell>
                          <TableCell className="text-right font-medium tabular-nums">{formatMoney(association.amount)}</TableCell>
                          {canMatch ? (
                            <TableCell className="pr-6 text-right">
                              <UnmatchButton associationId={association.id} orderCode={association.order.code} />
                            </TableCell>
                          ) : null}
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </CardContent>
          </Card>

          {canMatch && open.greaterThan(0) && candidates.length > 0 ? (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Waiting to be matched</CardTitle>
              </CardHeader>
              <CardContent className="space-y-1.5 text-sm">
                {candidates.slice(0, 8).map((order) => (
                  <div key={order.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2">
                    <Link href={`/orders/${order.id}`} className="font-mono text-xs underline-offset-2 hover:underline">
                      {order.code}
                    </Link>
                    <span className="text-xs text-muted-foreground">{order.customerName ?? 'Customer'}</span>
                    <span className="ml-auto text-xs">open {formatMoney(order.openAmount)}</span>
                  </div>
                ))}
                <p className="pt-1 text-xs text-muted-foreground">
                  Showing delivered orders whose settlement is not complete. Open an order to see its full settlement state.
                </p>
              </CardContent>
            </Card>
          ) : null}
        </div>

        <div className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Batch</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 text-sm">
              <Row label="Received" value={formatMoney(payment.amount)} />
              <Row label="Charges kept" value={deductions > 0 ? formatMoney(deductions) : '—'} />
              <Separator />
              <Row label="Matched" value={formatMoney(matched)} />
              <Row label="Unmatched" value={formatMoney(open)} strong={open.greaterThan(0)} />
              <p className="pt-1 text-[11px] text-muted-foreground">
                A batch can stay partially matched when the courier pays an order across two transfers. Nothing is lost — the gap stays visible here.
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Details</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 text-sm">
              <Row label="Courier" value={payment.provider} />
              <Row label="Payment id" value={payment.paymentId} />
              <Row label="Paid on" value={payment.paidAt ? formatDate(payment.paidAt) : '—'} />
              <Row label="Recorded" value={formatDateTime(payment.createdAt)} />
              {Number(payment.deliveryCharge ?? 0) > 0 ? <Row label="Delivery charges" value={formatMoney(payment.deliveryCharge ?? 0)} /> : null}
              {Number(payment.codCharge ?? 0) > 0 ? <Row label="COD charges" value={formatMoney(payment.codCharge ?? 0)} /> : null}
              {Number(payment.returnCharge ?? 0) > 0 ? <Row label="Return charges" value={formatMoney(payment.returnCharge ?? 0)} /> : null}
              {Number(payment.otherCharge ?? 0) > 0 ? <Row label="Other charges" value={formatMoney(payment.otherCharge ?? 0)} /> : null}
            </CardContent>
          </Card>

          <Link href="/payments" className="text-xs underline">
            Back to all payments
          </Link>
        </div>
      </div>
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
