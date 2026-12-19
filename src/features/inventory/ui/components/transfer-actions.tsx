'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Undo2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { reverseTransferAction } from '@/features/inventory/server/transfer.actions';
import type { TransferStatus } from '@prisma/client';

type Line = { id: string; quantity: number; snapshotSku: string; snapshotTitle: string };

/**
 * Transfers are immediate: both legs post in the same transaction, so there is
 * no send/receive lifecycle. The only action left is a reversal, which posts
 * compensating movements and is irreversible — hence the confirmation and the
 * mandatory reason.
 */
export function TransferActions({
  transferId,
  code,
  status,
  fromStoreName,
  toStoreName,
  canReverse,
}: {
  transferId: string;
  code: string;
  status: TransferStatus;
  lines?: Line[];
  fromStoreName: string;
  toStoreName: string;
  canReverse: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [reason, setReason] = React.useState('');
  const [pending, startTransition] = React.useTransition();

  const submit = () => {
    if (reason.trim().length < 5) {
      toast.error('Please give a reason (at least 5 characters).');
      return;
    }
    startTransition(async () => {
      const result = await reverseTransferAction({ transferId, reason });
      if (result.ok) {
        toast.success(`Transfer ${code} reversed — stock returned to ${fromStoreName}.`);
        setOpen(false);
        setReason('');
        router.refresh();
      } else {
        toast.error(result.fieldErrors ? Object.values(result.fieldErrors).flat()[0] ?? result.error : result.error);
      }
    });
  };

  if (status !== 'POSTED' || !canReverse) return null;

  return (
    <>
      <Button size="sm" variant="destructive-outline" onClick={() => setOpen(true)}>
        <Undo2 className="size-4" /> Reverse transfer
      </Button>

      <Dialog open={open} onOpenChange={(next) => { if (!next) { setOpen(false); setReason(''); } }}>
        {/* @mobile-ok short dialog: a handful of controls, readable at phone width */}
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Reverse {code}</DialogTitle>
            <DialogDescription>
              The posted movements are compensated in a new transaction: stock leaves {toStoreName} and returns to {fromStoreName}. The original transfer stays in the
              history, marked reversed. This cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="reverse-reason">Reason <span className="text-destructive">*</span></Label>
            <Textarea
              id="reverse-reason"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              rows={3}
              maxLength={500}
              placeholder="Why is this transfer being reversed? e.g. Wrong store selected"
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)} disabled={pending}>
              Keep transfer
            </Button>
            <Button variant="destructive" onClick={submit} loading={pending} disabled={pending}>
              Reverse transfer
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
