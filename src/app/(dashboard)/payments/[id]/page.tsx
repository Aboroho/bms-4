import type { Metadata } from 'next';
import Link from 'next/link';
import { AlertTriangle, Wallet } from 'lucide-react';
import { requirePermission } from '@/lib/auth/session';
import { PageHeader } from '@/components/shared/page-header';
import { StatusBadge } from '@/components/shared/status-badge';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { EmptyState } from '@/components/ui/empty-state';
import { RemovePaymentOrderButton } from '@/features/payments/components/allocate-dialog';
import { AllocateDeductionDialog, MatchOrderDialog } from '@/features/payments/components/payment-match-dialogs';
import { EditCourierPaymentTotalsDialog, PaymentWarningChips, ResyncCourierPaymentButton, VerifyPaymentButton } from '@/features/payments/components/payment-sync-dialogs';
import { getCourierPayment, getCourierPaymentReconciliationDetails, paymentWarnings } from '@/features/payments/service';
import { formatMoney } from '@/lib/money';
import { formatDate, formatDateTime } from '@/lib/dates';
import { loadOr404 } from '@/lib/not-found';

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const payment = await getCourierPayment(id).catch(() => null);
  return { title: payment ? `Courier Payment ${payment.paymentId}` : 'Courier Payment' };
}

