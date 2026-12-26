'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { CheckCheck, Loader2, PackageCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { getStatusWideCandidatesAction } from '@/features/orders/server/actions';
import { BulkCandidatePreview, type BulkCandidatePreviewItem } from '@/features/orders/ui/components//bulk-candidate-preview';
import { resumeBulkOperation, runBulkOperation, storedBulkOperationId, type BulkSelection } from '@/features/orders/ui/hooks/use-bulk-operation';
import type { StatusWideResult, BulkOperationSummary } from '@/features/orders/application/commands/order-bulk';

/**
 * Status-wide sweeps: "Mark all as confirmed" (every Pending order in the
 * caller's store scope) and "Mark all as dispatched" (every Packaged order
 * in scope — never Ready-to-dispatch, which would bypass the Ready Parcel
 * packaging step; those dispatch individually with the rack-out warning).
 *
 * The counts come from the server's independent status-wide totals. Opening
 * the dialog loads the server-authorized candidates (id/code/status only)
 * into a preview list where every order starts selected and can be unchecked
 * individually; the explicit selection is then revalidated server-side
 * against the caller's store scope and source statuses, and every order is
 * processed through the existing transition workflow — orders that cannot
 * move are reported in the result instead of blocking or silently dropping
 * the rest. Page and list filters never narrow the candidate set.
 */
