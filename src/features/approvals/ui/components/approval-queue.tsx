'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';

import { ConfirmDialog } from '@/components/shared/confirm-dialog';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { ApprovalItemView, ApprovalRequestView } from '../../shared';
import {
  approveSelectionsAction,
  recoverStaleExecutionsAction,
  rejectSelectionsAction,
} from '../../server/actions';

type PendingDialog = 'approve' | 'reject' | null;

// Mirrors approvalStatusClass in the queue page (kept local so this client
// component does not import the server page module).
const STATUS_STYLES: Record<string, string> = {
  PENDING: 'bg-amber-100 text-amber-800',
  PARTIALLY_APPROVED: 'bg-sky-100 text-sky-800',
  APPROVED: 'bg-emerald-100 text-emerald-800',
  REJECTED: 'bg-red-100 text-red-800',
  EXPIRED: 'bg-stone-200 text-stone-700',
  APPLYING: 'bg-sky-100 text-sky-800',
  APPLIED: 'bg-emerald-100 text-emerald-800',
  PARTIALLY_APPLIED: 'bg-amber-100 text-amber-800',
  FAILED: 'bg-red-100 text-red-800',
  CANCELLED: 'bg-stone-200 text-stone-700',
};

function statusClass(status: string): string {
  return cn('inline-flex rounded-full px-2 py-0.5 text-xs font-medium', STATUS_STYLES[status] ?? 'bg-muted text-muted-foreground');
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function itemIdentity(item: ApprovalItemView): string {
  const preview = asRecord(item.preview);
  const title = (typeof preview?.productTitle === 'string' && preview.productTitle) || item.title || item.actionType;
  const sku = typeof preview?.baseSku === 'string' ? preview.baseSku : '';
  const variant = asRecord(preview?.variant);
  const variantSku = typeof variant?.sku === 'string' ? ` · variant ${variant.sku}` : '';
  return sku ? `${title} (${sku})${variantSku}` : `${title}${variantSku}`;
}

function itemFieldsSummary(item: ApprovalItemView): string {
  const preview = asRecord(item.preview);
  if (!preview) return item.actionType;
  if (Array.isArray(preview.changes)) {
    const labels = (preview.changes as Array<Record<string, unknown>>)
      .map((change) => String(change.label ?? change.field ?? ''))
      .filter(Boolean);
    if (labels.length > 0) return labels.join(', ');
  }
  if ('proposedGallery' in preview) return 'Primary image / gallery';
  if ('proposedImage' in preview) return 'Variant image / active state';
  return item.actionType;
}

/**
 * Approval queue with cross-request item selection. Selecting items from
 * several requests and deciding them together still runs the server-side
 * per-request guards (permission, four-eyes, expiry, hash) for every item;
 * the response distinguishes decided from skipped so the administrator
 * always sees exactly what happened. Unselected items are never touched.
 */
export function ApprovalQueue({ rows, canRecover }: { rows: ApprovalRequestView[]; canRecover: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = React.useState(false);
  const [dialog, setDialog] = React.useState<PendingDialog>(null);
  const [selected, setSelected] = React.useState<ReadonlySet<string>>(new Set());

  const keyOf = (reference: string, itemId: string) => `${reference}:${itemId}`;

  const toggle = (reference: string, itemId: string, checked: boolean) => {
    setSelected((prev) => {
      const next = new Set(prev);
      const key = keyOf(reference, itemId);
      if (checked) next.add(key);
      else next.delete(key);
      return next;
    });
  };

  const selectedEntries = React.useMemo(() => {
    const entries: Array<{ reference: string; item: ApprovalItemView }> = [];
    for (const row of rows) {
      for (const item of row.items) {
        if (selected.has(keyOf(row.reference, item.id))) entries.push({ reference: row.reference, item });
      }
    }
    return entries;
  }, [rows, selected]);

  const selections = React.useMemo(() => {
    const byReference = new Map<string, string[]>();
    for (const { reference, item } of selectedEntries) {
      const list = byReference.get(reference) ?? [];
      list.push(item.id);
      byReference.set(reference, list);
    }
    return [...byReference.entries()].map(([reference, itemIds]) => ({ reference, itemIds }));
  }, [selectedEntries]);

  const selectedIdentities = React.useMemo(
    () => [...new Set(selectedEntries.map(({ item }) => itemIdentity(item)))],
    [selectedEntries],
  );

  const runDecision = async (verdict: 'APPROVED' | 'REJECTED', reason?: string) => {
    setBusy(true);
    try {
      const result =
        verdict === 'APPROVED'
          ? await approveSelectionsAction({ selections })
          : await rejectSelectionsAction({ selections, reason });
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      const data = result.data as {
        decided: Array<unknown>;
        skipped: Array<{ reference: string; itemId: string; reason: string }>;
      };
      const decidedCount = data.decided.length;
      const skippedCount = data.skipped.length;
      if (skippedCount > 0) {
        toast.warning(
          `${decidedCount} item(s) ${verdict === 'APPROVED' ? 'approved' : 'rejected'}; ${skippedCount} skipped — ${data.skipped[0]?.reason ?? 'see history'}`,
        );
      } else {
        toast.success(`${decidedCount} item(s) ${verdict === 'APPROVED' ? 'approved' : 'rejected'}.`);
      }
      setSelected(new Set());
      router.refresh();
    } finally {
      setBusy(false);
      setDialog(null);
    }
  };

  const runRecovery = async () => {
    setBusy(true);
    try {
      const result = await recoverStaleExecutionsAction({});
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      const { reclaimedItemIds, uncertainItemIds } = result.data;
      if (reclaimedItemIds.length === 0 && uncertainItemIds.length === 0) {
        toast.success('No stuck executions found.');
      } else {
        toast.success(
          `Recovered ${reclaimedItemIds.length} interrupted execution(s) back to approved; ${uncertainItemIds.length} flagged uncertain for verification.`,
        );
      }
      router.refresh();
    } finally {
      setBusy(false);
    }
  };

  if (rows.length === 0) {
    return (
      <div className="rounded-lg border px-4 py-8 text-center text-muted-foreground">No approval requests match.</div>
    );
  }

  return (
    <div className="space-y-4">
      {canRecover ? (
        <div className="flex justify-end">
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void runRecovery()}>
            Recover stuck executions
          </Button>
        </div>
      ) : null}

      <div className="space-y-3">
        {rows.map((row) => {
          const canDecide = row.availableActions.includes('APPROVE') || row.availableActions.includes('REJECT');
          const pendingItems = row.items.filter((item) => item.status === 'PENDING');
          return (
            <article key={row.id} className="rounded-lg border p-4">
              <header className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <Link href={`/approvals/${row.reference}`} className="font-mono font-medium text-primary hover:underline">
                    {row.reference}
                  </Link>
                  <span className="text-sm text-muted-foreground">{row.actionType}</span>
                  <span className={statusClass(row.status)}>{row.status}</span>
                </div>
                <p className="text-xs text-muted-foreground">
                  {row.source} · {row.requestedByLabel ?? row.requestedById} · expires {new Date(row.expiresAt).toLocaleString()}
                </p>
              </header>
              <p className="mt-1 text-xs text-muted-foreground">
                {row.itemCounts.total} total · {row.itemCounts.pending} pending · {row.itemCounts.approved} approved ·{' '}
                {row.itemCounts.applied} applied
              </p>

              {pendingItems.length > 0 ? (
                <ul className="mt-3 space-y-1.5">
                  {pendingItems.map((item) => {
                    const key = keyOf(row.reference, item.id);
                    const checked = selected.has(key);
                    return (
                      <li
                        key={item.id}
                        className={cn(
                          'flex flex-wrap items-center gap-2 rounded-md border px-3 py-2 text-sm',
                          checked && 'border-primary ring-1 ring-primary',
                        )}
                      >
                        {canDecide ? (
                          <input
                            type="checkbox"
                            aria-label={`Select ${itemIdentity(item)} for bulk decision`}
                            checked={checked}
                            onChange={(event) => toggle(row.reference, item.id, event.target.checked)}
                            className="size-4 shrink-0"
                          />
                        ) : null}
                        <span className="font-medium">{itemIdentity(item)}</span>
                        <span className="text-muted-foreground">{itemFieldsSummary(item)}</span>
                        <Link
                          href={`/approvals/${row.reference}`}
                          className="ml-auto text-xs text-primary hover:underline"
                        >
                          Inspect
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="mt-2 text-sm text-muted-foreground">No pending items.</p>
              )}
            </article>
          );
        })}
      </div>

      {selectedEntries.length > 0 ? (
        <div className="sticky bottom-4 rounded-lg border bg-background p-4 shadow-lg">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-sm font-medium">
              {selectedEntries.length} item(s) selected across {selections.length} request(s)
            </p>
            <div className="ml-auto flex gap-2">
              <Button size="sm" disabled={busy} onClick={() => setDialog('approve')}>
                Approve selected ({selectedEntries.length})
              </Button>
              <Button size="sm" variant="destructive" disabled={busy} onClick={() => setDialog('reject')}>
                Reject selected ({selectedEntries.length})
              </Button>
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => setSelected(new Set())}>
                Clear
              </Button>
            </div>
          </div>
          <p className="mt-2 max-h-24 overflow-auto text-xs text-muted-foreground">
            Affects exactly: {selectedIdentities.join('; ')}
          </p>
        </div>
      ) : null}

      <ConfirmDialog
        open={dialog === 'approve'}
        onOpenChange={(open) => !open && setDialog(null)}
        title={`Approve ${selectedEntries.length} selected item(s)?`}
        description={
          <span>
            Only these items are approved — nothing else:
            <span className="mt-1 block font-medium">{selectedIdentities.join('; ')}</span>
          </span>
        }
        confirmLabel={`Approve ${selectedEntries.length} selected`}
        loading={busy}
        onConfirm={() => void runDecision('APPROVED')}
      />
      <ConfirmDialog
        open={dialog === 'reject'}
        onOpenChange={(open) => !open && setDialog(null)}
        title={`Reject ${selectedEntries.length} selected item(s)?`}
        description={
          <span>
            Only these items are rejected — nothing else:
            <span className="mt-1 block font-medium">{selectedIdentities.join('; ')}</span>
          </span>
        }
        confirmLabel={`Reject ${selectedEntries.length} selected`}
        tone="destructive"
        requireReason
        loading={busy}
        onConfirm={(reason) => void runDecision('REJECTED', reason)}
      />
    </div>
  );
}
