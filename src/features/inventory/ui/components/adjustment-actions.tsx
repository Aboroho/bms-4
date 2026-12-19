'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Undo2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { approveAdjustmentAction, deleteAdjustmentDraftAction, postAdjustmentAction, reverseAdjustmentAction } from '@/features/inventory/server/adjustment.actions';
import type { InventoryAdjustmentStatus } from '@prisma/client';

/**
 * Adjustment reversal.
 *
 * A posted adjustment is never edited: reversing it writes compensating
 * movements and a new POSTED document that points back at the original, which
 * stays in the history marked REVERSED. The action is irreversible, so it asks
 * for a reason before it runs.
 */
export function AdjustmentActions({
  adjustmentId,
  code,
  status,
  canReverse,
  canPost,
  canApprove,
  isOwnDraft,
}: {
  adjustmentId: string;
  code: string;
  status: InventoryAdjustmentStatus;
  canReverse: boolean;
  /** The viewer may post a draft (their own, when they are not subject to review). */
  canPost?: boolean;
  /** The viewer may approve someone else's draft (policy §5.4). */
  canApprove?: boolean;
  /** The draft was written by the viewer — approval needs a second person. */
  isOwnDraft?: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [reason, setReason] = React.useState('');
  const [pending, startTransition] = React.useTransition();

  const post = (asApproval: boolean) =>
    startTransition(async () => {
      const result = asApproval
        ? await approveAdjustmentAction({ adjustmentId })
        : await postAdjustmentAction({ adjustmentId });
      if (result.ok) {
        toast.success(asApproval ? `Adjustment ${code} approved and posted.` : `Adjustment ${code} posted.`);
        router.refresh();
      } else {
        toast.error(result.fieldErrors ? Object.values(result.fieldErrors).flat()[0] ?? result.error : result.error);
      }
    });

  const submit = () => {
    if (reason.trim().length < 5) {
      toast.error('Please give a reason (at least 5 characters).');
      return;
    }
    startTransition(async () => {
      const result = await reverseAdjustmentAction({ adjustmentId, reason });
      if (result.ok) {
        toast.success(`Adjustment ${code} reversed — the movements were compensated.`);
        setOpen(false);
        setReason('');
        router.refresh();
      } else {
        toast.error(result.fieldErrors ? Object.values(result.fieldErrors).flat()[0] ?? result.error : result.error);
      }
    });
  };

  if (status === 'DRAFT') {
    // Policy §5.4: the creator cannot approve their own draft; a colleague does.
    if (!canPost && !canApprove && !isOwnDraft) return null;
    const asApproval = Boolean(canApprove) && !Boolean(canPost);
    const removeDraft = () =>
      startTransition(async () => {
        const result = await deleteAdjustmentDraftAction({ adjustmentId });
        if (result.ok) {
          toast.success(`Draft ${code} deleted — nothing moved.`);
          router.refresh();
        } else {
          toast.error(result.fieldErrors ? Object.values(result.fieldErrors).flat()[0] ?? result.error : result.error);
        }
      });
    return (
      <div className="flex flex-wrap items-center gap-2">
        {canPost || canApprove ? (
          <Button size="sm" variant="outline" loading={pending} onClick={() => post(asApproval)}>
            {asApproval ? 'Approve & post' : 'Post'}
          </Button>
        ) : null}
        {isOwnDraft || canApprove ? (
          <Button size="sm" variant="ghost" loading={pending} onClick={removeDraft}>
            Delete draft
          </Button>
        ) : null}
      </div>
    );
  }
  if (status !== 'POSTED' || !canReverse) return null;

  return (
    <>
      <Button size="sm" variant="destructive-outline" onClick={() => setOpen(true)}>
        <Undo2 className="size-4" /> Reverse adjustment
      </Button>

      <Dialog open={open} onOpenChange={(next) => { if (!next) { setOpen(false); setReason(''); } }}>
        {/* @mobile-ok short dialog: a handful of controls, readable at phone width */}
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Reverse {code}</DialogTitle>
            <DialogDescription>
              The posted movements are compensated by a new adjustment that points back at this one. The original stays in the history, marked reversed. This
              cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="reverse-adjustment-reason">Reason <span className="text-destructive">*</span></Label>
            <Textarea
              id="reverse-adjustment-reason"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              rows={3}
              maxLength={500}
              placeholder="Why is this adjustment being reversed? e.g. Counted the shelf again"
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)} disabled={pending}>
              Keep adjustment
            </Button>
            <Button variant="destructive" onClick={submit} loading={pending} disabled={pending}>
              Reverse adjustment
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
