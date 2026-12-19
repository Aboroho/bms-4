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
import { ReAddPaymentOrderButton, RemovePaymentOrderButton } from '@/features/payments/components/allocate-dialog';
import { AllocateDeductionDialog } from '@/features/payments/components/payment-match-dialogs';
import { PaymentWarningChips, ResyncCourierPaymentButton, VerifyPaymentButton } from '@/features/payments/components/payment-sync-dialogs';
import { getCourierPayment, getCourierPaymentReconciliationDetails, paymentWarnings } from '@/features/payments/service';
import { dec, formatMoney, money, type Decimal } from '@/lib/money';
import { formatDateTime } from '@/lib/dates';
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
  const matchedAssociations = payment.associations.filter((association) => association.isIncluded);
  const removedAssociations = payment.associations.filter((association) => !association.isIncluded);
  const matchedCount = matchedAssociations.length;
  const removedCount = removedAssociations.length;
  const unmatchedCount = reconciliation.error === null
    ? reconciliation.unmatchedRows.length
    : payment.unmatchedOrderCount ?? 0;
  const totalOrderCount = reconciliation.totalOrderCount
    ?? payment.totalOrderCount
    ?? matchedCount + removedCount + unmatchedCount;

  const canMatch = (user.isAdministrator || user.permissions.has('payments.match'))
    && payment.accountingStatus !== 'ACCOUNTED';
  const canVerify = (user.isAdministrator || user.permissions.has('payments.create'))
    && payment.accountingStatus !== 'ACCOUNTED';
  const canResync = (user.isAdministrator || user.permissions.has('payments.sync'))
    && payment.accountingStatus !== 'ACCOUNTED';

  const deductions = money(sumMoney([
    payment.deliveryCharge,
    payment.codCharge,
    payment.otherCharge,
    payment.returnCharge,
  ]));
  const allocatedDeductions = money(dec(payment.allocatedDeductions));
  const remainingDeductions = deductions.minus(allocatedDeductions);
  const unallocatedDeductions = remainingDeductions.greaterThan(0) ? remainingDeductions : dec(0);
  const warnings = paymentWarnings({ ...payment, unmatchedOrderCount: unmatchedCount });
  const apiReceived = payment.apiTotalReceived
    ?? (!payment.isVerified && dec(payment.amount).greaterThan(0) ? payment.amount : null);
  const apiReceivedSource = payment.apiTotalReceived !== null
    ? 'Courier API'
    : apiReceived !== null
      ? 'Recorded amount'
      : 'Not reported';

  return (
    <div className="space-y-5">
      <PageHeader
        title={`Courier Payment ${payment.paymentId}`}
        description={
          <div className="space-y-1.5 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-muted-foreground">{payment.provider}</span>
              <span className="text-xs text-muted-foreground">Courier API status</span>
              <StatusBadge
                status={payment.apiStatus}
                label={payment.apiStatusLabel ?? payment.apiStatus ?? 'Not reported'}
              />
              <Badge variant="outline">
                Accounting: {payment.accountingStatus === 'ACCOUNTED' ? 'Accounted' : 'Not Accounted'}
              </Badge>
              <Badge variant="outline">{payment.method ?? 'Method not reported'}</Badge>
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
              {payment.apiCreatedAt ? <span>API created {formatDateTime(payment.apiCreatedAt)}</span> : null}
              {payment.apiReadyAt ? <span>Ready {formatDateTime(payment.apiReadyAt)}</span> : null}
              {payment.paidAt ? <span>Paid {formatDateTime(payment.paidAt)}</span> : null}
              {!payment.apiCreatedAt && !payment.apiReadyAt && !payment.paidAt
                ? <span>Record created {formatDateTime(payment.createdAt)}</span>
                : null}
              <span>{totalOrderCount} total consignment(s)</span>
              <span>{matchedCount} matched · {removedCount} removed · {unmatchedCount} unmatched</span>
            </div>
          </div>
        }
        breadcrumbs={[{ label: 'Courier Payment', href: '/payments' }, { label: payment.paymentId }]}
        actions={
          <div className="flex flex-wrap gap-2">
            {canVerify && (!payment.isVerified || payment.status === 'UNVERIFIED') ? <VerifyPaymentButton paymentId={payment.id} /> : null}
            {canResync ? <ResyncCourierPaymentButton paymentId={payment.id} /> : null}
          </div>
        }
      />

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
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
        <ReconciliationCard
          title="Collected reconciliation"
          courierLabel="Courier Collected"
          ordersLabel="Orders Collected"
          courierValue={payment.apiTotalCollected}
          ordersValue={payment.financialSummary.ordersCollected}
          courierSource={payment.apiTotalCollected === null ? 'Not reported by API' : 'Courier API · read-only'}
        />
        <ReconciliationCard
          title="Received reconciliation"
          courierLabel="Courier Received"
          ordersLabel="Orders Received"
          courierValue={apiReceived}
          ordersValue={payment.financialSummary.ordersReceived}
          courierSource={apiReceivedSource}
        />
        <Card>
          <CardHeader className="pb-1"><CardTitle className="text-xs font-medium uppercase text-muted-foreground">Courier charges · API</CardTitle></CardHeader>
          <CardContent className="space-y-1 text-xs">
            {[
              ['Delivery charge', payment.deliveryCharge],
              ['COD charge', payment.codCharge],
              ['Other charge', payment.otherCharge],
              ['Return charge', payment.returnCharge],
            ].map(([label, value]) => (
              <p key={String(label)} className="flex justify-between gap-2">
                <span className="text-muted-foreground">{String(label)}</span>
                <span className="tabular-nums">{formatMoney((value ?? 0) as number)}</span>
              </p>
            ))}
            <p className="flex justify-between border-t pt-1 font-medium">
              <span>Total</span><span className="tabular-nums">{formatMoney(deductions)}</span>
            </p>
            <p className="text-[10px] text-muted-foreground">API-derived amounts are read-only and change only on synchronization.</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-1"><CardTitle className="text-xs font-medium uppercase text-muted-foreground">Consignments</CardTitle></CardHeader>
          <CardContent className="space-y-1 text-sm">
            <CountRow label="Total reported" value={totalOrderCount} />
            <CountRow label="Matched and included" value={matchedCount} />
            <CountRow label="Removed from totals" value={removedCount} />
            <CountRow label="Unmatched" value={unmatchedCount} />
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-1"><CardTitle className="text-xs font-medium uppercase text-muted-foreground">Payment P/L</CardTitle></CardHeader>
          <CardContent>
            <p className={`text-xl font-semibold tabular-nums ${payment.financialSummary.profitLossAmount.lessThan(0) ? 'text-destructive' : 'text-success'}`}>
              {formatMoney(payment.financialSummary.profitLossAmount)}
            </p>
            <p className="mt-1 text-[11px] text-muted-foreground">Sum of included matched orders’ individual shared P/L only.</p>
          </CardContent>
        </Card>
      </div>

      <Tabs id="match" defaultValue="matched" className="space-y-3">
        <TabsList aria-label="Courier payment orders">
          <TabsTrigger value="matched">Matched ({matchedCount})</TabsTrigger>
          <TabsTrigger value="removed">Removed ({removedCount})</TabsTrigger>
          <TabsTrigger value="unmatched">Unmatched ({unmatchedCount})</TabsTrigger>
        </TabsList>

        <TabsContent value="matched">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Matched orders · included in payment totals</CardTitle>
            </CardHeader>
            <CardContent className="p-0">
              {matchedAssociations.length === 0 ? (
                <EmptyState
                  icon={Wallet}
                  title="Nothing matched yet"
                  description="Only exact consignment ID matches are included. Removed matches remain available in the Removed tab."
                />
              ) : (
                <PaymentOrdersTable
                  paymentId={payment.id}
                  associations={matchedAssociations}
                  canMatch={canMatch}
                  included
                />
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="removed">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Removed exact matches · excluded from payment totals</CardTitle>
            </CardHeader>
            <CardContent className="p-0">
              {removedAssociations.length === 0 ? (
                <EmptyState
                  icon={Wallet}
                  title="No removed matches"
                  description="Removing an order changes only its inclusion state. Its exact match, consignment ID, and order remain attached to this payment."
                />
              ) : (
                <PaymentOrdersTable
                  paymentId={payment.id}
                  associations={removedAssociations}
                  canMatch={canMatch}
                  included={false}
                />
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="unmatched">
          <Card>
            <CardHeader><CardTitle className="text-base">Unmatched courier consignments</CardTitle></CardHeader>
            <CardContent className="space-y-2">
              <p className="text-xs text-muted-foreground">
                These are live API references with no eligible exact consignment ID match. They are never saved as local orders and never enter financial calculations.
              </p>
              {reconciliation.error ? (
                <p role="status" className="rounded-md border border-warning/40 bg-warning/10 p-3 text-xs text-muted-foreground">
                  {reconciliation.error}
                  {payment.unmatchedOrderCount ? ` The last saved reconciliation recorded ${payment.unmatchedOrderCount} unmatched row(s).` : ''}
                </p>
              ) : reconciliation.unmatchedRows.length === 0 ? (
                <EmptyState icon={Wallet} title="No unmatched consignments" description="Every current courier consignment either has an exact system-order match or has already been reconciled." />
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
                          {record.status ? <span>Courier delivery: {record.status.toLowerCase().replaceAll('_', ' ')}</span> : null}
                          {record.totalLot !== null && record.totalLot !== undefined ? <span>Pieces: {record.totalLot}</span> : null}
                          {record.codAmount !== null && record.codAmount !== undefined ? <span>COD value: {formatMoney(record.codAmount)}</span> : null}
                          {record.exchange ? <span>Exchange: {record.exchange}</span> : null}
                        </p>
                        {record.trackingLink ? <p className="break-all text-muted-foreground">Tracking link: {record.trackingLink}</p> : null}
                        {record.note ? <p className="break-words text-muted-foreground">Note: {record.note}</p> : null}
                        {record.createdAt || record.updatedAt ? (
                          <p className="text-[11px] text-muted-foreground">
                            {record.createdAt ? `Consignment created ${formatDateTime(record.createdAt)}` : ''}
                            {record.createdAt && record.updatedAt ? ' · ' : ''}
                            {record.updatedAt ? `Updated ${formatDateTime(record.updatedAt)}` : ''}
                          </p>
                        ) : null}
                        <p className="text-muted-foreground">{record.reason}</p>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      <Card>
        <CardHeader className="flex-row items-center justify-between space-y-0">
          <div>
            <CardTitle className="text-base">Deduction allocation</CardTitle>
            <p className="text-xs text-muted-foreground">
              Allocation only affects included matched orders. API-reported charges themselves remain read-only.
            </p>
          </div>
          {canMatch ? (
            <AllocateDeductionDialog
              paymentId={payment.id}
              orders={matchedAssociations.map((association) => ({ id: association.order.id, code: association.order.code }))}
              unallocated={unallocatedDeductions.toFixed(2)}
            />
          ) : null}
        </CardHeader>
        <CardContent className="grid gap-2 text-sm sm:grid-cols-3">
          <SummaryAmount label="Total API deductions" value={deductions} />
          <SummaryAmount label="Allocated to included orders" value={allocatedDeductions} />
          <div className={`rounded-md border p-2 ${unallocatedDeductions.greaterThan(0) ? 'border-warning/40 bg-warning/10' : ''}`}>
            <p className="text-xs text-muted-foreground">Unallocated deductions</p>
            <p className="font-medium tabular-nums">{formatMoney(unallocatedDeductions)}</p>
          </div>
        </CardContent>
      </Card>

      {payment.replaced.length > 0 ? (
        <Card>
          <CardHeader><CardTitle className="text-base">Association history</CardTitle></CardHeader>
          <CardContent className="space-y-1.5">
            {payment.replaced.map((entry) => (
              <div key={entry.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2 text-xs text-muted-foreground">
                <span>
                  <Link href={`/orders/${entry.order.id}`} className="font-mono underline-offset-2 hover:underline">{entry.order.code}</Link>{' '}
                  no longer matched to this payment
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

type PaymentAssociationDetail = Awaited<ReturnType<typeof getCourierPayment>>['associations'][number];

function PaymentOrdersTable({
  paymentId,
  associations,
  canMatch,
  included,
}: {
  paymentId: string;
  associations: PaymentAssociationDetail[];
  canMatch: boolean;
  included: boolean;
}) {
  return (
    <div className="overflow-x-auto">
      <Table>
        <TableHeader>
          <TableRow className="bg-muted/40 hover:bg-muted/40">
            <TableHead className="pl-6">Order ID / code</TableHead>
            <TableHead>Customer</TableHead>
            <TableHead>Payment status</TableHead>
            <TableHead>Order status</TableHead>
            <TableHead className="text-right">Pre-collected</TableHead>
            <TableHead className="text-right">Courier collected</TableHead>
            <TableHead className="text-right">Courier delivery</TableHead>
            <TableHead className="text-right">Courier COD</TableHead>
            <TableHead className="pr-6 text-right">Individual P/L</TableHead>
            {canMatch ? <TableHead className="pr-6 text-right">Inclusion</TableHead> : null}
          </TableRow>
        </TableHeader>
        <TableBody>
          {associations.map((association) => {
            const profit = association.financials.profitLossAmount;
            return (
              <TableRow key={association.id}>
                <TableCell className="pl-6">
                  <Link href={`/orders/${association.order.id}`} className="font-mono text-sm underline-offset-2 hover:underline">
                    {association.order.code}
                  </Link>
                  <p className="break-all text-[11px] text-muted-foreground">
                    Consignment {association.order.consignment?.consignmentId ?? 'ID unavailable'}
                  </p>
                  {!included && association.inclusionReason ? (
                    <p className="mt-1 max-w-sm text-[11px] text-muted-foreground">
                      Removed by {association.inclusionActorName ?? 'staff'}
                      {association.inclusionChangedAt ? ` · ${formatDateTime(association.inclusionChangedAt)}` : ''}
                      {` · ${association.inclusionReason}`}
                    </p>
                  ) : null}
                </TableCell>
                <TableCell className="text-sm">
                  <p>{association.order.customerName}</p>
                  <p className="text-[11px] text-muted-foreground">{association.order.customerPhone ?? 'Phone not recorded'}</p>
                  <p className="text-[11px] text-muted-foreground">
                    {association.order.deliveryDistrict ? `District: ${association.order.deliveryDistrict}` : 'District not recorded'}
                  </p>
                </TableCell>
                <TableCell><StatusBadge status={association.order.settlementStatus} /></TableCell>
                <TableCell>
                  <StatusBadge status={association.order.status} />
                  <p className="mt-1 text-[11px] text-muted-foreground">
                    Courier: {association.order.courierStatus.toLowerCase().replaceAll('_', ' ')}
                  </p>
                </TableCell>
                <TableCell className="text-right tabular-nums">{formatMoney(association.order.amountPaid ?? 0)}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {association.courierCollectedAmount === null
                    ? <span className="text-muted-foreground">Not reported</span>
                    : formatMoney(association.courierCollectedAmount)}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {association.allocatedDelivery === null
                    ? <span className="text-muted-foreground">Not reported</span>
                    : formatMoney(association.allocatedDelivery)}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {association.allocatedCod === null
                    ? <span className="text-muted-foreground">Not reported</span>
                    : formatMoney(association.allocatedCod)}
                </TableCell>
                <TableCell className={`pr-6 text-right font-medium tabular-nums ${profit.lessThan(0) ? 'text-destructive' : ''}`}>
                  {formatMoney(profit)}
                  <p className="text-[10px] font-normal text-muted-foreground">
                    {association.matchedBy === 'AUTOMATIC' ? 'Exact consignment match' : 'Manual match'}
                  </p>
                </TableCell>
                {canMatch ? (
                  <TableCell className="pr-6 text-right">
                    {included ? (
                      <RemovePaymentOrderButton paymentId={paymentId} associationId={association.id} orderCode={association.order.code} />
                    ) : (
                      <ReAddPaymentOrderButton paymentId={paymentId} associationId={association.id} orderCode={association.order.code} />
                    )}
                  </TableCell>
                ) : null}
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}

function ReconciliationCard({
  title,
  courierLabel,
  ordersLabel,
  courierValue,
  ordersValue,
  courierSource,
}: {
  title: string;
  courierLabel: string;
  ordersLabel: string;
  courierValue: Decimal | null;
  ordersValue: Decimal;
  courierSource: string;
}) {
  const difference = courierValue === null ? null : money(courierValue.minus(ordersValue));
  const differenceTone = difference === null
    ? 'text-muted-foreground'
    : difference.greaterThan(0)
      ? 'text-success'
      : difference.lessThan(0)
        ? 'text-destructive'
        : 'text-muted-foreground';
  const differenceLabel = difference === null
    ? 'Not comparable'
    : difference.greaterThan(0)
      ? 'Courier higher'
      : difference.lessThan(0)
        ? 'Courier lower'
        : 'Even';
  const differenceText = difference === null
    ? 'Not reported'
    : difference.greaterThan(0)
      ? `+${formatMoney(difference)}`
      : formatMoney(difference);

  return (
    <Card>
      <CardHeader className="pb-1"><CardTitle className="text-xs font-medium uppercase text-muted-foreground">{title}</CardTitle></CardHeader>
      <CardContent className="space-y-2 text-sm">
        <div className="flex items-start justify-between gap-2">
          <span className="text-muted-foreground">{courierLabel}</span>
          <span className="text-right font-semibold tabular-nums">{courierValue === null ? 'Not reported' : formatMoney(courierValue)}</span>
        </div>
        <p className="-mt-2 text-right text-[10px] text-muted-foreground">{courierSource}</p>
        <div className="flex items-start justify-between gap-2">
          <span className="text-muted-foreground">{ordersLabel}</span>
          <span className="text-right font-semibold tabular-nums">{formatMoney(ordersValue)}</span>
        </div>
        <div className="flex items-start justify-between gap-2 border-t pt-2">
          <span className="text-muted-foreground">Difference · courier − orders</span>
          <span className={`text-right font-semibold tabular-nums ${differenceTone}`}>{differenceText}</span>
        </div>
        <p className={`text-right text-[10px] ${differenceTone}`}>{differenceLabel}</p>
      </CardContent>
    </Card>
  );
}

function CountRow({ label, value }: { label: string; value: number }) {
  return (
    <p className="flex justify-between gap-2">
      <span className="text-muted-foreground">{label}</span>
      <span className="tabular-nums">{value}</span>
    </p>
  );
}

function SummaryAmount({ label, value }: { label: string; value: Decimal }) {
  return (
    <div className="rounded-md border p-2">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="font-medium tabular-nums">{formatMoney(value)}</p>
    </div>
  );
}

function sumMoney(values: Array<Decimal | null | undefined>): Decimal {
  return values.reduce<Decimal>((total, value) => total.plus(dec(value)), dec(0));
}
