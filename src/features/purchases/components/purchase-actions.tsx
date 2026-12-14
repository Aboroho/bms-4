'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { CheckCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/shared/confirm-dialog';
import { completePurchaseAction } from '@/features/purchases/actions';

/**
 * A purchase is closed, never erased. Completing it records every unit that
 * never arrived as Lost in air, which is the only honest way out of In air.
 */
export function PurchaseActions({
  purchaseId,
  purchaseCode,
  status,
  pendingUnits,
  canComplete,
}: {
  purchaseId: string;
  purchaseCode: string;
  status: 'PENDING' | 'PARTIALLY_RECEIVED' | 'COMPLETE';
  pendingUnits: number;
  canComplete: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [pending, startTransition] = React.useTransition();
  if (!canComplete || status === 'COMPLETE') return null;

  return (
    <>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
        <CheckCheck className="size-4" /> Complete
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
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
            <li>The purchase becomes closed history and cannot be received or edited again.</li>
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
              setOpen(false);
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
