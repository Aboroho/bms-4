'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { PackageX } from 'lucide-react';
import type { PurchaseStatus } from '@prisma/client';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/shared/confirm-dialog';
import { completePurchaseAction } from '@/features/purchases/actions';

/**
 * Closing a purchase.
 *
 * There is no cancel in the policy: goods that never arrive are *lost in air*,
 * which keeps every line true to Ordered = Received + Pending + Lost and leaves
 * the movement ledger holding the record of what happened. That is a stock
 * decision, so it is a separate permission from editing the header.
 */
export function PurchaseActions({
  purchaseId,
  purchaseCode,
  status,
  pendingQuantity,
  canComplete,
}: {
  purchaseId: string;
  purchaseCode: string;
  status: PurchaseStatus;
  pendingQuantity: number;
  canComplete: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [pending, startTransition] = React.useTransition();

  // Nothing to close when everything received, or the purchase is already shut.
  if (!canComplete || status === 'COMPLETE' || pendingQuantity <= 0) return null;

  const submit = (reason: string) => {
    startTransition(async () => {
      const result = await completePurchaseAction({ purchaseId, reason });
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      toast.success(`Purchase closed · ${result.data.lostQuantity} units marked lost in air`);
      setOpen(false);
      router.refresh();
    });
  };

  return (
    <>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
        <PackageX className="size-4" /> Close purchase
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={`Close ${purchaseCode}?`}
        description={`${pendingQuantity} unreceived unit${pendingQuantity === 1 ? '' : 's'} will be recorded as lost in air. This cannot be undone; a correction is a new adjustment.`}
        confirmLabel="Close purchase"
        onConfirm={submit}
        loading={pending}
        requireReason
        reasonLabel="Why is the rest not coming?"
        reasonPlaceholder="Supplier never delivered the remainder (at least 5 characters)"
      />
    </>
  );
}
