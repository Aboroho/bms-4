'use client';

import * as React from 'react';
import { Send, Truck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { BookConsignmentDialog, type CourierBookingDefaults, type CourierBookingOption } from '@/features/courier/ui/components//book-consignment-dialog';
import { OrderStatusActions, suggestedOrderStatuses } from '@/features/orders/ui/components//status-actions';
import type { OrderStatus } from '@prisma/client';

/**
 * The confirmed order's next step, kept where a staff member actually looks.
 *
 * A confirmed order has exactly one forward action — hand the parcel to a courier
 * — and that until now only existed inside the Customer & courier tab. The strip
 * promotes it and places the remaining valid order-status moves beside it, so a
 * pause or a pre-order downgrade is one click away instead of two levels down.
 *
 * Booking still runs through `bookConsignmentAction` (provider configuration,
 * stock, permission and duplicate-booking rules included) and every status move
 * uses the ordinary status workflow; nothing here writes state directly.
 */
export function OrderNextSteps({
  orderId,
  orderCode,
  status,
  version,
  canChangeStatus,
  canOverride,
  canBook,
  booked,
  consignmentCancelled,
  isExchange,
  bookingDefaults,
  providerOptions,
}: {
  orderId: string;
  orderCode: string;
  status: OrderStatus;
  version: number;
  canChangeStatus: boolean;
  canOverride: boolean;
  /** Holds `orders.courier`; the booking service re-checks the rest. */
  canBook: boolean;
  /** A live or historical courier parcel already exists for this order. */
  booked: boolean;
  consignmentCancelled: boolean;
  isExchange: boolean;
  bookingDefaults: CourierBookingDefaults;
  providerOptions: CourierBookingOption[];
}) {
  const [booking, setBooking] = React.useState(false);

  // Only a confirmed, not-yet-booked order has "send to courier" as its next step.
  const showSendToCourier = status === 'CONFIRMED' && canBook && !booked;
  const suggestions = status === 'CONFIRMED' && canChangeStatus
    ? suggestedOrderStatuses(status, { booked, isExchange })
    : [];

  // A confirmed order is the only place this strip belongs; show it only when it
  // actually offers something rather than as an empty heading.
  if (status !== 'CONFIRMED' || (!showSendToCourier && suggestions.length === 0)) return null;

  return (
    <section
      aria-label="Next step"
      className="flex flex-col gap-3 rounded-xl border border-primary/25 bg-primary/5 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
    >
      <div className="min-w-0">
        <p className="flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground">
          <Truck className="size-3.5" aria-hidden /> Next step
        </p>
        <p className="mt-0.5 break-words text-sm text-muted-foreground">
          {showSendToCourier
            ? 'The order is confirmed. Send the parcel to a courier, or pause it if it is not ready.'
            : 'The order is confirmed. Choose the next valid step for it.'}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {showSendToCourier ? (
          <Button type="button" size="sm" onClick={() => setBooking(true)} className="w-full sm:w-auto">
            <Send className="size-4" /> Send to courier
          </Button>
        ) : null}
        <OrderStatusActions
          layout="suggestions"
          orderId={orderId}
          currentStatus={status}
          version={version}
          canOverride={canOverride}
          canChangeStatus={canChangeStatus}
          isExchange={isExchange}
          booked={booked}
          consignmentCancelled={consignmentCancelled}
        />
      </div>

      <BookConsignmentDialog
        orderId={orderId}
        orderCode={orderCode}
        open={booking}
        onOpenChange={setBooking}
        defaults={bookingDefaults}
        providerOptions={providerOptions}
      />
    </section>
  );
}
