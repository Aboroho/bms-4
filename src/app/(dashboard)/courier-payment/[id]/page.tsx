import type { Metadata } from 'next';
import Link from 'next/link';
import { AlertTriangle, ChevronDown, Wallet } from 'lucide-react';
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
import {
  ConsignmentCountCard,
  PaymentDetailsDisclosure,
  PaymentSummarySection,
} from '@/features/payments/ui/components/payment-summary-panel';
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
 * The page prepares data (permissions, counts, payment-level figures and their
 * provenance) and hands it to presentational components. Payment-level figures
 * are what the courier API reported for the whole payment; order-level figures
 * are summed from the matched orders' own records. Neither fills in the other.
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

  const paymentLevel = payment.paymentLevel;
  const chargeFigures = [paymentLevel.deliveryCharge, paymentLevel.codCharge, paymentLevel.otherCharge, paymentLevel.returnCharge];
  const reportedCharges = chargeFigures.filter((figure) => figure.amount !== null);
  const chargeTotal = reportedCharges.length === 0 ? null : money(sumMoney(reportedCharges.map((figure) => figure.amount)));
  const chargesIncomplete = reportedCharges.length < chargeFigures.length;
  const warnings = paymentWarnings({ ...payment, unmatchedOrderCount: unmatchedCount });
  const provisionalCount = matchedAssociations.filter((association) => association.reconciliationDisplay.deliveryProvisional).length;

  // Provenance of every figure, kept together in one place instead of a
  // second full-width table above the orders.
  const sourceRows = [
    { figure: 'Courier collected', origin: 'Payment-level courier API response', reportedAs: paymentLevel.collected.sourceLabel, value: paymentLevel.collected.amount },
    { figure: 'Orders collected', origin: "Matching orders' financial records", reportedAs: 'Matched orders · their collection records', value: payment.financialSummary.ordersCollected },
    { figure: 'Courier received', origin: 'Payment-level courier API response', reportedAs: paymentLevel.received.sourceLabel, value: paymentLevel.received.amount },
    { figure: 'Orders received', origin: "Matching orders' financial records", reportedAs: 'Matched orders · receivable after their charges', value: payment.financialSummary.ordersReceived },
    { figure: 'Courier delivery charge', origin: 'Payment-level courier API response', reportedAs: paymentLevel.deliveryCharge.sourceLabel, value: paymentLevel.deliveryCharge.amount },
    { figure: 'Courier COD charge', origin: 'Payment-level courier API response', reportedAs: paymentLevel.codCharge.sourceLabel, value: paymentLevel.codCharge.amount },
  ];

  return (
    <div className="space-y-5">
      <PageHeader
        title={payment.paymentId}
        badge={<Badge variant="outline">Courier payment</Badge>}
        description={
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
            <span className="font-medium text-foreground">{payment.provider}</span>
            <span className="flex items-center gap-1.5">
              <span>API status</span>
              <StatusBadge
                status={payment.apiStatus}
                label={payment.apiStatusLabel ?? payment.apiStatus ?? 'Not reported'}
              />
            </span>
            <Badge variant="outline">{payment.method ?? 'Method not reported'}</Badge>
            {payment.apiCreatedAt ? <span>Created {formatDateTime(payment.apiCreatedAt)}</span> : null}
            {payment.apiReadyAt ? <span>Ready {formatDateTime(payment.apiReadyAt)}</span> : null}
            {payment.paidAt ? <span>Paid {formatDateTime(payment.paidAt)}</span> : null}
            {!payment.apiCreatedAt && !payment.apiReadyAt && !payment.paidAt
              ? <span>Record created {formatDateTime(payment.createdAt)}</span>
              : null}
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

      {warnings.length > 0 || payment.verificationError || provisionalCount > 0 ? (
        <div className="space-y-1 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <AlertTriangle className="size-4 text-warning" />
            <span className="font-medium">Needs attention</span>
            <PaymentWarningChips warnings={warnings} />
          </div>
          {provisionalCount > 0 ? (
            <p className="text-xs text-muted-foreground">
              {provisionalCount} matched order(s) carry a provisional manual delivery charge. That per-consignment entry does not change the courier&apos;s payment-level figure below.
            </p>
          ) : null}
          {payment.verificationError ? <p className="text-xs text-muted-foreground">{payment.verificationError}</p> : null}
        </div>
      ) : null}

      <div className="space-y-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-sm font-semibold">Payment summary</h2>
          <p className="text-xs text-muted-foreground">
            What {payment.provider} reported for this whole payment · order totals are counted separately below
          </p>
        </div>
        <PaymentSummarySection
          figures={{
            received: paymentLevel.received.amount,
            collected: paymentLevel.collected.amount,
            deliveryCharge: paymentLevel.deliveryCharge.amount,
            codCharge: paymentLevel.codCharge.amount,
          }}
          sources={{
            received: paymentLevel.received.sourceLabel,
            collected: paymentLevel.collected.sourceLabel,
            deliveryCharge: paymentLevel.deliveryCharge.sourceLabel,
            codCharge: paymentLevel.codCharge.sourceLabel,
          }}
        />
      </div>

      <div className="grid gap-3 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <ReconciliationCard paymentLevel={paymentLevel} financialSummary={payment.financialSummary} />
        <ConsignmentCountCard
          total={totalOrderCount}
          matched={matchedCount}
          removed={removedCount}
          unmatched={unmatchedCount}
          note={
            <>
              Only exact consignment-ID matches count. The courier payment reconciles the courier statement; the payment batch owns the order-level snapshot and P/L.
            </>
          }
        />
      </div>

      <PaymentDetailsDisclosure
        title="More payment details"
        sourceTitle="Where each figure comes from"
        charges={[
          { label: 'Other charge', sourceLabel: paymentLevel.otherCharge.sourceLabel, amount: paymentLevel.otherCharge.amount },
          { label: 'Return charge', sourceLabel: paymentLevel.returnCharge.sourceLabel, amount: paymentLevel.returnCharge.amount },
        ]}
        sourceRows={sourceRows}
        chargeTotal={chargeTotal}
        chargesIncomplete={chargesIncomplete}
      />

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
            <CardContent className="space-y-2 p-4 sm:p-6">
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
                <>
                  {/* Desktop: the full consignment row. Mobile: one expandable row per consignment. */}
                  <div className="hidden overflow-x-auto md:block">
                    <Table className="[&_th]:whitespace-normal [&_th]:px-2.5 [&_td]:px-2.5">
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
                            <TableCell className="max-w-[9rem] text-xs leading-snug text-muted-foreground">{record.reason}</TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>

                  <div className="divide-y md:hidden">
                    {reconciliation.unmatchedRows.map((record, index) => (
                      <details key={`${record.invoice ?? record.consignmentId ?? 'unmatched'}-${index}`} className="group">
                        <summary className="flex cursor-pointer list-none items-start justify-between gap-3 py-3 [&::-webkit-details-marker]:hidden">
                          <span className="min-w-0">
                            <span className="block font-mono text-sm">{record.invoice ?? 'Not reported'}</span>
                            <span className="block text-xs text-muted-foreground">{record.customerName ?? 'Name not reported'}</span>
                          </span>
                          <span className="flex shrink-0 items-center gap-2 text-right">
                            <span>
                              <span className="block text-sm font-semibold tabular-nums">
                                {record.totalReceived === null ? <span className="font-normal text-muted-foreground">Not reported</span> : formatMoney(record.totalReceived)}
                              </span>
                              <span className="block text-[11px] text-muted-foreground">Total received</span>
                            </span>
                            <ChevronDown aria-hidden className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" />
                          </span>
                        </summary>
                        <div className="space-y-2 pb-3 text-xs">
                          <p className="break-words text-muted-foreground">Consignment ID: <span className="font-mono text-foreground">{record.consignmentId ?? 'Not reported'}</span></p>
                          <p className="text-muted-foreground">Phone: <span className="text-foreground">{record.customerPhone ?? 'Phone not reported'}</span></p>
                          <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5">
                            <dt className="text-muted-foreground">COD</dt>
                            <dd className="text-right tabular-nums">{record.codAmount === null ? 'Not reported' : formatMoney(record.codAmount)}</dd>
                            <dt className="text-muted-foreground">Collected</dt>
                            <dd className="text-right tabular-nums">{record.collectedAmount === null ? 'Not reported' : formatMoney(record.collectedAmount)}</dd>
                            <dt className="text-muted-foreground">Delivery charge</dt>
                            <dd className="text-right tabular-nums">{record.deliveryCharge === null ? 'Not reported' : formatMoney(record.deliveryCharge)}</dd>
                            <dt className="text-muted-foreground">COD charge</dt>
                            <dd className="text-right tabular-nums">{record.codCharge === null ? 'Not reported' : formatMoney(record.codCharge)}</dd>
                          </dl>
                          <p className="rounded-md bg-muted/40 p-2 leading-snug text-muted-foreground">
                            <span className="font-medium text-foreground">Reason: </span>
                            {record.reason}
                          </p>
                        </div>
                      </details>
                    ))}
                  </div>
                </>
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

/**
 * Matched orders. Desktop keeps the reconciliation table; phones get one
 * expandable row per order so nothing needs a horizontal scroll.
 */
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
    <>
      <div className="hidden overflow-x-auto md:block">
        {/* Wrapping headers and tighter cells keep the useful columns on screen
            instead of pushing Net received and the actions out of view. */}
        <Table className="[&_th]:whitespace-normal [&_th]:px-2.5 [&_td]:px-2.5">
          <TableHeader>
            <TableRow className="bg-muted/40 hover:bg-muted/40">
              <TableHead className="pl-6">Order ID</TableHead>
              <TableHead>Customer</TableHead>
              <TableHead>Status</TableHead>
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
                    <p className="break-words text-xs text-muted-foreground">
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
                  <TableCell className="text-xs">
                    <p className="text-muted-foreground">Payment status</p>
                    <StatusBadge status={association.order.settlementStatus} />
                    <p className="mt-1.5 text-muted-foreground">Order status</p>
                    <StatusBadge status={association.order.status} />
                    <p className="mt-1 text-muted-foreground">
                      Courier: {association.order.courierStatus.toLowerCase().replaceAll('_', ' ')}
                    </p>
                  </TableCell>
                  <TableCell className="text-right text-xs tabular-nums">
                    <span className="text-sm">
                      {display.collected === null ? <span className="text-muted-foreground">Not reported</span> : formatMoney(display.collected)}
                    </span>
                    <p className="ml-auto max-w-[8.5rem] text-muted-foreground">
                      {display.cancelled ? 'Cancelled · 0' : display.collected === null ? 'COD amount not reported' : 'API COD amount'}
                    </p>
                  </TableCell>
                  <TableCell className="text-right text-xs tabular-nums">
                    <span className="text-sm">
                      {display.deliveryCharge === null ? <span className="text-muted-foreground">Not reported</span> : formatMoney(display.deliveryCharge)}
                    </span>
                    {canMatch && display.deliveryCharge === null ? (
                      <div className="mt-1 flex justify-end">
                        <AddDeliveryChargeButton paymentId={paymentId} associationId={association.id} orderCode={association.order.code} />
                      </div>
                    ) : (
                      <p className="ml-auto max-w-[8.5rem] text-muted-foreground">
                        {display.deliverySource === 'MANUAL' ? 'Manual · provisional' : display.deliverySource === 'COURIER_API' ? 'Courier API' : 'Provider omitted'}
                      </p>
                    )}
                  </TableCell>
                  <TableCell className="text-right text-xs tabular-nums">
                    <span className="text-sm">
                      {display.codCharge === null ? <span className="text-muted-foreground">Not calculated</span> : formatMoney(display.codCharge)}
                    </span>
                    <p className="ml-auto max-w-[8.5rem] text-muted-foreground">
                      {display.codCharge === null ? 'Needs collected and delivery' : 'ROUND_HALF_UP 1%'}
                    </p>
                  </TableCell>
                  <TableCell className="text-right text-xs font-medium tabular-nums">
                    <span className="text-sm">
                      {display.netReceived === null ? <span className="font-normal text-muted-foreground">Empty</span> : formatMoney(display.netReceived)}
                    </span>
                    <p className="ml-auto max-w-[8.5rem] font-normal text-muted-foreground">Collected − delivery − COD</p>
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

      <div className="divide-y md:hidden">
        {associations.map((association) => {
          const display = association.reconciliationDisplay;
          return (
            <details key={association.id} className="group">
              <summary className="flex cursor-pointer list-none items-start justify-between gap-3 px-4 py-3 [&::-webkit-details-marker]:hidden">
                <span className="min-w-0">
                  <Link href={`/orders/${association.order.id}`} className="font-mono text-sm underline-offset-2 hover:underline">
                    {association.order.code}
                  </Link>
                  <span className="mt-0.5 block truncate text-xs text-muted-foreground">{association.order.customerName}</span>
                  <span className="mt-1.5 block"><StatusBadge status={association.order.status} /></span>
                </span>
                <span className="flex shrink-0 items-start gap-2 text-right">
                  <span>
                    <span className="block text-sm font-medium tabular-nums">
                      {display.collected === null ? <span className="font-normal text-muted-foreground">Not reported</span> : formatMoney(display.collected)}
                    </span>
                    <span className="block text-[11px] text-muted-foreground">Courier collected</span>
                    <span className="mt-1 block text-sm font-semibold tabular-nums">
                      {display.netReceived === null ? <span className="font-normal text-muted-foreground">Empty</span> : formatMoney(display.netReceived)}
                    </span>
                    <span className="block text-[11px] text-muted-foreground">Net received</span>
                  </span>
                  <ChevronDown aria-hidden className="mt-1 size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" />
                </span>
              </summary>
              <div className="space-y-2.5 px-4 pb-3 text-xs">
                <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5">
                  <dt className="text-muted-foreground">Consignment ID</dt>
                  <dd className="break-words text-right font-mono">{association.order.consignment?.consignmentId ?? 'ID unavailable'}</dd>
                  <dt className="text-muted-foreground">Payment status</dt>
                  <dd className="text-right"><StatusBadge status={association.order.settlementStatus} /></dd>
                  <dt className="text-muted-foreground">Order status</dt>
                  <dd className="text-right">
                    <StatusBadge status={association.order.status} />
                    <span className="mt-1 block text-muted-foreground">
                      Courier: {association.order.courierStatus.toLowerCase().replaceAll('_', ' ')}
                    </span>
                  </dd>
                  <dt className="text-muted-foreground">Phone</dt>
                  <dd className="text-right">{association.order.customerPhone ?? 'Phone not recorded'}</dd>
                  <dt className="text-muted-foreground">District</dt>
                  <dd className="text-right">{association.order.deliveryDistrict ?? 'District not recorded'}</dd>
                  <dt className="text-muted-foreground">Courier delivery charge</dt>
                  <dd className="text-right tabular-nums">
                    {display.deliveryCharge === null ? <span className="text-muted-foreground">Not reported</span> : formatMoney(display.deliveryCharge)}
                    <span className="mt-1 block text-muted-foreground">
                      {display.deliverySource === 'MANUAL' ? 'Manual · provisional' : display.deliverySource === 'COURIER_API' ? 'Courier API' : 'Provider omitted'}
                    </span>
                    {canMatch && display.deliveryCharge === null ? (
                      <span className="mt-1 flex justify-end">
                        <AddDeliveryChargeButton paymentId={paymentId} associationId={association.id} orderCode={association.order.code} />
                      </span>
                    ) : null}
                  </dd>
                  <dt className="text-muted-foreground">Courier COD charge</dt>
                  <dd className="text-right tabular-nums">
                    {display.codCharge === null ? <span className="text-muted-foreground">Not calculated</span> : formatMoney(display.codCharge)}
                    <span className="mt-1 block text-muted-foreground">
                      {display.codCharge === null ? 'Needs collected and delivery' : 'ROUND_HALF_UP 1%'}
                    </span>
                  </dd>
                </dl>
                {canMatch ? (
                  <div className="flex justify-end border-t pt-2">
                    <RemovePaymentOrderButton paymentId={paymentId} associationId={association.id} orderCode={association.order.code} />
                  </div>
                ) : null}
              </div>
            </details>
          );
        })}
        <p className="px-4 py-2 text-[11px] leading-snug text-muted-foreground">
          Collected is the courier&apos;s own COD amount for the consignment; a cancelled consignment stores zero. Delivery and COD are blank when the courier has not reported them, and a manual delivery charge is replaced by the courier&apos;s own value on the next sync.
        </p>
      </div>
    </>
  );
}

