import Link from 'next/link';
import { CalendarDays, MapPin, Truck } from 'lucide-react';
import { StatusBadge } from '@/components/shared/status-badge';
import { CopyButton } from '@/components/shared/copy-button';
import { OrderRowActions } from '@/features/orders/components/order-row-actions';
import { formatMoney } from '@/lib/money';
import { formatDate } from '@/lib/dates';
import { formatPhone } from '@/lib/validation/phone';
import { cn } from '@/lib/utils';
import { ORDER_STATUS_LABELS, type DerivedOrderStatus } from '@/features/orders/order-derivation';
import type { OrderListRow } from '@/features/orders/order-service';

/**
 * Mobile presentation of one order.
 *
 * Every number on the card is computed by the service: the status is *derived*
 * from the lines, and the collectable is what the customer owes after any
 * advance. The card therefore never needs to reason about stock or policy — it
 * only has to be readable on a phone.
 */
export function OrderListCard({
  row,
  canSelect,
  permissions,
}: {
  row: OrderListRow;
  canSelect: boolean;
  permissions: string[];
}) {
  const location = [row.deliveryUpazila, row.deliveryDistrict].filter(Boolean).join(', ');
  const outstanding = Math.max(0, Number(row.customerCollectable.toString()) - Number(row.amountPaid?.toString() ?? 0));
  const activeBooking = row.courierBookings[0] ?? null;
  const lineCount = row.lines.reduce((sum, line) => sum + line.quantity, 0);
  const label = ORDER_STATUS_LABELS[row.derivedStatus as DerivedOrderStatus] ?? row.derivedStatus;

  return (
    <article className="rounded-xl border bg-card p-3 shadow-sm">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1">
            <Link href={`/orders/${row.id}`} className="truncate font-mono text-sm font-semibold underline-offset-4 hover:underline">
              {row.code}
            </Link>
            <CopyButton value={row.code} label="Order code" />
          </div>
          <p className="mt-0.5 truncate text-xs text-muted-foreground">{row.store.name}</p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <StatusBadge status={row.derivedStatus} label={label} />
          {canSelect ? (
            <label className="flex size-8 cursor-pointer items-center justify-center rounded-md border bg-background hover:bg-accent" title={`Select ${row.code}`}>
              <input type="checkbox" data-bulk-form="orders-bulk" value={row.id} aria-label={`Select ${row.code}`} className="size-4 accent-primary" />
            </label>
          ) : null}
        </div>
      </div>

      <div className="mt-2.5 space-y-1 text-sm">
        <p className="truncate font-medium">{row.customerName || 'Walk-in customer'}</p>
        <p className="flex items-center gap-1 text-xs text-muted-foreground">
          <span className="tabular-nums">{row.customerPhone ? formatPhone(row.customerPhone) : 'No phone'}</span>
          {row.customerPhone ? <CopyButton value={row.customerPhone} label="Phone number" /> : null}
        </p>
        {location ? (
          <p className="flex items-center gap-1 truncate text-xs text-muted-foreground">
            <MapPin className="size-3 shrink-0" /> {location}
          </p>
        ) : null}
      </div>

      <dl className="mt-2.5 grid grid-cols-2 gap-x-3 gap-y-1 border-t pt-2 text-xs">
        <div className="flex items-center justify-between gap-2">
          <dt className="text-muted-foreground">Units</dt>
          <dd className="tabular-nums">{lineCount}</dd>
        </div>
        <div className="flex items-center justify-between gap-2">
          <dt className="text-muted-foreground">Collectable</dt>
          <dd className="font-medium tabular-nums">{formatMoney(row.customerCollectable)}</dd>
        </div>
        <div className="flex items-center justify-between gap-2">
          <dt className="flex items-center gap-1 text-muted-foreground">
            <CalendarDays className="size-3" /> Ordered
          </dt>
          <dd className="whitespace-nowrap tabular-nums">{formatDate(row.orderDate)}</dd>
        </div>
        <div className="flex items-center justify-between gap-2">
          <dt className="text-muted-foreground">Outstanding</dt>
          <dd className={cn('tabular-nums', outstanding > 0 && 'font-medium')}>{formatMoney(outstanding.toFixed(2))}</dd>
        </div>
      </dl>

      <div className="mt-2 flex items-center justify-between gap-2 border-t pt-2">
        <span className="flex items-center gap-1 text-[11px] text-muted-foreground">
          <Truck className="size-3" />
          {activeBooking ? (
            <>
              <StatusBadge status={row.courierStatus} />
              <span className="font-mono">{activeBooking.trackingCode ?? 'no code'}</span>
            </>
          ) : (
            'Not booked with a courier'
          )}
        </span>
        <OrderRowActions orderId={row.id} code={row.code} permissions={permissions} hasActiveCourierBooking={Boolean(activeBooking)} />
      </div>
    </article>
  );
}
