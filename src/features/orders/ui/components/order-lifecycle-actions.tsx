'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Ban, RotateCcw, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { cancelOrderAction, changeOrderStatusAction, deleteOrderAction } from '@/features/orders/server/actions';
import { PRE_DISPATCH_STATUSES } from '@/features/orders/domain/policies/order-status.policy';
import type { OrderStatus } from '@prisma/client';
import { can } from '@/lib/auth/authorize';

type Mode = 'cancel' | 'restore' | 'delete';

/**
 * Cancel, reinstate or delete an order — the three states that are about the
 * order's existence rather than its progress.
 *
 * Each of them is destructive enough to deserve its own confirmation with a
 * reason, and they are kept apart from the normal status buttons so a cancel is
 * never one stray click away from "Confirm". Cancelling is only offered before
 * dispatch, because after that the parcel is physically gone and the honest
 * route is a return. Permanent deletion is further restricted to cancelled
 * orders with no money, courier parcel, linked return/exchange or ledger history.
 */
export function OrderLifecycleActions({
  orderId,
  code,
  status,
  canCancel,
  canRestore,
  canDelete,
  booked = false,
}: {
  orderId: string;
  code: string;
  status: OrderStatus;
  canCancel: boolean;
  canRestore: boolean;
  canDelete: boolean;
  /** A courier booking still exists, so reopening goes to On hold instead of Pending (§3.2). */
  booked?: boolean;
}) {
  const router = useRouter();
  const [mode, setMode] = React.useState<Mode | null>(null);
  const [reason, setReason] = React.useState('');
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const preDispatch = PRE_DISPATCH_STATUSES.includes(status);
  const isCancelled = status === 'CANCELLED';

  const open = (next: Mode) => {
    setMode(next);
    setReason('');
    setError(null);
  };

  // A booked order can never go back to Pending or Confirmed (§3.2): the
  // booking exists, so reopening it pauses On hold instead.
  const restoreTarget: OrderStatus = booked ? 'ON_HOLD' : 'PENDING';

  const run = async () => {
    if (!mode) return;
    if (reason.trim().length < 5) {
      setError('A short reason is required.');
      return;
    }
    setPending(true);
    setError(null);
    const result =
      mode === 'cancel'
        ? await cancelOrderAction({ orderId, reason: reason.trim() })
        : mode === 'restore'
          ? await changeOrderStatusAction({ orderId, status: restoreTarget, reason: reason.trim() })
          : await deleteOrderAction({ orderId, reason: reason.trim() });
    setPending(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    if (mode === 'delete') {
      toast.success(`${code} deleted.`);
      router.push('/orders');
      return;
    }
    toast.success(
      mode === 'cancel'
        ? `${code} cancelled.`
        : booked
          ? `${code} is back on hold — its courier booking is still live.`
          : `${code} is back in the pending queue.`,
    );
    setMode(null);
    router.refresh();
  };

  const copy: Record<Mode, { title: string; description: string; confirm: string }> = {
    cancel: {
      title: `Cancel ${code}?`,
      description:
        'The reservation on these units is released so they can be sold again. The order stays in the list as cancelled and can be reinstated later. Permanent deletion is available only when no immutable inventory-ledger movement was posted.',
      confirm: 'Cancel order',
    },
    restore: booked
      ? {
          title: `Reinstate ${code}?`,
          description:
            'This order still has a courier booking, so it reopens On hold instead of Pending. Resume it to Ready to dispatch from the courier card once its stock is reserved.',
          confirm: 'Reinstate as on hold',
        }
      : {
          title: `Reinstate ${code}?`,
          description:
            'The order goes back to Pending, where it re-runs the normal stock checks. Stock is reserved again if it is available.',
          confirm: 'Reinstate as pending',
        },
    delete: {
      title: `Delete ${code} permanently?`,
      description:
        'This removes the order and its history for good only when it has no payments, courier parcel, return or exchange records, or inventory-ledger movements. Orders with ledger history must remain cancelled so stock evidence is preserved. The customer profile and their other orders are not affected.',
      confirm: 'Delete permanently',
    },
  };

  const showCancel = !isCancelled && preDispatch && canCancel;
  const showRestore = isCancelled && canRestore;
  const showDelete = isCancelled && canDelete;
  if (!showCancel && !showRestore && !showDelete && !mode) return null;

  return (
    <div className="flex flex-wrap items-center gap-2">
      {showCancel ? (
        <Button type="button" variant="destructive-outline" size="sm" onClick={() => open('cancel')}>
          <Ban className="size-4" /> Cancel order
        </Button>
      ) : null}
      {showRestore ? (
        <Button type="button" variant="success" size="sm" onClick={() => open('restore')}>
          <RotateCcw className="size-4" /> Reinstate
        </Button>
      ) : null}
      {showDelete ? (
        <Button type="button" variant="destructive" size="sm" onClick={() => open('delete')}>
          <Trash2 className="size-4" /> Delete
        </Button>
      ) : null}

      <ResponsiveDialog mobileDefaultHeight={0.60}
        open={mode !== null}
        onOpenChange={(next) => setMode(next ? mode : null)}
        title={mode ? copy[mode].title : ''}
        description={mode ? copy[mode].description : undefined}
        maxWidth="max-w-lg"
        footer={
          <>
            <Button type="button" variant="outline" onClick={() => setMode(null)} disabled={pending}>
              Keep as is
            </Button>
            <Button type="button" variant="destructive" onClick={() => void run()} loading={pending} disabled={pending}>
              {mode ? copy[mode].confirm : 'Confirm'}
            </Button>
          </>
        }
      >
        <div className="space-y-2">
          {error ? (
            <p className="rounded-md border border-destructive/40 bg-destructive/5 px-2.5 py-2 text-xs text-destructive" role="alert">
              {error}
            </p>
          ) : null}
          <label className="block space-y-1">
            <span className="text-xs font-medium">Reason (required)</span>
            <Input
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder={mode === 'delete' ? 'e.g. Test order created by mistake' : 'e.g. Customer changed their mind'}
              maxLength={500}
            />
          </label>
          <p className="text-xs text-muted-foreground">Recorded in the activity log against your name.</p>
        </div>
      </ResponsiveDialog>
    </div>
  );
}
