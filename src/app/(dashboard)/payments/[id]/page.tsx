import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AlertTriangle, Wallet } from 'lucide-react';
import { requirePermission } from '@/lib/auth/session';
import { PageHeader } from '@/components/shared/page-header';
import { StatusBadge } from '@/components/shared/status-badge';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { EmptyState } from '@/components/ui/empty-state';
import { AllocateDialog, UnmatchButton } from '@/features/payments/components/allocate-dialog';
import { AllocateDeductionDialog, MatchOrderDialog } from '@/features/payments/components/payment-match-dialogs';
import { PaymentWarningChips, VerifyPaymentButton } from '@/features/payments/components/payment-sync-dialogs';
import { getCourierPayment, matchableOrders, paymentWarnings } from '@/features/payments/service';
import { DomainError } from '@/lib/errors';
import { formatMoney } from '@/lib/money';
import { formatDate, formatDateTime } from '@/lib/dates';

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const payment = await getCourierPayment(id).catch(() => null);
  return { title: payment ? `Courier Payment ${payment.paymentId}` : 'Courier Payment' };
}

export default async function CourierPaymentDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePermission('payments.view');
  const { id } = await params;
  const payment = await getCourierPayment(id).catch((error) => {
    if (error instanceof DomainError && error.code === 'NOT_FOUND') notFound();
    throw error;
  });
  const canMatch = user.isAdministrator || user.permissions.has('payments.match');
  const canVerify = user.isAdministrator || user.permissions.has('payments.create');
  const open = payment.unallocatedAmount ?? payment.amount;
  const candidates = canMatch ? await matchableOrders(undefined, 60) : [];

  const deductions =
    Number(payment.deliveryCharge ?? 0) + Number(payment.codCharge ?? 0) + Number(payment.otherCharge ?? 0) + Number(payment.returnCharge ?? 0);
  const allocatedDeductions = Number(payment.allocatedDeductions ?? 0);
  const unallocatedDeductions = Math.max(0, deductions - allocatedDeductions);
  const warnings = paymentWarnings(payment);
  // Spec 12.4: what the orders in this batch should have collected versus what
  // the courier actually paid. They differ whenever the courier keeps a charge.
  const expectedTotal = payment.associations.reduce((total, association) => total + Number(association.order.customerCollectable), 0);
  const discrepancy = expectedTotal - Number(payment.amount);

  return (
    <div className="space-y-5">
      <PageHeader
        title={`Courier Payment ${payment.paymentId}`}
        description={
          <span className="flex flex-wrap items-center gap-2 text-sm">
            <span className="text-muted-foreground">{payment.provider}</span>
            <StatusBadge status={payment.status} />
            <Badge variant="outline">{payment.method ?? 'Method not reported'}</Badge>
            {payment.paidAt ? <span className="text-muted-foreground">Paid {formatDate(payment.paidAt)}</span> : null}
            <span className="text-muted-foreground">{payment.associations.length} order(s) matched</span>
          </span>
        }
        breadcrumbs={[{ label: 'Courier Payment', href: '/payments' }, { label: payment.paymentId }]}
        actions={
          <div className="flex flex-wrap gap-2">
            {canVerify && (!payment.isVerified || payment.status === 'UNVERIFIED') ? <VerifyPaymentButton paymentId={payment.id} /> : null}
            {canMatch ? (
              <AllocateDialog paymentId={payment.id} paymentOpen={open.toString()} orders={candidates.map((order) => ({ ...order, openAmount: order.openAmount.toString() }))} />
            ) : null}
          </div>
        }
      />

      {/* Persistent warnings strip (spec 12.4) */}
      {warnings.length > 0 || payment.verificationError ? (
        <div className="space-y-1 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <AlertTriangle className="size-4 text-warning" />
            <span className="font-medium">Needs attention</span>
            <PaymentWarningChips warnings={warnings} />
          </div>
          {payment.verificationError ? <p className="text-xs text-muted-foreground">{payment.verificationError}</p> : null}
        </div>
      ) : null}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Card>
          <CardHeader className="pb-1">
            <CardTitle className="text-xs font-medium uppercase text-muted-foreground">Payment amount</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-xl font-semibold tabular-nums">{formatMoney(payment.amount)}</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-1">
            <CardTitle className="text-xs font-medium uppercase text-muted-foreground">Courier charges</CardTitle>
          </CardHeader>
          <CardContent className="space-y-0.5 text-xs">
            {[
              ['Delivery', payment.deliveryCharge],
              ['COD', payment.codCharge],
              ['Other', payment.otherCharge],
              ['Return', payment.returnCharge],
            ].map(([label, value]) => (
              <p key={String(label)} className="flex justify-between">
                <span className="text-muted-foreground">{String(label)}</span>
                <span className="tabular-nums">{formatMoney((value ?? 0) as number)}</span>
              </p>
            ))}
            <p className="flex justify-between border-t pt-0.5 font-medium">
              <span>Total</span>
              <span className="tabular-nums">{formatMoney(deductions)}</span>
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-1">
            <CardTitle className="text-xs font-medium uppercase text-muted-foreground">Bills</CardTitle>
          </CardHeader>
          <CardContent className="space-y-0.5 text-sm">
            <p className="flex justify-between">
              <span className="text-muted-foreground">Due bills</span>
              <span className="tabular-nums">{payment.dueBills ?? '—'}</span>
            </p>
            <p className="flex justify-between">
              <span className="text-muted-foreground">Paid bills</span>
              <span className="tabular-nums">{payment.paidBills ?? '—'}</span>
            </p>
          </CardContent>
        </Card>
        <Card className={discrepancy !== 0 ? 'border-destructive/40' : undefined}>
          <CardHeader className="pb-1">
            <CardTitle className="text-xs font-medium uppercase text-muted-foreground">Discrepancy</CardTitle>
          </CardHeader>
          <CardContent>
            <p className={`text-xl font-semibold tabular-nums ${discrepancy !== 0 ? 'text-destructive' : ''}`}>{formatMoney(discrepancy)}</p>
            <p className="text-[11px] text-muted-foreground">
              Orders should collect {formatMoney(expectedTotal)}. Differences never block matching.
            </p>
          </CardContent>
        </Card>
      </div>

      {/* Associated orders (spec 12.4) */}
      <Card>
        <CardHeader className="flex-row items-center justify-between space-y-0">
          <CardTitle className="text-base">Associated orders</CardTitle>
          {canMatch ? (
            <MatchOrderDialog
              paymentId={payment.id}
              trigger={
                <button type="button" className="text-xs underline">
                  Match an order
                </button>
              }
            />
          ) : null}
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
                    <TableHead className="pl-6">Order number</TableHead>
                    <TableHead>Customer</TableHead>
                    <TableHead className="text-right">Collectable</TableHead>
                    <TableHead className="text-right">Collected</TableHead>
                    <TableHead className="text-right">Difference</TableHead>
                    <TableHead>Charges (line)</TableHead>
                    <TableHead>Matched by</TableHead>
                    {canMatch ? <TableHead className="pr-6 text-right">Action</TableHead> : null}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {payment.associations.map((association) => {
                    const collectable = Number(association.order.customerCollectable);
                    const collected = Number(association.amount);
                    const difference = collectable - collected;
                    const lineCharges =
                      Number(association.allocatedDelivery ?? 0) + Number(association.allocatedCod ?? 0) + Number(association.allocatedOther ?? 0) + Number(association.allocatedReturn ?? 0);
                    return (
                      <TableRow key={association.id}>
                        <TableCell className="pl-6">
                          <Link href={`/orders/${association.order.id}`} className="font-mono text-sm underline-offset-2 hover:underline">
                            {association.order.code}
                          </Link>
                          <p className="text-[11px] text-muted-foreground">
                            {association.order.consignment?.consignmentId ?? association.order.consignment?.trackingCode ?? 'no consignment'}
                          </p>
                        </TableCell>
                        <TableCell className="text-sm">{association.order.customerName}</TableCell>
                        <TableCell className="text-right tabular-nums">{formatMoney(collectable)}</TableCell>
                        <TableCell className="text-right tabular-nums">{formatMoney(collected)}</TableCell>
                        <TableCell className={`text-right tabular-nums ${difference !== 0 ? 'font-medium text-destructive' : 'text-muted-foreground'}`}>
                          {difference === 0 ? '—' : formatMoney(difference)}
                        </TableCell>
                        <TableCell className="text-xs tabular-nums">
                          {lineCharges > 0 ? formatMoney(lineCharges) : '—'}
                          {Number(association.allocatedDeduction) > 0 ? (
                            <Badge variant="info" className="ml-1 text-[10px]">
                              alloc {formatMoney(association.allocatedDeduction ?? 0)}
                            </Badge>
                          ) : null}
                        </TableCell>
                        <TableCell>
                          <Badge variant={association.matchedBy === 'AUTOMATIC' ? 'muted' : 'outline'}>{association.matchedBy === 'AUTOMATIC' ? 'Automatic' : 'Manual'}</Badge>
                        </TableCell>
                        {canMatch ? (
                          <TableCell className="pr-6 text-right">
                            <div className="flex justify-end gap-1">
                              <MatchOrderDialog
                                paymentId={payment.id}
                                trigger={
                                  <button type="button" className="text-xs underline">
                                    Replace
                                  </button>
                                }
                              />
                              <UnmatchButton associationId={association.id} orderCode={association.order.code} />
                            </div>
                          </TableCell>
                        ) : null}
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Unmatched records (spec 12.4) */}
      {payment.unmatchedRecords.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Unmatched records</CardTitle>
          </CardHeader>
          <CardContent className="space-y-1.5">
            <p className="text-xs text-muted-foreground">
              References the courier reported that matched no order. Match them by hand — the amount is never guessed onto an order.
            </p>
            {payment.unmatchedRecords.map((record) => (
              <div key={record.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2 text-xs">
                <div>
                  <p className="font-mono font-medium">{record.reference}</p>
                  <p className="text-muted-foreground">
                    Collected {record.collectedAmount ? formatMoney(record.collectedAmount) : '—'}
                    {record.deliveryCharge ? ` · delivery ${formatMoney(record.deliveryCharge)}` : ''}
                    {record.codCharge ? ` · COD ${formatMoney(record.codCharge)}` : ''}
                  </p>
                </div>
                {canMatch ? <MatchOrderDialog paymentId={payment.id} unmatchedReference={record.reference} /> : null}
              </div>
            ))}
          </CardContent>
        </Card>
      ) : null}

      {/* Deduction allocation (spec 12.4) */}
      <Card>
        <CardHeader className="flex-row items-center justify-between space-y-0">
          <div>
            <CardTitle className="text-base">Deduction allocation</CardTitle>
            <p className="text-xs text-muted-foreground">
              Couriers that report only a batch total leave their charges unattributed. They stay here until someone allocates them to an order.
            </p>
          </div>
          {canMatch ? (
            <AllocateDeductionDialog
              paymentId={payment.id}
              orders={payment.associations.map((association) => ({ id: association.order.id, code: association.order.code }))}
              unallocated={unallocatedDeductions.toFixed(2)}
            />
          ) : null}
        </CardHeader>
        <CardContent className="grid gap-2 text-sm sm:grid-cols-3">
          <div className="rounded-md border p-2">
            <p className="text-xs text-muted-foreground">Total deductions</p>
            <p className="font-medium tabular-nums">{formatMoney(deductions)}</p>
          </div>
          <div className="rounded-md border p-2">
            <p className="text-xs text-muted-foreground">Allocated</p>
            <p className="font-medium tabular-nums">{formatMoney(allocatedDeductions)}</p>
          </div>
          <div className={`rounded-md border p-2 ${unallocatedDeductions > 0 ? 'border-warning/40 bg-warning/10' : ''}`}>
            <p className="text-xs text-muted-foreground">Unallocated deductions</p>
            <p className="font-medium tabular-nums">{formatMoney(unallocatedDeductions)}</p>
          </div>
        </CardContent>
      </Card>

      {/* Replaced associations stay visible (BP-65) */}
      {payment.replaced.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Association history</CardTitle>
          </CardHeader>
          <CardContent className="space-y-1.5">
            {payment.replaced.map((entry) => (
              <div key={entry.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2 text-xs text-muted-foreground">
                <span>
                  <Link href={`/orders/${entry.order.id}`} className="font-mono underline-offset-2 hover:underline">
                    {entry.order.code}
                  </Link>{' '}
                  replaced
                </span>
                <span>
                  {entry.actorName ?? 'System'} · {entry.replacedAt ? formatDateTime(entry.replacedAt) : '—'}
                  {entry.replacedReason ? ` · ${entry.replacedReason}` : ''}
                </span>
              </div>
            ))}
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
