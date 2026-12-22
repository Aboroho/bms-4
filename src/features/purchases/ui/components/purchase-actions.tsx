'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Ban, CheckCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/shared/confirm-dialog';
import { cancelPurchaseAction, completePurchaseAction } from '@/features/purchases/server/actions';
import { can } from '@/lib/auth/authorize';

/**
 * The two ways a purchase closes (policy §3.5, §3.7).
 *
 * Completing records every unit that never arrived as Lost in air — the only
 * honest way out of In air. Cancelling reverses every movement the purchase
 * wrote, so it is the path for an order that was placed by mistake; it is
 * refused once the received stock has left Available.
 */
export function PurchaseActions({
  purchaseId,
  purchaseCode,
  status,
  pendingUnits,
  canComplete,
  canCancel,
  receivedUnits,
}: {
  purchaseId: string;
  purchaseCode: string;
  status: 'PENDING' | 'PARTIALLY_RECEIVED' | 'COMPLETE' | 'CANCELLED';
  pendingUnits: number;
  canComplete: boolean;
  canCancel: boolean;
  receivedUnits: number;
}) {
  const router = useRouter();
  const [completeOpen, setCompleteOpen] = React.useState(false);
  const [cancelOpen, setCancelOpen] = React.useState(false);
  const [pending, startTransition] = React.useTransition();
  if (status === 'COMPLETE' || status === 'CANCELLED') return null;
  if (!canComplete && !canCancel) return null;

  return (
    <>
      {canComplete ? (
        <Button variant="outline" size="sm" onClick={() => setCompleteOpen(true)}>
          <CheckCheck className="size-4" /> Complete
        </Button>
      ) : null}
      {canCancel ? (
        <Button variant="ghost" size="sm" onClick={() => setCancelOpen(true)}>
          <Ban className="size-4" /> Cancel purchase
        </Button>
      ) : null}
      <ConfirmDialog
        open={completeOpen}
        onOpenChange={setCompleteOpen}
        title={`Complete ${purchaseCode}?`}
        description={
          pendingUnits > 0
            ? `${pendingUnits} ordered unit(s) have not arrived. Completing closes the purchase and records them as Lost in air.`
            : 'Every ordered unit has been received. Completing closes the purchase.'
        }
        effects={
          <ul className="list-disc space-y-1 pl-4 text-xs">
            <li>Pending order lines stop being expected.</li>
            <li>Unreceived units leave In air and land in Lost in air.</li>
            <li>Extra received can still be corrected; nothing else can change.</li>
          </ul>
        }
        confirmLabel="Complete purchase"
        cancelLabel="Keep open"
        tone="default"
        reasonLabel="Closing note (optional)"
        loading={pending}
        onConfirm={(reason) =>
          startTransition(async () => {
            const result = await completePurchaseAction({ purchaseId, reason: reason.trim() || null, idempotencyKey: `complete-${purchaseId}-${Date.now()}` });
            if (result.ok) {
              toast.success(result.data.alreadyComplete ? 'Purchase was already complete.' : `Purchase completed${result.data.lost > 0 ? ` · ${result.data.lost} unit(s) lost in air` : ''}.`);
              setCompleteOpen(false);
              router.refresh();
            } else {
              toast.error(result.error);
            }
          })
        }
      />
      <ConfirmDialog
        open={cancelOpen}
        onOpenChange={setCancelOpen}
        title={`Cancel ${purchaseCode}?`}
        description={
          receivedUnits > 0
            ? `Every movement this purchase wrote is reversed, including the ${receivedUnits} received unit(s) that currently sit on the shelf. If any of them were already sold, the cancellation is refused.`
            : 'Nothing has been received, so the ordered units simply leave In air again.'
        }
        effects={
          <ul className="list-disc space-y-1 pl-4 text-xs">
            <li>Extra received, receipts, losses and the remaining order are reversed in that order.</li>
            <li>All movements stay in the history; the document is never deleted.</li>
            <li>A cancelled purchase counts as zero in every In air and Lost-in-air total.</li>
          </ul>
        }
        confirmLabel="Cancel purchase"
        cancelLabel="Keep purchase"
        tone="destructive"
        requireReason
        reasonLabel="Reason for cancelling"
        loading={pending}
        onConfirm={(reason) =>
          startTransition(async () => {
            const result = await cancelPurchaseAction({ purchaseId, reason: reason.trim(), idempotencyKey: `cancel-${purchaseId}-${Date.now()}` });
            if (result.ok) {
              toast.success(`Purchase cancelled · ${result.data.reversed} movement(s) reversed.`);
              setCancelOpen(false);
              router.refresh();
            } else {
              toast.error(result.error);
            }
          })
        }
      />
    </>
  );
}