/** Removed associations stay visible with their actor, time and reason. */
function RemovedOrdersTable({ associations }: { associations: PaymentAssociationDetail[] }) {
  return (
    <>
      <div className="hidden overflow-x-auto md:block">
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
                  <p className="break-words text-xs text-muted-foreground">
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

      <div className="divide-y md:hidden">
        {associations.map((association) => (
          <details key={association.id} className="group">
            <summary className="flex cursor-pointer list-none items-start justify-between gap-3 px-4 py-3 [&::-webkit-details-marker]:hidden">
              <span className="min-w-0">
                <Link href={`/orders/${association.order.id}`} className="font-mono text-sm underline-offset-2 hover:underline">
                  {association.order.code}
                </Link>
                <span className="mt-0.5 block truncate text-xs text-muted-foreground">{association.order.customerName}</span>
              </span>
              <span className="flex shrink-0 items-start gap-2 text-right">
                <span className="text-xs text-muted-foreground">
                  {association.actorName ?? 'System'}
                  {association.replacedAt ? <span className="block">{formatDateTime(association.replacedAt)}</span> : null}
                </span>
                <ChevronDown aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" />
              </span>
            </summary>
            <div className="space-y-2 px-4 pb-3 text-xs">
              <p className="break-words text-muted-foreground">
                Consignment <span className="font-mono text-foreground">{association.order.consignment?.consignmentId ?? 'ID unavailable'}</span>
              </p>
              <p className="text-muted-foreground">Phone: <span className="text-foreground">{association.order.customerPhone ?? 'Phone not recorded'}</span></p>
              <p className="text-muted-foreground">Reason: <span className="text-foreground">{association.replacedReason ?? association.inclusionReason ?? '—'}</span></p>
              <p className="text-muted-foreground">Still active elsewhere: order and payment-batch membership kept</p>
            </div>
          </details>
        ))}
      </div>
    </>
  );
}

