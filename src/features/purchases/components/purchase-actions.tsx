'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { XCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/shared/confirm-dialog';
import { cancelPurchaseAction } from '@/features/purchases/actions';

export function PurchaseActions({
  purchaseId,
  purchaseCode,
  status,
  hasReceipts,
  canCancel,
}: {
  purchaseId: string;
  purchaseCode: string;
  status: 'PENDING' | 'PARTIALLY_RECEIVED' | 'RECEIVED' | 'CANCELLED';
  hasReceipts: boolean;
  canCancel: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [pending, startTransition] = React.useTransition();
  const disabled = status === 'CANCELLED' || status === 'RECEIVED' || hasReceipts;
  if (!canCancel || disabled) return null;

  return (
    <>
      <Button variant="destructive-outline" size="sm" onClick={() => setOpen(true)}>
        <XCircle className="size-4" /> Cancel
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={`Cancel ${purchaseCode}?`}
        description="A cancelled purchase cannot be received. Nothing has moved in stock yet."
        confirmLabel="Cancel purchase"
        cancelLabel="Keep purchase"
        requireReason
        reasonLabel="Reason for cancelling"
        loading={pending}
        onConfirm={(reason) =>
          startTransition(async () => {
            const result = await cancelPurchaseAction({ purchaseId, reason });
            if (result.ok) {
              toast.success('Purchase cancelled.');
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
