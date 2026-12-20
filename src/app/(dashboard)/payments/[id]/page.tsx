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
import { CourierDeliveryChargeEditor } from '@/features/payments/components/courier-delivery-charge-editor';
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
  const unmatchedCount = Math.max(reconciliation.unmatchedRows.length, payment.unmatchedOrderCount ?? 0);
  const totalOrderCount = reconciliation.totalOrderCount
    ?? payment.totalOrderCount
    ?? matchedCount + removedCount + unmatchedCount;

  const canMatch = (user.isAdministrator || user.permissions.has('payments.match'))
    && payment.accountingStatus !== 'ACCOUNTED';
  const canVerify = (user.isAdministrator || user.permissions.has('payments.create'))
    && payment.accountingStatus !== 'ACCOUNTED';
  const canResync = (user.isAdministrator || user.permissions.has('payments.sync'))
    && payment.accountingStatus !== 'ACCOUNTED';

  // Payment-level API totals stay separate from the system order projection.
  const displayedCollected = payment.apiTotalCollected;
  const collectedSource = payment.apiTotalCollected !== null ? 'Payment ID API · read-only' : 'Not reported by API';
  const recordedReceived = !payment.isVerified && dec(payment.amount).greaterThan(0) ? payment.amount : null;
  const apiReceived = payment.apiTotalReceived ?? recordedReceived;
  const apiReceivedSource = payment.apiTotalReceived !== null
    ? 'Payment ID API'
    : recordedReceived !== null
      ? 'Manually recorded payment'
      : 'Not reported';
  const displayedCharges = {
    deliveryCharge: payment.deliveryCharge,
    codCharge: payment.codCharge,
    otherCharge: payment.otherCharge,
    returnCharge: payment.returnCharge,
  };
  const hasPaymentChargeData = payment.apiCharges !== null || Object.values(displayedCharges).some((value) => value !== null);
  const paymentChargeLabel = payment.apiCharges !== null
    ? 'Payment API charges (deducted once)'
    : payment.isVerified
      ? 'Sum of reported payment-level charge buckets'
      : 'Sum of manually recorded payment-level charge buckets';
  const chargeSource = (reported: Decimal | null) =>
    reported !== null ? (payment.isVerified ? 'Payment ID API' : 'Manual payment record') : 'Not reported';
  const warnings = paymentWarnings({ ...payment, unmatchedOrderCount: unmatchedCount });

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
          courierValue={displayedCollected}
          ordersValue={payment.financialSummary.ordersCollected}
          courierSource={collectedSource}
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
          <CardHeader className="pb-1"><CardTitle className="text-xs font-medium uppercase text-muted-foreground">Payment-level charges</CardTitle></CardHeader>
          <CardContent className="space-y-1 text-xs">
            {([
              ['Delivery charge bucket', displayedCharges.deliveryCharge],
              ['COD charge bucket', displayedCharges.codCharge],
              ['Other charge bucket', displayedCharges.otherCharge],
              ['Return charge bucket', displayedCharges.returnCharge],
            ] as Array<[string, Decimal | null]>).map(([label, value]) => (
              <p key={label} className="flex justify-between gap-2">
                <span className="text-muted-foreground">
                  {label}
                  <span className="block text-[10px]">{chargeSource(value)}</span>
                </span>
                <span className="tabular-nums">{value === null ? 'Not reported' : formatMoney(value)}</span>
              </p>
            ))}
            <p className="flex justify-between border-t pt-1 font-medium">
              <span>{paymentChargeLabel}</span>
              <span className="tabular-nums">{hasPaymentChargeData ? formatMoney(payment.financialSummary.paymentCharges) : 'Not reported'}</span>
            </p>
            <p className="text-[10px] text-muted-foreground">The aggregate Payment API charges value takes precedence over its component buckets and is deducted once. Individual order delivery charges are separate.</p>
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
            <p className="mt-1 text-[11px] text-muted-foreground">Included order P/L {formatMoney(payment.financialSummary.ordersProfitLoss)} − payment-level charges {hasPaymentChargeData ? formatMoney(payment.financialSummary.paymentCharges) : formatMoney(0)} (deducted once).</p>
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
                These are the latest saved unmatched consignment details. Resync fetches the current courier detail, matches exact consignment IDs again, and replaces this list. Unmatched consignments are never saved as local orders or included in order totals.
              </p>
              {reconciliation.error ? (
                <p role="status" className="rounded-md border border-warning/40 bg-warning/10 p-3 text-xs text-muted-foreground">
                  {reconciliation.error}
                </p>
              ) : null}
              {reconciliation.unmatchedRows.length === 0 ? (
                unmatchedCount > 0 ? (
                  <p className="rounded-md border p-3 text-xs text-muted-foreground">{unmatchedCount} unmatched consignment(s) are recorded, but their details are not available in this saved snapshot.</p>
                ) : reconciliation.hasSavedSnapshot || !reconciliation.error ? (
                  <EmptyState icon={Wallet} title="No unmatched consignments" description="Every current courier consignment either has an exact system-order match or has already been reconciled." />
                ) : null
              ) : (
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow className="bg-muted/40 hover:bg-muted/40">
                        <TableHead>Order ID (invoice)</TableHead>
                        <TableHead>Consignment ID</TableHead>
                        <TableHead>Customer</TableHead>
                        <TableHead className="text-right">COD</TableHead>
                        <TableHead className="text-right">Collected</TableHead>
                        <TableHead className="text-right">Delivery charge</TableHead>
                        <TableHead className="text-right">COD charge</TableHead>
                        <TableHead className="text-right">Total received</TableHead>
                        <TableHead>Reason</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {reconciliation.unmatchedRows.map((record, index) => (
                        <TableRow key={`${record.invoice ?? record.consignmentId ?? 'unmatched'}-${index}`}>
                          <TableCell className="font-mono">{record.invoice ?? 'Not reported'}</TableCell>
                          <TableCell className="font-mono">{record.consignmentId ?? 'Not reported'}</TableCell>
                          <TableCell>
                            <p>{record.customerName ?? 'Name not reported'}</p>
                            <p className="text-[11px] text-muted-foreground">{record.customerPhone ?? 'Phone not reported'}</p>
                          </TableCell>
                          <TableCell className="text-right tabular-nums">{record.codAmount === null ? 'Not reported' : formatMoney(record.codAmount)}</TableCell>
                          <TableCell className="text-right tabular-nums">{record.collectedAmount === null ? 'Not reported' : formatMoney(record.collectedAmount)}</TableCell>
                          <TableCell className="text-right tabular-nums">{record.deliveryCharge === null ? 'Not reported' : formatMoney(record.deliveryCharge)}</TableCell>
                          <TableCell className="text-right tabular-nums">{record.codCharge === null ? 'Not reported' : formatMoney(record.codCharge)}</TableCell>
                          <TableCell className="text-right font-medium tabular-nums">{record.totalReceived === null ? 'Not reported' : formatMoney(record.totalReceived)}</TableCell>
                          <TableCell className="max-w-xs text-xs text-muted-foreground">{record.reason}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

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
            <TableHead className="text-right">Payment API collected</TableHead>
            <TableHead className="text-right">Order courier collected</TableHead>
            <TableHead className="text-right">Payment-row delivery</TableHead>
            <TableHead className="text-right">Order delivery charge</TableHead>
            <TableHead className="text-right">Payment-row COD</TableHead>
            <TableHead className="text-right">Payment-row received</TableHead>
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
                  {association.courierCollectedAmount === null ? 'Not reported' : formatMoney(association.courierCollectedAmount)}
                  <p className="text-[10px] text-muted-foreground">Payment API consignment detail</p>
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {association.order.courierCollectedAmount === null ? 'Not reported' : formatMoney(association.order.courierCollectedAmount)}
                  <p className="text-[10px] text-muted-foreground">Order webhook record</p>
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {association.allocatedDelivery === null ? 'Not reported' : formatMoney(association.allocatedDelivery)}
                  <p className="text-[10px] text-muted-foreground">Payment API consignment detail</p>
                </TableCell>
                <TableCell className="min-w-44 text-right tabular-nums">
                  <p>{association.order.courierDeductionDelivery === null ? 'Missing' : formatMoney(association.order.courierDeductionDelivery)}</p>
                  <p className="text-[10px] text-muted-foreground">Order webhook/manual record</p>
                  <div className="mt-1 flex justify-end">
                    <CourierDeliveryChargeEditor
                      orderId={association.order.id}
                      orderCode={association.order.code}
                      value={association.order.courierDeductionDelivery?.toString() ?? null}
                      disabled={!canMatch}
                      compact
                    />
                  </div>
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {association.allocatedCod === null ? 'Not reported' : formatMoney(association.allocatedCod)}
                  <p className="text-[10px] text-muted-foreground">Payment API consignment detail</p>
                </TableCell>
                <TableCell className="text-right font-medium tabular-nums">
                  {association.receivedFromCourier === null ? 'Not reported' : formatMoney(association.receivedFromCourier)}
                  <p className="text-[10px] font-normal text-muted-foreground">Payment API row totals only</p>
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
      <p className="px-6 py-2 text-[11px] text-muted-foreground">
        Payment API fields and the order’s webhook/manual values are displayed separately. Missing payment-row values remain unreported; the order delivery charge can be added here without editing collection or COD fields.
      </p>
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
