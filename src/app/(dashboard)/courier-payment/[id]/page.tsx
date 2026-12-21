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
import { RemovePaymentOrderButton } from '@/features/payments/ui/components/allocate-dialog';
import { AddDeliveryChargeButton } from '@/features/payments/ui/components/delivery-charge-dialog';
import { PaymentWarningChips, ResyncCourierPaymentButton, VerifyPaymentButton } from '@/features/payments/ui/components/payment-sync-dialogs';
import { getCourierPayment, getCourierPaymentReconciliationDetails, paymentWarnings } from '@/features/payments/server';
import { dec, formatMoney, money, type Decimal } from '@/lib/money';
import { formatDateTime } from '@/lib/dates';
import { loadOr404 } from '@/lib/not-found';

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const payment = await getCourierPayment(id).catch(() => null);
  return { title: payment ? `Courier Payment ${payment.paymentId}` : 'Courier Payment' };
}

/**
 * Courier payment reconciliation.
 *
 * This page compares what each consignment reported to the courier (its COD
 * amount) with what the payment statement says, using only values recorded
 * against this provider and this payment. Order profit/loss and the full
 * order-level money snapshot belong to the payment batch page.
 */
export default async function CourierPaymentDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePermission('payments.view');
  const { id } = await params;
  const payment = await loadOr404(() => getCourierPayment(id));
  const reconciliation = await getCourierPaymentReconciliationDetails(payment.id);
  const matchedAssociations = payment.associations.filter((association) => association.isActive && association.isIncluded);
  const removedAssociations = payment.associations.filter((association) => !association.isActive);
  const matchedCount = matchedAssociations.length;
  const removedCount = removedAssociations.length;
  const unmatchedCount = Math.max(reconciliation.unmatchedRows.length, payment.unmatchedOrderCount ?? 0);
  const totalOrderCount = reconciliation.totalOrderCount
    ?? payment.totalOrderCount
    ?? matchedCount + removedCount + unmatchedCount;

  // Courier payments are provider reconciliation records only: accounting lives in
  // payment batches, so nothing here is locked by an accounting batch.
  const canMatch = user.isAdministrator || user.permissions.has('payments.match');
  const canVerify = user.isAdministrator || user.permissions.has('payments.create');
  const canResync = user.isAdministrator || user.permissions.has('payments.sync');

  /*
   * Two different sources, deliberately kept apart:
   *
   *  - payment-level figures are what the courier API reported for the whole
   *    payment and were saved with it (`payment.paymentLevel`);
   *  - order-level figures are summed from the orders this payment is matched
   *    to, using their own collection and charge records.
   *
   * Neither is used to fill in the other.
   */
  const paymentLevel = payment.paymentLevel;
  const chargeFigures = [paymentLevel.deliveryCharge, paymentLevel.codCharge, paymentLevel.otherCharge, paymentLevel.returnCharge];
  const reportedCharges = chargeFigures.filter((figure) => figure.amount !== null);
  const chargeTotal = reportedCharges.length === 0 ? null : money(sumMoney(reportedCharges.map((figure) => figure.amount)));
  const chargesIncomplete = reportedCharges.length < chargeFigures.length;
  const warnings = paymentWarnings({ ...payment, unmatchedOrderCount: unmatchedCount });
  const provisionalCount = matchedAssociations.filter((association) => association.reconciliationDisplay.deliveryProvisional).length;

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
        breadcrumbs={[{ label: 'Courier Payment', href: '/courier-payment' }, { label: payment.paymentId }]}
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

      <h2 className="text-sm font-semibold">Courier reconciliation</h2>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <ReconciliationCard
          title="Collected reconciliation"
          courierLabel="Courier collected"
          ordersLabel="Orders collected"
          courierValue={paymentLevel.collected.amount}
          ordersValue={payment.financialSummary.ordersCollected}
          courierSource={paymentLevel.collected.sourceLabel}
          ordersSource="Matched orders · their collection records"
        />
        <ReconciliationCard
          title="Received reconciliation"
          courierLabel="Courier received"
          ordersLabel="Orders received"
          courierValue={paymentLevel.received.amount}
          ordersValue={payment.financialSummary.ordersReceived}
          courierSource={paymentLevel.received.sourceLabel}
          ordersSource="Matched orders · receivable after their charges"
        />
        <Card>
          <CardHeader className="pb-1"><CardTitle className="text-xs font-medium uppercase text-muted-foreground">Courier charges</CardTitle></CardHeader>
          <CardContent className="space-y-1 text-xs">
            {([
              ['Courier delivery charge', paymentLevel.deliveryCharge],
              ['Courier COD charge', paymentLevel.codCharge],
              ['Other charge', paymentLevel.otherCharge],
              ['Return charge', paymentLevel.returnCharge],
            ] as Array<[string, { amount: Decimal | null; sourceLabel: string }]>).map(([label, figure]) => (
              <p key={label} className="flex justify-between gap-2">
                <span className="text-muted-foreground">
                  {label}
                  <span className="block text-xs">{figure.sourceLabel}</span>
                </span>
                <span className="tabular-nums">{figure.amount === null ? 'Not reported' : formatMoney(figure.amount)}</span>
              </p>
            ))}
            <p className="flex justify-between border-t pt-1 font-medium">
              <span>Total reported</span>
              <span className="tabular-nums">{chargeTotal === null ? 'Not reported' : `${chargesIncomplete ? '≥ ' : ''}${formatMoney(chargeTotal)}`}</span>
            </p>
            <p className="text-xs text-muted-foreground">
              These are the payment&apos;s own charges as the courier reported them, not a sum of matched orders; a missing fee is never treated as zero.
            </p>
            {provisionalCount > 0 ? (
              <p className="text-xs text-warning">
                {provisionalCount} matched order(s) carry a provisional manual delivery charge. That per-consignment entry does not change the courier&apos;s payment-level figure above.
              </p>
            ) : null}
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-1"><CardTitle className="text-xs font-medium uppercase text-muted-foreground">Consignments</CardTitle></CardHeader>
          <CardContent className="space-y-1 text-sm">
            <CountRow label="Total reported" value={totalOrderCount} />
            <CountRow label="Matched and included" value={matchedCount} />
            <CountRow label="Removed" value={removedCount} />
            <CountRow label="Unmatched" value={unmatchedCount} />
            <p className="pt-1 text-xs text-muted-foreground">
              Only exact consignment matches count. The courier payment reconciles the courier statement; the payment batch owns the order-level snapshot and P/L.
            </p>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader className="pb-1">
          <CardTitle className="text-base">Where each figure comes from</CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow className="bg-muted/40 hover:bg-muted/40">
                  <TableHead className="pl-6">Figure</TableHead>
                  <TableHead>Source</TableHead>
                  <TableHead>Reported as</TableHead>
                  <TableHead className="pr-6 text-right">Value</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {([
                  ['Courier collected', 'Payment-level courier API response', paymentLevel.collected.sourceLabel, paymentLevel.collected.amount],
                  ['Orders collected', "Matching orders' financial records", 'Matched orders · their collection records', payment.financialSummary.ordersCollected],
                  ['Courier received', 'Payment-level courier API response', paymentLevel.received.sourceLabel, paymentLevel.received.amount],
                  ['Orders received', "Matching orders' financial records", 'Matched orders · receivable after their charges', payment.financialSummary.ordersReceived],
                  ['Courier delivery charge', 'Payment-level courier API response', paymentLevel.deliveryCharge.sourceLabel, paymentLevel.deliveryCharge.amount],
                  ['Courier COD charge', 'Payment-level courier API response', paymentLevel.codCharge.sourceLabel, paymentLevel.codCharge.amount],
                ] as Array<[string, string, string, Decimal | null]>).map(([figure, source, reportedAs, value]) => (
                  <TableRow key={figure}>
                    <TableCell className="pl-6 text-sm font-medium">{figure}</TableCell>
                    <TableCell className="text-xs text-muted-foreground">{source}</TableCell>
                    <TableCell className="text-xs text-muted-foreground">{reportedAs}</TableCell>
                    <TableCell className="pr-6 text-right tabular-nums">
                      {value === null ? <span className="text-muted-foreground">Not reported</span> : formatMoney(value)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <p className="px-6 py-2 text-xs text-muted-foreground">
            Payment-level figures are stored with the payment exactly as the courier reported them and never mixed with order totals. Order-level figures stay zero when nothing is matched, even if the courier reported a payment total.
          </p>
        </CardContent>
      </Card>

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
                  description="Removing an order keeps the match as history. The order stays in its payment batch; only this courier payment stops counting it."
                />
              ) : (
                <RemovedOrdersTable associations={removedAssociations} />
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
                            <p className="text-xs text-muted-foreground">{record.customerPhone ?? 'Phone not reported'}</p>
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

      <p className="text-xs text-muted-foreground">
        Courier payment figures come from this provider&apos;s own consignment records. Order collections, pre-collected money, other providers&apos; payments and payment-batch totals are never mixed into this page.
      </p>
    </div>
  );
}

type PaymentAssociationDetail = Awaited<ReturnType<typeof getCourierPayment>>['associations'][number];

function PaymentOrdersTable({
  paymentId,
  associations,
  canMatch,
}: {
  paymentId: string;
  associations: PaymentAssociationDetail[];
  canMatch: boolean;
}) {
  return (
    <div className="overflow-x-auto">
      <Table>
        <TableHeader>
          <TableRow className="bg-muted/40 hover:bg-muted/40">
            <TableHead className="pl-6">Order ID</TableHead>
            <TableHead>Customer</TableHead>
            <TableHead>Payment status</TableHead>
            <TableHead>Order status</TableHead>
            <TableHead className="text-right">Courier collected</TableHead>
            <TableHead className="text-right">Courier delivery charge</TableHead>
            <TableHead className="text-right">Courier COD charge</TableHead>
            <TableHead className="text-right">Net received</TableHead>
            {canMatch ? <TableHead className="pr-6 text-right">Action</TableHead> : null}
          </TableRow>
        </TableHeader>
        <TableBody>
          {associations.map((association) => {
            const display = association.reconciliationDisplay;
            return (
              <TableRow key={association.id}>
                <TableCell className="pl-6">
                  <Link href={`/orders/${association.order.id}`} className="font-mono text-sm underline-offset-2 hover:underline">
                    {association.order.code}
                  </Link>
                  <p className="break-all text-xs text-muted-foreground">
                    Consignment {association.order.consignment?.consignmentId ?? 'ID unavailable'}
                  </p>
                </TableCell>
                <TableCell className="text-sm">
                  <p>{association.order.customerName}</p>
                  <p className="text-xs text-muted-foreground">{association.order.customerPhone ?? 'Phone not recorded'}</p>
                  <p className="text-xs text-muted-foreground">
                    {association.order.deliveryDistrict ? `District: ${association.order.deliveryDistrict}` : 'District not recorded'}
                  </p>
                </TableCell>
                <TableCell>
                  <StatusBadge status={association.order.settlementStatus} />
                </TableCell>
                <TableCell>
                  <StatusBadge status={association.order.status} />
                  <p className="mt-1 text-xs text-muted-foreground">
                    Courier: {association.order.courierStatus.toLowerCase().replaceAll('_', ' ')}
                  </p>
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {display.collected === null ? (
                    <span className="text-muted-foreground">Not reported</span>
                  ) : (
                    formatMoney(display.collected)
                  )}
                  <p className="text-xs text-muted-foreground">
                    {display.cancelled ? 'Cancelled · 0' : display.collected === null ? 'COD amount not reported' : 'API COD amount'}
                  </p>
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {display.deliveryCharge === null ? (
                    <span className="text-muted-foreground">Not reported</span>
                  ) : (
                    formatMoney(display.deliveryCharge)
                  )}
                  {canMatch && display.deliveryCharge === null ? (
                    <div className="mt-1 flex justify-end">
                      <AddDeliveryChargeButton paymentId={paymentId} associationId={association.id} orderCode={association.order.code} />
                    </div>
                  ) : (
                    <p className="text-xs text-muted-foreground">
                      {display.deliverySource === 'MANUAL' ? 'Manual · provisional' : display.deliverySource === 'COURIER_API' ? 'Courier API' : 'Provider omitted'}
                    </p>
                  )}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {display.codCharge === null ? (
                    <span className="text-muted-foreground">Not calculated</span>
                  ) : (
                    formatMoney(display.codCharge)
                  )}
                  <p className="text-xs text-muted-foreground">
                    {display.codCharge === null ? 'Needs collected and delivery' : 'ROUND_HALF_UP 1%'}
                  </p>
                </TableCell>
                <TableCell className="text-right font-medium tabular-nums">
                  {display.netReceived === null ? (
                    <span className="font-normal text-muted-foreground">Empty</span>
                  ) : (
                    formatMoney(display.netReceived)
                  )}
                  <p className="text-xs font-normal text-muted-foreground">Collected − delivery − COD</p>
                </TableCell>
                {canMatch ? (
                  <TableCell className="pr-6 text-right">
                    <RemovePaymentOrderButton paymentId={paymentId} associationId={association.id} orderCode={association.order.code} />
                  </TableCell>
                ) : null}
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      <p className="px-6 py-2 text-xs text-muted-foreground">
        Collected is the courier&apos;s own COD amount for the consignment; a cancelled consignment stores zero. Delivery and COD are blank when the courier has not reported them, and a manual delivery charge is replaced by the courier&apos;s own value on the next sync.
      </p>
    </div>
  );
}

/** Removed associations stay visible with their actor, time and reason. */
function RemovedOrdersTable({ associations }: { associations: PaymentAssociationDetail[] }) {
  return (
    <div className="overflow-x-auto">
      <Table>
        <TableHeader>
          <TableRow className="bg-muted/40 hover:bg-muted/40">
            <TableHead className="pl-6">Order ID</TableHead>
            <TableHead>Customer</TableHead>
            <TableHead>Removed</TableHead>
            <TableHead>Reason</TableHead>
            <TableHead className="pr-6 text-right">Still active elsewhere</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {associations.map((association) => (
            <TableRow key={association.id}>
              <TableCell className="pl-6">
                <Link href={`/orders/${association.order.id}`} className="font-mono text-sm underline-offset-2 hover:underline">
                  {association.order.code}
                </Link>
                <p className="break-all text-xs text-muted-foreground">
                  Consignment {association.order.consignment?.consignmentId ?? 'ID unavailable'}
                </p>
              </TableCell>
              <TableCell className="text-sm">
                <p>{association.order.customerName}</p>
                <p className="text-xs text-muted-foreground">{association.order.customerPhone ?? 'Phone not recorded'}</p>
              </TableCell>
              <TableCell className="text-xs text-muted-foreground">
                {association.actorName ?? 'System'}
                {association.replacedAt ? (
                  <span className="block">{formatDateTime(association.replacedAt)}</span>
                ) : null}
              </TableCell>
              <TableCell className="max-w-sm text-xs text-muted-foreground">{association.replacedReason ?? association.inclusionReason ?? '—'}</TableCell>
              <TableCell className="pr-6 text-right text-xs text-muted-foreground">
                Order and payment-batch membership kept
              </TableCell>
            </TableRow>
          ))}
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
  ordersSource,
}: {
  title: string;
  courierLabel: string;
  ordersLabel: string;
  courierValue: Decimal | null;
  ordersValue: Decimal;
  courierSource: string;
  ordersSource: string;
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
        <p className="-mt-2 text-right text-xs text-muted-foreground">{courierSource}</p>
        <div className="flex items-start justify-between gap-2">
          <span className="text-muted-foreground">{ordersLabel}</span>
          <span className="text-right font-semibold tabular-nums">{formatMoney(ordersValue)}</span>
        </div>
        <p className="-mt-2 text-right text-xs text-muted-foreground">{ordersSource}</p>
        <div className="flex items-start justify-between gap-2 border-t pt-2">
          <span className="text-muted-foreground">Difference · courier − orders</span>
          <span className={`text-right font-semibold tabular-nums ${differenceTone}`}>{differenceText}</span>
        </div>
        <p className={`text-right text-xs ${differenceTone}`}>{differenceLabel}</p>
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

function sumMoney(values: Array<Decimal | null | undefined>): Decimal {
  return values.reduce<Decimal>((total, value) => total.plus(dec(value)), dec(0));
}
