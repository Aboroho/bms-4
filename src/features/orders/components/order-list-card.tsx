import Link from 'next/link';
import { CalendarDays, MapPin, Truck } from 'lucide-react';
import type { OrderStatus, OrderLineStatus } from '@prisma/client';
import { StatusBadge } from '@/components/shared/status-badge';
import { CopyButton } from '@/components/shared/copy-button';
import { OrderRowActions, type RowActionTarget } from '@/features/orders/components/order-row-actions';
import { formatMoney } from '@/lib/money';
import { formatDate } from '@/lib/dates';
import { formatPhone } from '@/lib/validation/phone';
import { cn } from '@/lib/utils';
import { ORDER_STATUS_LABELS, allowedOrderTransitions } from '@/features/orders/status';
import type { OrderListRow } from '@/features/orders/service';

const ACTION_EFFECTS: Partial<Record<OrderStatus, string>> = {
  CONFIRMED: 'Stock is re-checked and the reservation is kept. The order is now ready to book with a courier.',
  ON_HOLD: 'The order is paused and its stock reservation is released, so the units can be sold to someone else.',
  PRE_ORDER: 'The order is flagged as waiting for stock. It cannot be sent to the courier until the units are available.',
  PENDING: 'The order returns to the start of the queue. Stock is reserved again if any is available.',
  DISPATCHED: 'The booked units leave the store: Booked becomes Outgoing transit. Available fell when the units were reserved; on-hand falls now at dispatch.',
  DELIVERED: 'The parcel is recorded as delivered. The units move from Outgoing transit to Complete; the customer is treated as having received everything.',
  RETURN_PROCESSING: 'Expected return quantities are recorded. Physical receipt and stock disposition are recorded separately; refunds remain a separate decision.',
  EXCHANGE_PROCESSING: 'Selected original quantities are linked after the replacement order saves. Physical receipt of the original goods remains separate from replacement delivery.',
};

export function rowTargets(row: OrderListRow): RowActionTarget[] {
  const skip = new Set([
    'RETURN_PROCESSING',
    'RETURNED',
    'DAMAGED',
    'EXCHANGE_PROCESSING',
    'PARTIALLY_EXCHANGED',
    'EXCHANGED',
    'CANCELLED',
  ]);
  if (skip.has(row.status)) return [];
  const shortLines = row.lines.filter((line) => line.status === 'ON_HOLD' || line.status === 'PRE_ORDER');
  // Dispatch is the physical handover: Ready to dispatch or Packaged orders
  // with a live (not cancelled) courier booking can take it, exactly as the
  // service enforces. Packaged has already been physically racked out, but its
  // Booked → Outgoing transit ledger movement is still posted at handoff.
  const liveBooking = Boolean(row.consignment) && !row.consignment?.cancelledAt && row.courierStatus !== 'NOT_BOOKED' && row.courierStatus !== 'CANCELLED';
  const booked = row.courierStatus !== 'NOT_BOOKED' || Boolean(row.consignment);
  const dispatchableLineStatus = row.status === 'PACKAGED' ? 'PACKAGED' : 'READY_TO_DISPATCH';
  const notReadyLines = row.lines.filter((line) => line.status !== 'CANCELLED' && line.status !== dispatchableLineStatus);
  return allowedOrderTransitions(row.status)
    .filter((status) => status !== 'READY_TO_DISPATCH')
    .filter((status) => status !== 'DISPATCHED' || liveBooking)
    .filter((status) => !(booked && (status === 'PENDING' || status === 'CONFIRMED')))
    .map((status) => ({
      status,
      effect:
        status === 'DISPATCHED' && row.status === 'PACKAGED'
          ? 'Ready Parcel already removed these units from their racks. Dispatch now moves Booked stock to Outgoing transit without deducting rack quantities or creating duplicate rack-out work.'
          : status === 'DISPATCHED'
            ? 'Dispatch moves Booked stock to Outgoing transit and creates pending rack-out work. It does not deduct rack quantities; remove those units later from Pending Rack Assign → Rack out.'
            : ACTION_EFFECTS[status] ?? 'The order moves to this status. Stock rules and the transition matrix still apply.',
      warnings:
        status === 'DISPATCHED' && notReadyLines.length > 0
          ? [`${notReadyLines.length} line(s) are not ready for dispatch yet — dispatch only moves quantities in the order’s current pre-dispatch state.`]
          : status === 'DISPATCHED' && row.status === 'READY_TO_DISPATCH'
            ? ['Dispatch creates pending rack-out work; rack quantities stay unchanged until that work is completed. Acknowledge this before dispatching.']
            : status === 'CONFIRMED' && shortLines.length > 0
              ? [`${shortLines.length} line(s) exceed available stock; the server refuses the booking (Not enough stock in Available) unless stock arrives first.`]
              : undefined,
    }));
}

