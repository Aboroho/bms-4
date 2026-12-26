'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Loader2, Truck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { getStatusWideCandidatesAction } from '@/features/orders/server/actions';
import { BulkCandidatePreview, type BulkCandidatePreviewItem } from '@/features/orders/ui/components//bulk-candidate-preview';
import { resumeBulkOperation, runBulkOperation, storedBulkOperationId, type BulkSelection } from '@/features/orders/ui/hooks/use-bulk-operation';
import type { StatusWideResult } from '@/features/orders/application/commands/order-bulk';
import type { BulkOperationSummary } from '@/features/orders/application/commands/order-bulk';

/**
 * "Send all to courier" — the durable status-wide sweep.
 *
 * Starting the sweep creates a server-side operation with a frozen
 * candidate snapshot and the resolved selected-store scope; the dialog then
 * drives bounded processing chunks until the persisted counts complete.
 * Booking always uses the provider's bulk endpoint (including a one-order
 * batch), each parcel result is matched back by invoice, and only verified
 * successful parcels move to Ready to Dispatch. Uncertain outcomes are
 * reported as needing reconciliation — never as successes, and never
 * silently retried. The count shown is the server's status-wide total.
 */
export function SendAllToCourier({ count }: { count: number }) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [pending, setPending] = React.useState(false);
  const [progress, setProgress] = React.useState<BulkOperationSummary | null>(null);
  const [result, setResult] = React.useState<StatusWideResult | null>(null);
  const [resumableId, setResumableId] = React.useState<string | null>(null);
  const [candidates, setCandidates] = React.useState<BulkCandidatePreviewItem[] | null>(null);
  const [selection, setSelection] = React.useState<BulkSelection>({ mode: 'all', deselectedOrderIds: [] });
  const [selectedCount, setSelectedCount] = React.useState(0);

  React.useEffect(() => {
    setResumableId(storedBulkOperationId('COURIER_ALL'));
  }, []);

  if (count === 0 && !resumableId) return null;

  const finish = (outcome: StatusWideResult) => {
    setResult(outcome);
    setResumableId(null);
    if (outcome.updated.length > 0) {
      toast.success(`${outcome.updated.length} order${outcome.updated.length === 1 ? '' : 's'} booked and Ready to Dispatch.`);
      router.refresh();
    }
    if (outcome.unknown.length > 0) {
      toast.warning(`${outcome.unknown.length} booking outcome${outcome.unknown.length === 1 ? '' : 's'} need reconciliation before any retry.`);
    } else if (outcome.updated.length === 0 && outcome.failed.length > 0) {
      toast.error('None of the confirmed orders could be booked. See the reasons.');
    }
  };

  const loadCandidates = async () => {
    setCandidates(null);
    setSelection({ mode: 'all', deselectedOrderIds: [] });
    setSelectedCount(0);
    try {
      const response = await getStatusWideCandidatesAction({ type: 'COURIER_ALL' });
      if (!response.ok) throw new Error(response.error);
      setCandidates(response.data.map((candidate) => ({ orderId: candidate.orderId, code: candidate.code, statusLabel: 'Confirmed' })));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'The candidate list could not be loaded.');
      setCandidates([]);
    }
  };

  const run = async (resumeId?: string) => {
    setPending(true);
    setProgress(null);
    try {
      const outcome = resumeId
        ? await resumeBulkOperation('COURIER_ALL', resumeId, setProgress)
        : await runBulkOperation('COURIER_ALL', setProgress, selection);
      finish(outcome);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Booking could not be completed.');
      setResumableId(storedBulkOperationId('COURIER_ALL'));
    } finally {
      setPending(false);
    }
  };

  const settled = (result?.updated.length ?? 0) + (result?.failed.length ?? 0) + (result?.skipped.length ?? 0) + (result?.unknown.length ?? 0);

  return (
    <>
      <div className="flex items-center gap-1.5">
        <Button type="button" size="sm" variant="success" className="h-8 gap-1.5 px-2.5 text-xs" onClick={() => { setOpen(true); setResult(null); setProgress(null); void loadCandidates(); }}>
          <Truck className="size-3.5 sm:size-4" /> Send all to courier ({count})
        </Button>
        {resumableId ? (
          <Button type="button" size="sm" variant="outline" className="h-8 px-2.5 text-xs" onClick={() => { setOpen(true); setResult(null); void run(resumableId); }}>
            Resume unfinished send
          </Button>
        ) : null}
      </div>

      <ResponsiveDialog
        mobileDefaultHeight={0.65}
        open={open}
        onOpenChange={(next) => {
          if (pending) return;
          setOpen(next);
          if (!next) setResult(null);
        }}
        mobilePresentation="dialog"
        title={result ? 'Booking finished' : `Send ${count} confirmed order${count === 1 ? '' : 's'} to the courier?`}
        description={result ? undefined : 'Each order is booked with its default courier through the bulk-booking endpoint and moves to Ready to Dispatch only when the courier confirms that parcel. Failed parcels stay Confirmed; uncertain outcomes are listed for reconciliation and are never re-sent automatically.'}
        maxWidth="max-w-xl"
        footer={
          result ? (
            <Button type="button" onClick={() => { setOpen(false); setResult(null); }}>Close</Button>
          ) : (
            <>
              <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={pending}>Cancel</Button>
              <Button type="button" onClick={() => void run()} loading={pending} disabled={pending || candidates === null || selectedCount === 0}>
                {pending ? 'Booking…' : `Book ${selectedCount} order${selectedCount === 1 ? '' : 's'}`}
              </Button>
            </>
          )
        }
      >
        {result ? (
          <div className="space-y-3 text-sm">
            <p className="text-muted-foreground">
              {settled} submitted · <span className="font-medium text-success">{result.updated.length} booked</span>
              {result.failed.length > 0 ? <> · <span className="font-medium text-destructive">{result.failed.length} failed</span></> : null}
              {result.unknown.length > 0 ? <> · <span className="font-medium text-warning">{result.unknown.length} need reconciliation</span></> : null}
              {result.skipped.length > 0 ? <> · {result.skipped.length} skipped</> : null}
            </p>
            {result.unknown.length > 0 ? (
              <div className="space-y-1">
                <p className="font-medium text-warning">Outcome unknown — reconcile before retrying (do not book again yet)</p>
                <ul className="max-h-48 space-y-1 overflow-y-auto rounded-md border p-2 text-xs">
                  {result.unknown.map((entry) => (
                    <li key={entry.orderId} className="flex gap-2">
                      <span className="shrink-0 font-mono">{entry.code}</span>
                      <span className="text-muted-foreground">{entry.reason}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            {result.failed.length > 0 ? (
              <div className="space-y-1">
                <p className="font-medium text-destructive">Could not be booked (still Confirmed — safe to fix and retry)</p>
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
            {result.skipped.length > 0 ? (
              <div className="space-y-1">
                <p className="font-medium text-muted-foreground">Skipped (no longer eligible while running)</p>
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
              Review the confirmed orders below — uncheck any you want to leave Confirmed for now. The server re-checks every selected order when booking starts.
            </p>
            {candidates === null ? (
              <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
                <Loader2 className="size-4 animate-spin" /> Loading orders…
              </p>
            ) : (
              <BulkCandidatePreview
                candidates={candidates}
                disabled={pending}
                onSelectionChange={(nextSelection, nextCount) => {
                  setSelection(nextSelection);
                  setSelectedCount(nextCount);
                }}
              />
            )}
            <ul className="space-y-1.5 rounded-md border p-2.5 text-xs text-muted-foreground">
              <li>• Only orders already Confirmed and without a parcel are included — across all pages, regardless of the current search or other list filters.</li>
              <li>• Your selected store applies — nothing from another branch is touched.</li>
              <li>• Each parcel collects the amount still owed, after any advance.</li>
              <li>• Progress is saved as it goes: if this page closes mid-send, reopen it and resume.</li>
            </ul>
            {pending ? (
              <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <Loader2 className="size-3.5 animate-spin" />
                {progress
                  ? `Booking parcels with the courier — ${progress.candidateCount - progress.remainingCount} of ${progress.candidateCount} settled. Keep this open.`
                  : 'Booking parcels with the courier — keep this open.'}
              </p>
            ) : null}
          </div>
        )}
      </ResponsiveDialog>
    </>
  );
}
