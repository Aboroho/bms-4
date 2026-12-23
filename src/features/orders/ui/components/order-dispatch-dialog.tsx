'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { AlertTriangle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { markOrderDispatchedAction } from '@/features/orders/server/actions';
import type { OrderStatus } from '@prisma/client';

/**
 * The physical courier handoff, controlled from the order action bar.
 *
 * The safeguards are exactly the ones the courier panel used to enforce:
 * dispatch is offered only for Ready to dispatch or Packaged orders with a live
 * courier consignment, a cancelled consignment cannot dispatch, and the
 * Ready-to-dispatch acknowledgement about pending rack-out work must be ticked.
 * Packaged orders have already been racked out, so they get the informational
 * note instead of a second acknowledgement. The backend (`markOrderDispatched`
 * → `dispatchOrderTx`) re-validates the status, the live booking and the
 * store permission inside its transaction — this dialog never is the
 * authorization.
 */
export function OrderDispatchDialog({
  orderId,
  orderCode,
  status,
  open,
  onOpenChange,
}: {
  orderId: string;
  orderCode: string;
  status: OrderStatus;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const router = useRouter();
  const [rackOutConfirmed, setRackOutConfirmed] = React.useState(false);
  const [pending, startTransition] = React.useTransition();
  const requiresAcknowledgement = status === 'READY_TO_DISPATCH';

  const dispatchOrder = () => {
    if (requiresAcknowledgement && !rackOutConfirmed) {
      toast.error('Acknowledge the pending rack-out warning before dispatching this order.');
      return;
    }
    startTransition(async () => {
      const result = await markOrderDispatchedAction({
        orderId,
        note: null,
        confirmRackOutWarning: requiresAcknowledgement && rackOutConfirmed,
      });
      if (result.ok) {
        toast.success(status === 'PACKAGED'
          ? 'Courier handoff recorded. Ready Parcel already removed the units from racks; Booked stock now moves to Outgoing transit.'
          : 'Parcel dispatched. Booked stock moved to Outgoing transit; pending rack-out work remains to be completed.');
        setRackOutConfirmed(false);
        onOpenChange(false);
        router.refresh();
      } else {
        toast.error(result.error);
      }
    });
  };

  return (
    <ResponsiveDialog mobileDefaultHeight={0.55}
      open={open}
      onOpenChange={(next) => {
        if (!next) setRackOutConfirmed(false);
        onOpenChange(next);
      }}
      title={`Mark ${orderCode} dispatched?`}
      description={status === 'PACKAGED'
        ? 'Ready Parcel has already removed these units from their racks. This handoff posts Booked → Outgoing transit without a second rack deduction.'
        : 'This handoff posts Booked → Outgoing transit. The physical rack quantities will stay unchanged until pending rack-out work is completed.'}
      maxWidth="sm:max-w-md"
      footer={
        <>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>Cancel</Button>
          <Button
            type="button"
            onClick={dispatchOrder}
            loading={pending}
            disabled={pending || (requiresAcknowledgement && !rackOutConfirmed)}
          >
            Confirm dispatch
          </Button>
        </>
      }
    >
      <div className="space-y-3 text-sm">
        {requiresAcknowledgement ? (
          <div role="alert" className="space-y-2 rounded-lg border border-warning/40 bg-warning/10 p-3">
            <p className="flex items-center gap-2 font-semibold"><AlertTriangle className="size-4 shrink-0" /> Ready-to-dispatch creates pending rack-out work.</p>
            <p className="text-xs text-muted-foreground">This does not deduct rack quantities. Remove the units later from Pending Rack Assign → Rack out.</p>
            <label className="flex min-h-10 cursor-pointer items-center gap-2 text-xs font-medium">
              <input
                type="checkbox"
                checked={rackOutConfirmed}
                onChange={(event) => setRackOutConfirmed(event.target.checked)}
                className="size-4 accent-primary"
              />
              I acknowledge the pending rack-out work and want to dispatch this order.
            </label>
          </div>
        ) : (
          <p className="rounded-lg border bg-muted/30 p-3 text-xs text-muted-foreground">
            Rack quantities were already reduced when this parcel was packaged. This action posts the inventory ledger movement and will not create duplicate rack-out work.
          </p>
        )}
        <p className="text-xs text-muted-foreground">Courier delivery outcomes still need to be recorded after the handoff.</p>
      </div>
    </ResponsiveDialog>
  );
}