function hasOutstandingExchangeGoods(row: OrderListRow): boolean {
  // A link owes its original units until it reaches EXCHANGED; PROCESSING means
  // the replacement went out but the original goods have not come back yet.
  return [...row.exchangeLinks, ...row.exchangeLinksAsNew].some((link) => link.status === 'PROCESSING');
}

export function rowWarnings(row: OrderListRow): string[] {
  const warnings: string[] = [];
  if (row.courierSyncStatus === 'REQUIRED') warnings.push('Courier sync required');
  if (row.courierStatus === 'UNKNOWN') warnings.push('Courier conflict');
  if (row.attentionNeeded) warnings.push('Courier delivery needs review');
  if (hasOutstandingExchangeGoods(row)) warnings.push('Exchanged goods not received');
  return warnings;
}

/** Operational quantity counts formerly shown in the order table's outcome column. */
export function quantityOutcomeSummary(row: OrderListRow): Array<{ label: string; quantity: number }> {
  const totals = row.lines.reduce(
    (summary, line) => {
      if (line.status === 'READY_TO_DISPATCH') summary.ready += line.quantity;
      if (line.status === 'PACKAGED') summary.packaged += line.quantity;
      if (line.status === 'DELIVERED') summary.delivered += line.quantity;
      if (line.status === 'RETURN_PROCESSING') summary.returnProcessing += line.quantity;
      if (line.status === 'RETURNED') summary.returned += line.quantity;
      if (line.status === 'DAMAGED') summary.damaged += line.quantity;
      if (line.status === 'EXCHANGED' || line.status === 'EXCHANGE_PROCESSING') summary.exchanged += line.quantity;
      return summary;
    },
    { ready: 0, packaged: 0, dispatched: 0, delivered: 0, returnProcessing: 0, returned: 0, damaged: 0, exchanged: 0 },
  );

  // Dispatch is recorded on the order header, not on individual lines.
  if (row.status === 'DISPATCHED') {
    totals.dispatched = row.lines.reduce(
      (sum, line) => sum + (['CANCELLED', 'RETURNED', 'DAMAGED', 'LOST'].includes(line.status) ? 0 : line.quantity),
      0,
    );
  }

  return [
    { label: 'Ready', quantity: totals.ready },
    { label: 'Packaged', quantity: totals.packaged },
    { label: 'Dispatched', quantity: totals.dispatched },
    { label: 'Delivered', quantity: totals.delivered },
    { label: 'Return processing', quantity: totals.returnProcessing },
    { label: 'Returned', quantity: totals.returned },
    { label: 'Damaged', quantity: totals.damaged },
    { label: 'Exchanged', quantity: totals.exchanged },
  ].filter((outcome) => outcome.quantity > 0);
}

function formatLineStatusLabel(status: string): string {
  return (ORDER_STATUS_LABELS as Record<string, string>)[status] ?? status.replaceAll('_', ' ').toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
}

export function lineStatusSummary(row: OrderListRow): Array<{ status: OrderLineStatus; label: string; quantity: number }> {
  const totals = new Map<OrderLineStatus, number>();
  for (const line of row.lines) {
    totals.set(line.status, (totals.get(line.status) ?? 0) + line.quantity);
  }
  const knownOrder: OrderLineStatus[] = [
    'PENDING',
    'PRE_ORDER',
    'ON_HOLD',
    'CONFIRMED',
    'READY_TO_DISPATCH',
    'PACKAGED',
    // 'DISPATCHED' is deliberately absent: dispatch is an order-level fact, so a
    // line breakdown never reports it. The order card shows that status itself.
    'DELIVERED',
    'RETURN_PROCESSING',
    'RETURNED',
    'DAMAGED',
    'EXCHANGE_PROCESSING',
    'EXCHANGED',
    'CANCELLED',
  ];
  const seen = new Set<OrderLineStatus>();
  const result: Array<{ status: OrderLineStatus; label: string; quantity: number }> = [];
  for (const status of knownOrder) {
    const quantity = totals.get(status) ?? 0;
    if (quantity > 0) {
      seen.add(status);
      result.push({ status, label: formatLineStatusLabel(status), quantity });
    }
  }
  for (const [status, quantity] of totals.entries()) {
    if (!seen.has(status) && quantity > 0) {
      result.push({ status, label: formatLineStatusLabel(status), quantity });
    }
  }
  return result;
}

