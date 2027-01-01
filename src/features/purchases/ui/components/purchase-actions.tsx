'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Ban, CheckCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/shared/confirm-dialog';
import { cancelPurchaseAction, completePurchaseAction } from '@/features/purchases/server/actions';

/**
 * The two ways a purchase closes (policy §3.5, §3.7).
 *
 * Completing records every unit that never arrived as Lost in air — refused
 * while draft receipts are still awaiting confirmation. Cancelling is only for
 * a purchase that never had receipt history: the first receipt (even a draft)
 * starts that history and makes the purchase uncancellable, and the server
 * refuses the command authoritatively.
 */
export function PurchaseActions({
  purchaseId,
  purchaseCode,
  status,
  pendingUnits,
  canComplete,
  canCancel,
  hasReceiptHistory,
}: {
  purchaseId: string;
  purchaseCode: string;
  status: 'PENDING' | 'PARTIALLY_RECEIVED' | 'COMPLETE' | 'CANCELLED';
  pendingUnits: number;
  canComplete: boolean;
  canCancel: boolean;
  /** The purchase has receipts or received quantities — cancellation is impossible. */
  hasReceiptHistory: boolean;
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
            <li>Draft receipts must be confirmed or removed first.</li>
            <li>Pending order lines stop being expected.</li>
            <li>Unreceived units leave In air and land in Lost in air.</li>
            <li>Extra received can still be adjusted; nothing else can change.</li>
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
        description="Nothing has been received on this purchase — no receipt was ever created — so the ordered units simply leave In air again."
        effects={
          <ul className="list-disc space-y-1 pl-4 text-xs">
            <li>A purchase with any receipt history can never be cancelled; this one has none.</li>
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
      {hasReceiptHistory ? (
        <p className="text-xs text-muted-foreground">This purchase has receipt history, so it can no longer be cancelled.</p>
      ) : null}
    </>
  );
}
