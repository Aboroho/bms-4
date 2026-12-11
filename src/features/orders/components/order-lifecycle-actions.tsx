'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Ban, RotateCcw, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { cancelOrderAction, changeOrderStatusAction, deleteOrderAction } from '@/features/orders/actions';
import { PRE_DISPATCH_STATUSES } from '@/features/orders/status-rules';
import type { OrderInternalStatus } from '@prisma/client';

type Mode = 'cancel' | 'restore' | 'delete';

/**
 * Cancel, reinstate or delete an order — the three states that are about the
 * order's existence rather than its progress.
 *
 * Each of them is destructive enough to deserve its own confirmation with a
 * reason, and they are kept apart from the normal status buttons so a cancel is
 * never one stray click away from "Confirm". Cancelling is only offered before
 * dispatch, because after that the parcel is physically gone and the honest
 * route is a return. Deleting is only offered for a cancelled order that never
 * handled money.
 */
export function OrderLifecycleActions({
  orderId,
  code,
  status,
  canCancel,
  canRestore,
  canDelete,
}: {
  orderId: string;
  code: string;
  status: OrderInternalStatus;
  canCancel: boolean;
  canRestore: boolean;
  canDelete: boolean;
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
          ? await changeOrderStatusAction({ orderId, status: 'PENDING', reason: reason.trim() })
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
    toast.success(mode === 'cancel' ? `${code} cancelled.` : `${code} is back in the pending queue.`);
    setMode(null);
    router.refresh();
  };

  const copy: Record<Mode, { title: string; description: string; confirm: string }> = {
    cancel: {
      title: `Cancel ${code}?`,
      description:
        'The reservation on these units is released so they can be sold again. The order stays in the list as cancelled and can be reinstated or deleted later.',
      confirm: 'Cancel order',
    },
    restore: {
      title: `Reinstate ${code}?`,
      description:
        'The order goes back to Pending, where it re-runs the normal stock checks. Stock is reserved again if it is available.',
      confirm: 'Reinstate as pending',
    },
    delete: {
      title: `Delete ${code} permanently?`,
      description:
        'This removes the order and its history for good. The customer profile and their other orders are not affected. This cannot be undone.',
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

      <ResponsiveDialog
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
          <p className="text-[11px] text-muted-foreground">Recorded in the activity log against your name.</p>
        </div>
      </ResponsiveDialog>
    </div>
  );
}