export function OrderListCard({
  row,
  canSelect = false,
  bulkFormId = 'orders-bulk',
  showBookingDate = false,
  showLocation = true,
  showDates = true,
  showSettlement = false,
  showCourierReference = false,
  targets,
  className,
}: {
  row: OrderListRow;
  canSelect?: boolean;
  bulkFormId?: string;
  /** Show the courier booking timestamp row (hidden by default to match the orders list mobile card). */
  showBookingDate?: boolean;
  showLocation?: boolean;
  showDates?: boolean;
  /** Add an at-a-glance settlement badge for the Order List page. */
  showSettlement?: boolean;
  /** Show copyable consignment and tracking references on the card. */
  showCourierReference?: boolean;
  /** Permission-filtered row transitions; omitted on existing callers to preserve their UI. */
  targets?: RowActionTarget[];
  className?: string;
}) {
  const location = [row.deliveryUpazila, row.deliveryDistrict].filter(Boolean).join(', ');
  const lineStatuses = lineStatusSummary(row);
  const codAmount = formatMoney(row.customerCollectable);
  const bookingDate = row.consignment?.submittedAt ? formatDate(row.consignment.submittedAt) : null;
  const canSelectRow = canSelect && !(row.isExchange && row.status === 'CANCELLED');

  return (
    <div className={cn('space-y-2.5', className)}>
      {/* Row 1: two columns */}
      <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-3">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-1.5 -mb-2">
            <Link href={`/orders/${row.id}`} className="font-mono text-sm font-semibold underline-offset-4 hover:underline">
              {row.code}
            </Link>
            <CopyButton value={row.code} label="Order code" />
          </div>
          <div className="flex flex-wrap items-center gap-1.5 mb-2">
            {row.isExchange ? (
              row.originalOrderId ? (
                <Link
                  href={`/orders/${row.originalOrderId}`}
                  className="inline-flex rounded-full border border-info/30 bg-info/10 px-1.5 py-0.5 text-[10px] font-semibold text-info hover:underline"
                >
                  Exchange
                </Link>
              ) : (
                <span className="inline-flex rounded-full border border-info/30 bg-info/10 px-1.5 py-0.5 text-[10px] font-semibold text-info">
                  Exchange
                </span>
              )
            ) : (
              <span className="inline-flex rounded-full border border-border bg-muted/40 px-1.5 py-0.5 text-[10px] font-semibold text-muted-foreground">
                Regular
              </span>
            )}
            <span className="text-[9px] font-semibold uppercase tracking-wide text-muted-foreground">Order</span>
            <StatusBadge
              status={row.status}
              label={row.status === 'PRE_ORDER' && row.preOrderAvailability === 'AVAILABLE' ? 'Pre-order (Available)' : undefined}
            />
          </div>
          <div className="space-y-1.5">
            <p className="truncate text-sm font-medium leading-tight text-foreground">{row.customerName || 'Walk-in customer'}</p>
            <p className="flex min-w-0 items-center gap-1 text-xs leading-tight h-3 mb-2">
              <span className="truncate font-medium tabular-nums text-foreground">{row.customerPhone ? formatPhone(row.customerPhone) : 'No phone'}</span>
              {row.customerPhone ? <CopyButton value={row.customerPhone} label="Phone number" /> : null}
            </p>
            {showLocation && location ? (
              <p className="flex min-w-0 items-start gap-1 text-[11px] leading-tight text-muted-foreground">
                <MapPin className="mt-0.5 size-3 shrink-0" aria-hidden />
                <span className="min-w-0 break-words">{location}</span>
              </p>
            ) : null}
          </div>
        </div>

        <div className="flex min-w-[7.5rem] max-w-[42vw] flex-col items-end gap-1.5 text-right">
          <div className="flex items-start justify-end gap-2">
            <div className="min-w-0">
              <p className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">COD</p>
              <p className="text-sm font-semibold tabular-nums text-foreground">{codAmount}</p>
            </div>
            {canSelectRow ? (
              <label className="flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-md border bg-background hover:bg-accent" title={`Select ${row.code}`}>
                <input
                  type="checkbox"
                  data-bulk-form={bulkFormId}
                  value={row.id}
                  aria-label={`Select ${row.code}`}
                  className="size-4 rounded border-input accent-primary"
                />
              </label>
            ) : null}
          </div>
          {showDates ? (
            <div className="space-y-1 text-[11px] text-muted-foreground">
              <p className="flex items-center justify-end gap-1">
                <CalendarDays className="size-3 shrink-0" aria-hidden />
                <span className="whitespace-nowrap tabular-nums">{formatDate(row.createdAt)}</span>
              </p>
              <p className="flex items-center justify-end gap-1" title={row.dispatchedAt ? `Dispatched ${formatDate(row.dispatchedAt)}` : 'Not dispatched yet'}>
                <Truck className="size-3 shrink-0" aria-hidden />
                <span className="whitespace-nowrap tabular-nums">{row.dispatchedAt ? formatDate(row.dispatchedAt) : 'Not dispatched'}</span>
              </p>
              <span className="inline-flex items-center gap-1 text-muted-foreground">
                <span className="sr-only">Courier status</span>
                <StatusBadge status={row.courierStatus} />
              </span>
              {showSettlement ? (
                <span className="inline-flex items-center justify-end gap-1">
                  <span className="text-[10px] uppercase tracking-wide text-muted-foreground">Payment</span>
                  <StatusBadge status={row.settlementStatus} className="px-2 py-0.5 text-[10px]" />
                </span>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>

      {/* Row 2: courier references, booking date, and the existing line summary. */}
      <div className="space-y-1.5 border-t border-dashed pt-2">
        {showCourierReference ? (
          <div className="space-y-0.5">
            {row.consignment?.consignmentId ? (
              <p className="flex min-w-0 items-center gap-1 text-[10px] font-mono">
                <span className="w-16 shrink-0 text-muted-foreground">Consignment</span>
                <span className="min-w-0 flex-1 truncate" title={row.consignment.consignmentId}>{row.consignment.consignmentId}</span>
                <CopyButton value={row.consignment.consignmentId} label="Consignment ID" className="size-5" />
              </p>
            ) : null}
            {row.consignment?.trackingCode ? (
              <p className="flex min-w-0 items-center gap-1 text-[10px] font-mono text-muted-foreground">
                <span className="w-16 shrink-0">Tracking</span>
                <span className="min-w-0 flex-1 truncate" title={row.consignment.trackingCode}>{row.consignment.trackingCode}</span>
                <CopyButton value={row.consignment.trackingCode} label="Tracking code" className="size-5" />
              </p>
            ) : null}
          </div>
        ) : null}
        {showBookingDate ? (
          <div className="space-y-1">
            <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
              <CalendarDays className="size-3 shrink-0" aria-hidden />
              <span className="whitespace-nowrap tabular-nums">{bookingDate ? `Booked ${bookingDate}` : 'Not booked'}</span>
            </p>
          </div>
        ) : null}
        {lineStatuses.length > 0 ? (
          <div className="flex flex-wrap gap-1">
            {lineStatuses.map((entry) => (
              <span
                key={entry.status}
                className="inline-flex items-center rounded-full border bg-muted/30 px-1.5 py-0.5 text-[10px] font-medium text-foreground"
              >
                <span className="text-muted-foreground">{entry.label}</span>
                <span className="ml-1 tabular-nums">{entry.quantity}</span>
              </span>
            ))}
          </div>
        ) : (
          <p className="text-[11px] text-muted-foreground">No line items</p>
        )}
      </div>

      {/* Row 3: actions + View */}
      <div className="flex items-center justify-end border-t border-dashed pt-2">
        <OrderRowActions
          orderId={row.id}
          code={row.code}
          status={row.status}
          total={row.customerCollectable.toString()}
          targets={targets ?? rowTargets(row)}
          warnings={rowWarnings(row)}
        />
      </div>
    </div>
  );
}
