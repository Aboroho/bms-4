'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';

import { ConfirmDialog } from '@/components/shared/confirm-dialog';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { ActionResult } from '@/lib/errors';
import type { ApprovalRequestView } from '../../shared';
import {
  applyApprovalItemAction,
  applyApprovalRequestAction,
  approveApprovalItemAction,
  approveApprovalRequestAction,
  approveSelectedItemsAction,
  rejectSelectedItemsAction,
  cancelApprovalRequestAction,
  rejectApprovalItemAction,
  rejectApprovalRequestAction,
} from '../../server/actions';

type Pending =
  | { kind: 'approve-item'; itemId: string }
  | { kind: 'reject-item'; itemId: string }
  | { kind: 'apply-item'; itemId: string }
  | 'approve-request'
  | 'approve-selected'
  | 'reject-selected'
  | 'reject-request'
  | 'apply-request'
  | 'cancel-request'
  | null;

function unwrap<T>(result: ActionResult<T>): T | null {
  if (result.ok) return result.data;
  toast.error(result.error);
  return null;
}

/**
 * Decision + execution controls for one approval request. Visibility mirrors
 * the advisory `availableActions` from the server; every action is still
 * re-authorized server-side (permissions, four-eyes, expiry, hash, version).
 */
export function ApprovalActions({ view }: { view: ApprovalRequestView }) {
  const router = useRouter();
  const [busy, setBusy] = React.useState(false);
  const [pending, setPending] = React.useState<Pending>(null);
  const [selected, setSelected] = React.useState<ReadonlySet<string>>(new Set());

  const toggleSelected = (itemId: string, checked: boolean) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (checked) next.add(itemId);
      else next.delete(itemId);
      return next;
    });
  };
  const selectAllPending = () => {
    setSelected(new Set(view.items.filter((i) => i.status === 'PENDING').map((i) => i.id)));
  };
  const selectedItems = view.items.filter((i) => selected.has(i.id));
  const selectedPending = selectedItems.filter((i) => i.status === 'PENDING');

  const run = async (call: () => Promise<ActionResult<unknown>>, successMessage: string) => {
    setBusy(true);
    try {
      const data = await call();
      if (unwrap(data) !== null) {
        toast.success(successMessage);
        router.refresh();
      }
    } finally {
      setBusy(false);
      setPending(null);
    }
  };

  const can = (action: 'APPROVE' | 'REJECT' | 'EXECUTE' | 'CANCEL') => view.availableActions.includes(action);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        {can('APPROVE') ? (
          <Button disabled={busy} onClick={() => setPending('approve-request')}>
            Approve all pending
          </Button>
        ) : null}
        {can('EXECUTE') ? (
          <Button disabled={busy} onClick={() => setPending('apply-request')}>
            Execute approved
          </Button>
        ) : null}
        {can('REJECT') ? (
          <Button variant="destructive" disabled={busy} onClick={() => setPending('reject-request')}>
            Reject request
          </Button>
        ) : null}
        {can('CANCEL') ? (
          <Button variant="outline" disabled={busy} onClick={() => setPending('cancel-request')}>
            Cancel request
          </Button>
        ) : null}
      </div>

      {(can('APPROVE') || can('REJECT')) && view.items.some((i) => i.status === 'PENDING') ? (
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-dashed p-3">
          <span className="text-sm text-muted-foreground">
            {selectedPending.length} of {view.itemCounts.pending} pending selected
          </span>
          <Button size="sm" variant="outline" disabled={busy} onClick={selectAllPending}>
            Select all pending
          </Button>
          {selectedPending.length > 0 ? (
            <>
              {can('APPROVE') ? (
                <Button size="sm" disabled={busy} onClick={() => setPending('approve-selected')}>
                  Approve selected ({selectedPending.length})
                </Button>
              ) : null}
              {can('REJECT') ? (
                <Button size="sm" variant="destructive" disabled={busy} onClick={() => setPending('reject-selected')}>
                  Reject selected ({selectedPending.length})
                </Button>
              ) : null}
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => setSelected(new Set())}>
                Clear selection
              </Button>
            </>
          ) : null}
        </div>
      ) : null}

      <div className="space-y-3">
        {view.items.map((item) => (
          <div key={item.id} className={cn('flex flex-wrap items-center gap-2 rounded-md border p-3', selected.has(item.id) && 'border-primary ring-1 ring-primary')}>
            {item.status === 'PENDING' && (can('APPROVE') || can('REJECT')) ? (
              <input
                type="checkbox"
                aria-label={`Select ${item.title ?? item.actionType} for bulk decision`}
                checked={selected.has(item.id)}
                onChange={(event) => toggleSelected(item.id, event.target.checked)}
                className="size-4 shrink-0"
              />
            ) : null}
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium">{item.title ?? item.actionType}</p>
              <p className="text-xs text-muted-foreground">
                {item.status}
                {item.failureCode ? ` · ${item.failureCode}: ${item.failureReason ?? ''}` : ''}
              </p>
            </div>
            {item.status === 'PENDING' && can('APPROVE') ? (
              <Button size="sm" variant="outline" disabled={busy} onClick={() => setPending({ kind: 'approve-item', itemId: item.id })}>
                Approve
              </Button>
            ) : null}
            {item.status === 'PENDING' && can('REJECT') ? (
              <Button size="sm" variant="outline" className="text-destructive" disabled={busy} onClick={() => setPending({ kind: 'reject-item', itemId: item.id })}>
                Reject
              </Button>
            ) : null}
            {item.status === 'APPROVED' && can('EXECUTE') ? (
              <Button size="sm" disabled={busy} onClick={() => setPending({ kind: 'apply-item', itemId: item.id })}>
                Execute
              </Button>
            ) : null}
          </div>
        ))}
      </div>

      <ConfirmDialog
        open={pending === 'approve-selected'}
        onOpenChange={(open) => !open && setPending(null)}
        title={`Approve ${selectedPending.length} selected item${selectedPending.length === 1 ? '' : 's'}?`}
        description={
          <span>
            This approves exactly these items — nothing else:
            <span className="mt-1 block font-medium">{selectedPending.map((i) => i.title ?? i.actionType).join('; ')}</span>
          </span>
        }
        confirmLabel={`Approve ${selectedPending.length} selected`}
        loading={busy}
        onConfirm={() =>
          void run(
            () => approveSelectedItemsAction({ reference: view.reference, itemIds: selectedPending.map((i) => i.id) }),
            'Selected items approved.',
          ).then(() => setSelected(new Set()))
        }
      />
      <ConfirmDialog
        open={pending === 'reject-selected'}
        onOpenChange={(open) => !open && setPending(null)}
        title={`Reject ${selectedPending.length} selected item${selectedPending.length === 1 ? '' : 's'}?`}
        description={
          <span>
            This rejects exactly these items — nothing else:
            <span className="mt-1 block font-medium">{selectedPending.map((i) => i.title ?? i.actionType).join('; ')}</span>
          </span>
        }
        confirmLabel={`Reject ${selectedPending.length} selected`}
        tone="destructive"
        requireReason
        loading={busy}
        onConfirm={(reason) =>
          void run(
            () => rejectSelectedItemsAction({ reference: view.reference, itemIds: selectedPending.map((i) => i.id), reason }),
            'Selected items rejected.',
          ).then(() => setSelected(new Set()))
        }
      />
      <ConfirmDialog
        open={pending === 'approve-request'}
        onOpenChange={(open) => !open && setPending(null)}
        title={`Approve ${view.reference}?`}
        description="This records your approval for every pending item. Nothing changes in the catalogue until the approved items are executed."
        confirmLabel="Approve all"
        loading={busy}
        onConfirm={() => void run(() => approveApprovalRequestAction(view.reference), 'Request approved.')}
      />
      <ConfirmDialog
        open={pending === 'apply-request'}
        onOpenChange={(open) => !open && setPending(null)}
        title={`Execute ${view.reference}?`}
        description="Approved items will be applied through the normal BMS commands now. Each item reports its own outcome."
        confirmLabel="Execute approved"
        loading={busy}
        onConfirm={() => void run(() => applyApprovalRequestAction(view.reference), 'Execution finished — see item outcomes.')}
      />
      <ConfirmDialog
        open={pending === 'reject-request'}
        onOpenChange={(open) => !open && setPending(null)}
        title={`Reject ${view.reference}?`}
        description="All pending and approved-but-not-executed items will be rejected. The proposal itself stays in history."
        confirmLabel="Reject request"
        tone="destructive"
        requireReason
        loading={busy}
        onConfirm={(reason) => void run(() => rejectApprovalRequestAction({ reference: view.reference, reason }), 'Request rejected.')}
      />
      <ConfirmDialog
        open={pending === 'cancel-request'}
        onOpenChange={(open) => !open && setPending(null)}
        title={`Cancel ${view.reference}?`}
        description="The request will be cancelled and can no longer be approved or executed. A replacement needs a new proposal."
        confirmLabel="Cancel request"
        tone="destructive"
        requireReason
        loading={busy}
        onConfirm={(reason) => void run(() => cancelApprovalRequestAction({ reference: view.reference, reason }), 'Request cancelled.')}
      />
      <ConfirmDialog
        open={pending !== null && typeof pending === 'object' && pending.kind === 'approve-item'}
        onOpenChange={(open) => !open && setPending(null)}
        title="Approve this item?"
        description="Your approval is recorded against this exact proposal. Execute it when ready."
        confirmLabel="Approve item"
        loading={busy}
        onConfirm={() => {
          if (pending && typeof pending === 'object' && pending.kind === 'approve-item') {
            void run(() => approveApprovalItemAction({ reference: view.reference, itemId: pending.itemId }), 'Item approved.');
          }
        }}
      />
      <ConfirmDialog
        open={pending !== null && typeof pending === 'object' && pending.kind === 'apply-item'}
        onOpenChange={(open) => !open && setPending(null)}
        title="Execute this item?"
        description="The approved change will be applied through the normal BMS command now."
        confirmLabel="Execute item"
        loading={busy}
        onConfirm={() => {
          if (pending && typeof pending === 'object' && pending.kind === 'apply-item') {
            void run(() => applyApprovalItemAction({ reference: view.reference, itemId: pending.itemId }), 'Item executed.');
          }
        }}
      />
      <ConfirmDialog
        open={pending !== null && typeof pending === 'object' && pending.kind === 'reject-item'}
        onOpenChange={(open) => !open && setPending(null)}
        title="Reject this item?"
        description="Only this item is rejected; the rest of the request can still proceed."
        confirmLabel="Reject item"
        tone="destructive"
        requireReason
        loading={busy}
        onConfirm={(reason) => {
          if (pending && typeof pending === 'object' && pending.kind === 'reject-item') {
            void run(() => rejectApprovalItemAction({ reference: view.reference, itemId: pending.itemId, reason }), 'Item rejected.');
          }
        }}
      />
    </div>
  );
}