/**
 * Order-level comparison: what the matched orders' own records add up to
 * against what the courier reported for the whole payment. The two sources are
 * never blended, and a courier figure that was never reported has no difference
 * to show.
 */
function ReconciliationCard({
  paymentLevel,
  financialSummary,
}: {
  paymentLevel: Awaited<ReturnType<typeof getCourierPayment>>['paymentLevel'];
  financialSummary: Awaited<ReturnType<typeof getCourierPayment>>['financialSummary'];
}) {
  const rows = [
    { label: 'Collected', orders: financialSummary.ordersCollected, courier: paymentLevel.collected.amount },
    { label: 'Received', orders: financialSummary.ordersReceived, courier: paymentLevel.received.amount },
  ];

  return (
    <Card className="h-full">
      <CardHeader className="pb-2">
        <CardTitle className="text-xs font-medium uppercase text-muted-foreground">Order-level comparison</CardTitle>
      </CardHeader>
      <CardContent className="space-y-2">
        <table className="w-full text-xs">
          <thead>
            <tr className="text-muted-foreground">
              <th scope="col" className="pb-1 text-left font-normal">Figure</th>
              <th scope="col" className="pb-1 text-right font-normal">Orders</th>
              <th scope="col" className="pb-1 text-right font-normal">Courier</th>
              <th scope="col" className="pb-1 text-right font-normal">Difference</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const difference = row.courier === null ? null : money(row.courier.minus(row.orders));
              const tone = difference === null
                ? 'text-muted-foreground'
                : difference.greaterThan(0)
                  ? 'text-success'
                  : difference.lessThan(0)
                    ? 'text-destructive'
                    : 'text-muted-foreground';
              const label = difference === null
                ? 'Not comparable'
                : difference.greaterThan(0)
                  ? 'Courier higher'
                  : difference.lessThan(0)
                    ? 'Courier lower'
                    : 'Even';
              return (
                <tr key={row.label} className="border-t border-border/60">
                  <th scope="row" className="py-1.5 text-left font-medium">{row.label}</th>
                  <td className="py-1.5 text-right tabular-nums">{formatMoney(row.orders)}</td>
                  <td className="py-1.5 text-right tabular-nums">
                    {row.courier === null ? <span className="text-muted-foreground">Not reported</span> : formatMoney(row.courier)}
                  </td>
                  <td className={`py-1.5 text-right tabular-nums ${tone}`}>
                    {difference === null ? '—' : `${difference.greaterThan(0) ? '+' : ''}${formatMoney(difference)}`}
                    <span className="block text-[11px] font-normal">{label}</span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <p className="text-[11px] leading-snug text-muted-foreground">
          Orders are the matched orders&apos; own collection and charge records; Courier is the payment-level figure the API reported. The difference is informational — no payment figure is recalculated from it.
        </p>
      </CardContent>
    </Card>
  );
}

function sumMoney(values: Array<Decimal | null | undefined>): Decimal {
  return values.reduce<Decimal>((total, value) => total.plus(dec(value)), dec(0));
}
