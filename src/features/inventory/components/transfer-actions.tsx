'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/shared/confirm-dialog';
import { reverseTransferAction } from '@/features/inventory/transfer-actions';
import type { TransferStatus } from '@prisma/client';

/**
 * Lifecycle control for a transfer.
 *
 * A transfer posts immediately, so the only later event is a reversal: the stock
 * goes back to the sending store and both documents stay in the history. The
 * dialog requires a reason because the reversal lands in the ledger and the
 * activity log.
 */
export function TransferActions({
  transferId,
  code,
  status,
  fromStoreName,
  toStoreName,
}: {
  transferId: string;
  code: string;
  status: TransferStatus;
  fromStoreName: string;
  toStoreName: string;
}) {
  const router = useRouter();
  const [confirming, setConfirming] = React.useState(false);
  const [pending, startTransition] = React.useTransition();

  if (status !== 'POSTED') return null;

  const submit = (reason: string) => {
    startTransition(async () => {
      const result = await reverseTransferAction({ transferId, reason });
      if (result.ok) {
        toast.success(`Transfer ${code} reversed — stock is back at ${fromStoreName}.`);
        setConfirming(false);
        router.refresh();
      } else {
        toast.error(result.fieldErrors ? Object.values(result.fieldErrors).flat()[0] ?? result.error : result.error);
      }
    });
  };

  return (
    <>
      <Button size="sm" variant="destructive-outline" onClick={() => setConfirming(true)}>
        <RotateCcw className="size-4" /> Reverse transfer
      </Button>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={`Reverse ${code}?`}
        description={`Every unit returns from ${toStoreName} to ${fromStoreName}. Both documents stay in the history; the reversal is a new compensating entry.`}
        confirmLabel="Reverse transfer"
        requireReason
        reasonLabel="Why is this being reversed?"
        onConfirm={submit}
        loading={pending}
      />
    </>
  );
}