function StatusSweepButton({
  count,
  target,
  sourceLabel,
  buttonLabel,
  applyLabel,
  intro,
  bullets,
  icon,
}: {
  count: number;
  target: 'CONFIRMED' | 'DISPATCHED';
  /** Current-status word shown beside every candidate in the preview list. */
  sourceLabel: string;
  buttonLabel: string;
  applyLabel: (n: number) => string;
  intro: string;
  bullets: string[];
  icon: React.ReactNode;
}) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [applying, setApplying] = React.useState(false);
  const [progress, setProgress] = React.useState<BulkOperationSummary | null>(null);
  const [result, setResult] = React.useState<StatusWideResult | null>(null);
  const operationType = target === 'CONFIRMED' ? 'CONFIRM_ALL' : 'DISPATCH_ALL';
  const [resumableId, setResumableId] = React.useState<string | null>(null);
  const [candidates, setCandidates] = React.useState<BulkCandidatePreviewItem[] | null>(null);
  const [selection, setSelection] = React.useState<BulkSelection>({ mode: 'all', deselectedOrderIds: [] });
  const [selectedCount, setSelectedCount] = React.useState(0);

  React.useEffect(() => {
    setResumableId(storedBulkOperationId(operationType));
  }, [operationType]);

  if (count === 0 && !resumableId) return null;

  const loadCandidates = async () => {
    setCandidates(null);
    setSelection({ mode: 'all', deselectedOrderIds: [] });
    setSelectedCount(0);
    try {
      const response = await getStatusWideCandidatesAction({ type: operationType });
      if (!response.ok) throw new Error(response.error);
      setCandidates(response.data.map((candidate) => ({ orderId: candidate.orderId, code: candidate.code, statusLabel: sourceLabel })));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'The candidate list could not be loaded.');
      setCandidates([]);
    }
  };

  const run = async (resumeId?: string) => {
    setApplying(true);
    setProgress(null);
    try {
      const outcome = resumeId
        ? await resumeBulkOperation(operationType, resumeId, setProgress)
        : await runBulkOperation(operationType, setProgress, selection);
      setResult(outcome);
      setResumableId(null);
      if (outcome.updated.length > 0) {
        toast.success(
          `${outcome.updated.length} order${outcome.updated.length === 1 ? '' : 's'} ${target === 'CONFIRMED' ? 'confirmed' : 'dispatched'}.`,
        );
        router.refresh();
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'The sweep could not be completed.');
      setResumableId(storedBulkOperationId(operationType));
    } finally {
      setApplying(false);
    }
  };

  return (
    <>
      <span className="flex items-center gap-1.5">
        <Button type="button" size="sm" variant="success" className="h-8 gap-1.5 px-2.5 text-xs" onClick={() => { setResult(null); setProgress(null); setOpen(true); void loadCandidates(); }}>
          {icon} {buttonLabel} <span className="tabular-nums">({count})</span>
        </Button>
        {resumableId ? (
          <Button type="button" size="sm" variant="outline" className="h-8 px-2.5 text-xs" onClick={() => { setResult(null); setProgress(null); setOpen(true); void run(resumableId); }}>
            Resume
          </Button>
        ) : null}
      </span>

      <ResponsiveDialog
        mobileDefaultHeight={0.62}
        open={open}
        onOpenChange={(next) => {
          if (applying) return;
          setOpen(next);
          if (!next) setResult(null);
        }}
        mobilePresentation="dialog"
        title={result ? 'Sweep finished' : buttonLabel}
        description={result ? undefined : intro}
        maxWidth="max-w-xl"
        footer={
          result ? (
            <Button type="button" onClick={() => { setOpen(false); setResult(null); }}>Close</Button>
          ) : (
            <>
              <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={applying}>
                Cancel
              </Button>
              <Button type="button" onClick={() => void run()} loading={applying} disabled={applying || candidates === null || selectedCount === 0}>
                {applying ? 'Working…' : applyLabel(selectedCount)}
              </Button>
            </>
          )
        }
      >
        {result ? (
          <div className="space-y-3 text-sm">
            <p className="flex items-center gap-2 font-medium text-success">{result.updated.length} updated</p>
            {result.failed.length > 0 ? (
              <div className="space-y-1">
                <p className="font-medium text-destructive">{result.failed.length} could not be updated</p>
                <ul className="max-h-48 space-y-1 overflow-y-auto rounded-md border p-2 text-xs">
                  {result.failed.map((entry) => (
                    <li key={entry.orderId} className="flex gap-2">
                      <span className="shrink-0 font-mono">{entry.code}</span>
                      <span className="text-muted-foreground">{entry.reason}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            {result.unknown?.length ? (
              <div className="space-y-1">
                <p className="font-medium text-warning">{result.unknown.length} need reconciliation</p>
                <ul className="max-h-32 space-y-1 overflow-y-auto rounded-md border p-2 text-xs">
                  {result.unknown.map((entry) => (
                    <li key={entry.orderId} className="flex gap-2">
                      <span className="shrink-0 font-mono">{entry.code}</span>
                      <span className="text-muted-foreground">{entry.reason}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            {result.skipped.length > 0 ? (
              <div className="space-y-1">
                <p className="font-medium text-muted-foreground">{result.skipped.length} skipped (status changed while running)</p>
                <ul className="max-h-32 space-y-1 overflow-y-auto rounded-md border p-2 text-xs">
                  {result.skipped.map((entry) => (
                    <li key={entry.orderId} className="flex gap-2">
                      <span className="shrink-0 font-mono">{entry.code}</span>
                      <span className="text-muted-foreground">{entry.reason}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        ) : (
          <div className="space-y-3">
            <p className="text-sm text-foreground">
              Review the orders below — uncheck any you want to leave out. The server re-checks every selected order when the sweep starts.
            </p>
            {candidates === null ? (
              <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
                <Loader2 className="size-4 animate-spin" /> Loading orders…
              </p>
            ) : (
              <BulkCandidatePreview
                candidates={candidates}
                disabled={applying}
                onSelectionChange={(nextSelection, nextCount) => {
                  setSelection(nextSelection);
                  setSelectedCount(nextCount);
                }}
              />
            )}
            <ul className="space-y-1.5 rounded-md border p-2.5 text-xs text-muted-foreground">
              {bullets.map((bullet) => (
                <li key={bullet}>• {bullet}</li>
              ))}
              <li>• Orders that cannot be changed are left untouched and listed afterwards — the rest still go ahead.</li>
            </ul>
            {applying ? (
              <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <Loader2 className="size-3.5 animate-spin" /> {progress ? `Processing in batches — ${progress.candidateCount - progress.remainingCount} of ${progress.candidateCount} settled. Keep this open.` : 'Processing — keep this open.'}
              </p>
            ) : null}
          </div>
        )}
      </ResponsiveDialog>
    </>
  );
}

/** Status-wide sweep: confirm every in-scope Pending order through the normal stock-checked workflow. */
export function MarkAllConfirmed({ count }: { count: number }) {
  return (
    <StatusSweepButton
      count={count}
      target="CONFIRMED"
      sourceLabel="Pending"
      buttonLabel="Mark all as confirmed"
      applyLabel={(n) => `Confirm ${n} order${n === 1 ? '' : 's'}`}
      intro="Every Pending order in your store scope is confirmed through the normal stock-checked workflow."
      bullets={[
        'Applies to all Pending orders in your stores — not just this page, and regardless of the current search or other list filters.',
      ]}
      icon={<CheckCheck className="size-3.5 sm:size-4" />}
    />
  );
}

/** Status-wide sweep: dispatch every in-scope Packaged order (Packaged only — Ready orders keep the individual workflow). */
export function MarkAllDispatched({ count }: { count: number }) {
  return (
    <StatusSweepButton
      count={count}
      target="DISPATCHED"
      sourceLabel="Packaged"
      buttonLabel="Mark all as dispatched"
      applyLabel={(n) => `Dispatch ${n} order${n === 1 ? '' : 's'}`}
      intro="Packaged orders already left their racks at Ready Parcel confirmation, so dispatching them here creates no duplicate rack-out work and moves no rack stock again. Ready-to-dispatch orders are not included — dispatch those one by one so the packaging step is never bypassed."
      bullets={[
        'Applies to all Packaged orders in your stores — not just this page, and regardless of the current search or other list filters.',
      ]}
      icon={<PackageCheck className="size-3.5 sm:size-4" />}
    />
  );
}