export default async function CourierPaymentDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePermission('payments.view');
  const { id } = await params;
  const payment = await loadOr404(() => getCourierPayment(id));
  const reconciliation = await getCourierPaymentReconciliationDetails(payment.id);
  const matchedCount = reconciliation.error === null
    ? reconciliation.matchedCount
    : payment.matchedOrderCount ?? payment.associations.length;
  const unmatchedCount = reconciliation.error === null
    ? reconciliation.unmatchedRows.length
    : payment.unmatchedOrderCount ?? 0;
  const canMatch = user.isAdministrator || user.permissions.has('payments.match');
  const canVerify = user.isAdministrator || user.permissions.has('payments.create');
  const canResync = user.isAdministrator || user.permissions.has('payments.sync');
  const canEditTotals = user.isAdministrator || user.permissions.has('payments.create');

  const deductions =
    Number(payment.deliveryCharge ?? 0) + Number(payment.codCharge ?? 0) + Number(payment.otherCharge ?? 0) + Number(payment.returnCharge ?? 0);
  const allocatedDeductions = Number(payment.allocatedDeductions ?? 0);
  const unallocatedDeductions = Math.max(0, deductions - allocatedDeductions);
  const warnings = paymentWarnings({ ...payment, unmatchedOrderCount: unmatchedCount });
  const expectedTotal = payment.associations.reduce(
    (total, association) => total + Math.max(0, Number(association.order.customerCollectable) - Number(association.order.amountPaid ?? 0)),
    0,
  );
  const matchedCollected = payment.associations.reduce((total, association) => total + Number(association.amount), 0);
  const discrepancy = expectedTotal - matchedCollected;
  const effectiveTotalCollected = payment.totalCollectedOverride ?? payment.apiTotalCollected;
  const effectiveTotalReceived = payment.totalReceivedOverride ?? payment.apiTotalReceived ?? payment.amount;
  const totalOrderCount = reconciliation.totalOrderCount ?? payment.totalOrderCount ?? matchedCount + unmatchedCount;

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
            <span className="text-muted-foreground">{matchedCount} of {totalOrderCount} order(s) matched</span>
          </span>
        }
        breadcrumbs={[{ label: 'Courier Payment', href: '/payments' }, { label: payment.paymentId }]}
        actions={
          <div className="flex flex-wrap gap-2">
            {canVerify && (!payment.isVerified || payment.status === 'UNVERIFIED') ? <VerifyPaymentButton paymentId={payment.id} /> : null}
            {canResync ? <ResyncCourierPaymentButton paymentId={payment.id} /> : null}
            {canEditTotals ? (
              <EditCourierPaymentTotalsDialog
                paymentId={payment.id}
                apiTotalCollected={payment.apiTotalCollected?.toFixed(2) ?? null}
                totalCollectedOverride={payment.totalCollectedOverride?.toFixed(2) ?? null}
                apiTotalReceived={payment.apiTotalReceived?.toFixed(2) ?? null}
                totalReceivedOverride={payment.totalReceivedOverride?.toFixed(2) ?? null}
                effectiveTotalReceived={effectiveTotalReceived.toFixed(2)}
              />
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

      <h2 className="text-sm font-semibold">Payment Summary</h2>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
        <Card>
          <CardHeader className="pb-1"><CardTitle className="text-xs font-medium uppercase text-muted-foreground">Total collected</CardTitle></CardHeader>
          <CardContent>
            <p className="text-xl font-semibold tabular-nums">{effectiveTotalCollected === null ? '—' : formatMoney(effectiveTotalCollected)}</p>
            <p className="mt-1 text-[11px] text-muted-foreground">
              API: {payment.apiTotalCollected === null ? 'Not reported' : formatMoney(payment.apiTotalCollected)}
              {payment.totalCollectedOverride !== null ? ' · manual override' : ''}
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-1"><CardTitle className="text-xs font-medium uppercase text-muted-foreground">Total received</CardTitle></CardHeader>
          <CardContent>
            <p className="text-xl font-semibold tabular-nums">{formatMoney(effectiveTotalReceived)}</p>
            <p className="mt-1 text-[11px] text-muted-foreground">
              API: {payment.apiTotalReceived === null ? 'Not reported' : formatMoney(payment.apiTotalReceived)}
              {payment.totalReceivedOverride !== null ? ' · manual override' : ''}
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-1"><CardTitle className="text-xs font-medium uppercase text-muted-foreground">Courier charges</CardTitle></CardHeader>
          <CardContent className="space-y-0.5 text-xs">
            {[
              ['Courier delivery charge', payment.deliveryCharge],
              ['Courier COD charge', payment.codCharge],
              ['Other courier charge', payment.otherCharge],
              ['Courier return charge', payment.returnCharge],
            ].map(([label, value]) => (
              <p key={String(label)} className="flex justify-between">
                <span className="text-muted-foreground">{String(label)}</span>
                <span className="tabular-nums">{formatMoney((value ?? 0) as number)}</span>
              </p>
            ))}
            <p className="flex justify-between border-t pt-0.5 font-medium"><span>Total</span><span className="tabular-nums">{formatMoney(deductions)}</span></p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-1"><CardTitle className="text-xs font-medium uppercase text-muted-foreground">Orders</CardTitle></CardHeader>
          <CardContent>
            <p className="text-xl font-semibold tabular-nums">{matchedCount} / {totalOrderCount}</p>
            <p className="mt-1 text-[11px] text-muted-foreground">Matched / total reported · {unmatchedCount} unmatched</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-1"><CardTitle className="text-xs font-medium uppercase text-muted-foreground">Bills</CardTitle></CardHeader>
          <CardContent className="space-y-0.5 text-sm">
            <p className="flex justify-between"><span className="text-muted-foreground">Due bills</span><span className="tabular-nums">{payment.dueBills ?? '—'}</span></p>
            <p className="flex justify-between"><span className="text-muted-foreground">Paid bills</span><span className="tabular-nums">{payment.paidBills ?? '—'}</span></p>
          </CardContent>
        </Card>
        <Card className={discrepancy !== 0 ? 'border-destructive/40' : undefined}>
          <CardHeader className="pb-1"><CardTitle className="text-xs font-medium uppercase text-muted-foreground">Matched-order difference</CardTitle></CardHeader>
          <CardContent>
            <p className={`text-xl font-semibold tabular-nums ${discrepancy !== 0 ? 'text-destructive' : ''}`}>{formatMoney(discrepancy)}</p>
            <p className="text-[11px] text-muted-foreground">Due {formatMoney(expectedTotal)} vs collected {formatMoney(matchedCollected)}.</p>
          </CardContent>
        </Card>
      </div>

      <Tabs id="match" defaultValue="matched" className="space-y-3">
        <TabsList aria-label="Courier payment orders">
          <TabsTrigger value="matched">Matched Orders ({matchedCount})</TabsTrigger>
          <TabsTrigger value="unmatched">Unmatched Orders ({unmatchedCount})</TabsTrigger>
        </TabsList>

        <TabsContent value="matched">
          {/* Associated orders (spec 12.4) */}
          <Card>
            <CardHeader className="flex-row items-center justify-between space-y-0">
              <CardTitle className="text-base">Associated orders</CardTitle>
              {canMatch ? (
                <MatchOrderDialog
                  paymentId={payment.id}
                  trigger={
                    <button type="button" className="text-xs underline">
                      Add order manually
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
                  description="Automatic matching links only system orders with an exact consignment ID from this courier."
                />
              ) : (
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow className="bg-muted/40 hover:bg-muted/40">
                        <TableHead className="pl-6">Order number</TableHead>
                        <TableHead>Customer</TableHead>
                        <TableHead>Order status</TableHead>
                        <TableHead className="text-right">Due to courier</TableHead>
                        <TableHead className="text-right">Courier collected</TableHead>
                        <TableHead className="text-right">Difference</TableHead>
                        <TableHead>Courier charges</TableHead>
                        <TableHead>Matched by</TableHead>
                        {canMatch ? <TableHead className="pr-6 text-right">Action</TableHead> : null}
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {payment.associations.map((association) => {
                        const collectable = Number(association.order.customerCollectable);
                        const advance = Number(association.order.amountPaid ?? 0);
                        const due = Math.max(0, collectable - advance);
                        const collected = Number(association.amount);
                        const difference = due - collected;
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
                            <TableCell className="text-sm">
                              <span className="block">{association.order.courierStatus.toLowerCase().replaceAll('_', ' ')}</span>
                              <span className="block text-[11px] text-muted-foreground">Advance {formatMoney(advance)} · collectable {formatMoney(collectable)}</span>
                            </TableCell>
                            <TableCell className="text-right tabular-nums">{formatMoney(due)}</TableCell>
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
                                  <RemovePaymentOrderButton
                                    paymentId={payment.id}
                                    associationId={association.id}
                                    orderCode={association.order.code}
                                  />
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
        </TabsContent>

        <TabsContent value="unmatched">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Unmatched courier orders</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              <p className="text-xs text-muted-foreground">
                These references come from the latest live courier detail response. Unmatched courier rows are displayed here only and are never saved as local orders.
              </p>
              {reconciliation.error ? (
                <p role="status" className="rounded-md border border-warning/40 bg-warning/10 p-3 text-xs text-muted-foreground">
                  {reconciliation.error}
                  {payment.unmatchedOrderCount ? ` The last saved reconciliation recorded ${payment.unmatchedOrderCount} unmatched row(s).` : ''}
                </p>
              ) : reconciliation.unmatchedRows.length === 0 ? (
                <EmptyState icon={Wallet} title="No unmatched orders" description="Every current courier consignment either matches an eligible system order or has already been reconciled." />
              ) : (
                <div className="space-y-1.5">
                  {reconciliation.unmatchedRows.map((record) => (
                    <div key={record.reference} className="flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2 text-xs">
                      <div className="min-w-0 space-y-0.5">
                        <p className="font-mono font-medium">{record.reference}</p>
                        <p className="break-all text-muted-foreground">
                          {record.consignmentId ? `Consignment ${record.consignmentId}` : 'No consignment ID'}
                          {record.invoice ? ` · invoice ${record.invoice}` : ''}
                          {record.trackingCode ? ` · tracking ${record.trackingCode}` : ''}
                        </p>
                        {record.recipientName || record.recipientPhone ? (
                          <p className="break-words text-muted-foreground">
                            {[record.recipientName, record.recipientPhone].filter(Boolean).join(' · ')}
                          </p>
                        ) : null}
                        {record.recipientAddress ? <p className="break-words text-muted-foreground">{record.recipientAddress}</p> : null}
                        <p className="flex flex-wrap gap-x-2 text-muted-foreground">
                          {record.status ? <span>Status: {record.status.toLowerCase().replaceAll('_', ' ')}</span> : null}
                          {record.totalLot !== null && record.totalLot !== undefined ? <span>Pieces: {record.totalLot}</span> : null}
                          {record.codAmount !== null && record.codAmount !== undefined ? <span>COD: {formatMoney(record.codAmount)}</span> : null}
                          {record.exchange ? <span>Exchange: {record.exchange}</span> : null}
                        </p>
                        {record.trackingLink ? <p className="break-all text-muted-foreground">Tracking link: {record.trackingLink}</p> : null}
                        {record.note ? <p className="break-words text-muted-foreground">Note: {record.note}</p> : null}
                        {record.createdAt || record.updatedAt ? (
                          <p className="text-[11px] text-muted-foreground">
                            {record.createdAt ? `Created ${formatDateTime(record.createdAt)}` : ''}
                            {record.createdAt && record.updatedAt ? ' · ' : ''}
                            {record.updatedAt ? `Updated ${formatDateTime(record.updatedAt)}` : ''}
                          </p>
                        ) : null}
                        <p className="text-muted-foreground">{record.reason}</p>
                      </div>
                      {canMatch && record.canManualMatch ? (
                        <MatchOrderDialog
                          paymentId={payment.id}
                          unmatchedReference={record.reference}
                          unmatchedConsignmentId={record.consignmentId}
                        />
                      ) : null}
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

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
