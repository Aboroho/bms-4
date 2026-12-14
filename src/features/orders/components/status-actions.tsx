'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { ChevronDown, RotateCcw, Send } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { ConfirmDialog } from '@/components/shared/confirm-dialog';
import { orderActionAction } from '@/features/orders/actions';
import { ORDER_ACTIONS } from '@/features/orders/line-policy';

/**
 * Order-level actions.
 *
 * There is no "set status" menu here, because an order's status is derived from
 * its lines by the transition service and can never be typed in. Each item below
 * moves the eligible lines to their next status — the service decides which
 * lines those are — and the order's status follows.
 */
export function OrderStatusActions({
  orderId,
  orderCode,
  derivedStatus,
  permissions,
  hasActiveCourierBooking,
}: {
  orderId: string;
  orderCode: string;
  derivedStatus: string;
  permissions: string[];
  hasActiveCourierBooking: boolean;
}) {
  const router = useRouter();
  const [target, setTarget] = React.useState<(typeof ORDER_ACTIONS)[number] | null>(null);
  const [acknowledgeBooking, setAcknowledgeBooking] = React.useState(false);
  const [pending, startTransition] = React.useTransition();

  // Cancelling is refused while a parcel is with the courier unless the operator
  // explicitly accepts that the booking stays active (policy §13).
  const needsAcknowledgement = target?.key === 'cancel' && hasActiveCourierBooking;

  const run = (reason: string) => {
    if (!target) return;
    startTransition(async () => {
      const result = await orderActionAction({
        orderId,
        action: target.key as 'confirm',
        reason: reason.trim() || undefined,
        acknowledgeCourierBooking: needsAcknowledgement ? acknowledgeBooking : undefined,
      });
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      toast.success(
        `${target.label} · ${result.data.movedQuantity} unit${result.data.movedQuantity === 1 ? '' : 's'} moved · order is now ${result.data.orderStatus.replaceAll('_', ' ').toLowerCase()}`,
      );
      if (result.data.courierBookingKept) {
        toast.info('The courier booking was kept active.');
      }
      setTarget(null);
      setAcknowledgeBooking(false);
      router.refresh();
    });
  };

  const available = ORDER_ACTIONS.filter((action) => {
    // Only offer an action when the operator may perform it and when at least
    // one line is in a status the action can move.
    return permissions.includes(action.permission) || permissions.includes('*');
  });

  if (available.length === 0) return null;

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="outline" size="sm">
            Order actions <ChevronDown className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          <DropdownMenuLabel>Move this order</DropdownMenuLabel>
          <DropdownMenuSeparator />
          {available.map((action) => (
            <DropdownMenuItem
              key={action.key}
              onSelect={() => {
                setAcknowledgeBooking(false);
                setTarget(action);
              }}
              className={action.destructive ? 'text-destructive focus:text-destructive' : undefined}
            >
              {action.key === 'dispatch' ? <Send className="size-4" /> : null}
              {action.key === 'reopen' ? <RotateCcw className="size-4" /> : null}
              {action.label}
            </DropdownMenuItem>
          ))}
          <DropdownMenuSeparator />
          <p className="px-2 py-1.5 text-[11px] text-muted-foreground">
            The order status is derived from its lines ({derivedStatus.replaceAll('_', ' ').toLowerCase()}) and is never set directly.
          </p>
        </DropdownMenuContent>
      </DropdownMenu>

      {target ? (
        <ConfirmDialog
          open={Boolean(target)}
          onOpenChange={(open) => {
            if (!open) {
              setTarget(null);
              setAcknowledgeBooking(false);
            }
          }}
          title={`${target.label} — ${orderCode}?`}
          description={
            <>
              <p>
                {target.key === 'cancel'
                  ? 'Every line that has not left the store moves to Cancelled and its reserved stock is released.'
                  : target.key === 'reopen'
                    ? 'Cancelled lines return to Pending and their stock is reserved again.'
                    : `Lines in an eligible status move to ${target.target.replaceAll('_', ' ').toLowerCase()}.`}
              </p>
              {needsAcknowledgement ? (
                <label className="mt-2 flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-2 text-xs">
                  <input
                    type="checkbox"
                    checked={acknowledgeBooking}
                    onChange={(event) => setAcknowledgeBooking(event.target.checked)}
                    className="mt-0.5"
                  />
                  <span>
                    This order has an active courier booking. Cancelling the order does not cancel the parcel — I understand the
                    booking stays active.
                  </span>
                </label>
              ) : null}
            </>
          }
          confirmLabel={target.label}
          onConfirm={run}
          loading={pending}
          requireReason={target.destructive}
          tone={target.destructive ? 'destructive' : 'default'}
        />
      ) : null}
    </>
  );
}
