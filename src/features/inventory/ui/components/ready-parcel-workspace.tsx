'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AlertTriangle, CheckCircle2, Clock3, Loader2, PackageCheck, PackageOpen, ShieldAlert, SkipForward, XCircle } from 'lucide-react';
import { toast } from 'sonner';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { generateIdempotencyKey } from '@/lib/utils';
import type { ActionResult } from '@/lib/errors';
import type { ReadyParcelBatchSummary, ReadyParcelEntryView, ReadyParcelPageData } from '@/features/inventory/domain/ready-parcel.types';
import { confirmReadyParcelBatchAction, discardReadyParcelBatchAction, loadReadyParcelHistoryAction, navigateReadyParcelBatchAction, pauseReadyParcelBatchAction, refreshReadyParcelSuggestionAction, resetReadyParcelAllocationAction, resumeReadyParcelBatchAction, setReadyParcelDecisionAction, skipReadyParcelOrderAction, startReadyParcelBatchAction } from '@/features/inventory/server/ready-parcel.actions';
import { BatchHistory, BatchStatus, batchHref } from '@/features/inventory/ui/components/ready-parcel-shared';
import { BatchWorkspace } from '@/features/inventory/ui/components/batch-workspace';

/**
 * Ready Parcel: start, work through and confirm a parcel batch.
 *
 * Two behaviours are worth calling out.
 *
 * 1. **Unfinished-batch recovery.** An unfinished batch is always the resolved
 *    workspace, so opening this page opens it. Closing any batch — active or
 *    historical — returns to the unfinished batch and reopens it; completed and
 *    discarded batches can never take its place.
 * 2. **Lazy history.** Historical batches are not part of this page's data at
 *    all. They are fetched by the dedicated `loadReadyParcelHistoryAction`
 *    only when the user presses "Batch history".
 */
export function ReadyParcelWorkspace({
  storeId,
  data,
  canStart,
  canUpdate,
  canConfirm,
  canDiscard,
}: {
  storeId: string;
  data: ReadyParcelPageData;
  canStart: boolean;
  canUpdate: boolean;
  canConfirm: boolean;
  canDiscard: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  const [actionError, setActionError] = React.useState<string | null>(null);
  const [actionErrorCode, setActionErrorCode] = React.useState<string | null>(null);
  const [skipTarget, setSkipTarget] = React.useState<ReadyParcelEntryView | null>(null);
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  const [discardOpen, setDiscardOpen] = React.useState(false);
  const [discardText, setDiscardText] = React.useState('');

  const workspace = data.workspace;
  const batch = workspace?.batch;
  const workspaceId = workspace?.batch.id;
  const hasWorkspace = Boolean(workspace);
  /*
   * The workspace opens itself whenever there is a batch to show, and the
   * effect below re-opens it whenever the resolved batch changes — including
   * after the user closes a historical snapshot and the page falls back to the
   * unfinished one.
   */
  const [workspaceOpen, setWorkspaceOpen] = React.useState(hasWorkspace);
  React.useEffect(() => {
    if (workspaceId) setWorkspaceOpen(true);
    else setWorkspaceOpen(false);
  }, [workspaceId]);

  const entries = workspace?.entries ?? [];
  const currentEntry = batch ? entries.find((entry) => entry.sequence === batch.currentSequence) : undefined;
  const isActive = batch?.status === 'IN_PROGRESS';
  const isPaused = batch?.status === 'PAUSED';
  const isReadOnly = Boolean(batch && (batch.status === 'COMPLETED' || batch.status === 'DISCARDED'));
  const hasUnprocessed = (batch?.unprocessedCount ?? 0) > 0;
  const packageConflicts = entries.filter((entry) => entry.decision === 'PACKAGED' && entry.conflicts.length > 0);
  const canConfirmNow = Boolean(isActive && !hasUnprocessed && packageConflicts.length === 0 && canConfirm);

  const invoke = <T,>(
    action: (input: unknown) => Promise<ActionResult<T>>,
    input: unknown,
    successMessage: string,
    onSuccess?: (data: T) => void,
  ) => {
    setActionError(null);
    setActionErrorCode(null);
    startTransition(async () => {
      const result = await action(input);
      if (!result.ok) {
        setActionError(result.error);
        setActionErrorCode(result.code ?? null);
        toast.error(result.error);
        if (result.code === 'CONFLICT' || result.code === 'VERSION_CONFLICT' || result.code === 'NOT_FOUND') router.refresh();
        return;
      }
      setActionError(null);
      setActionErrorCode(null);
      toast.success(successMessage);
      onSuccess?.(result.data);
      router.refresh();
    });
  };

  const currentBatchInput = batch ? {
    storeId,
    batchId: batch.id,
    expectedBatchVersion: batch.version,
    idempotencyKey: generateIdempotencyKey(),
  } : null;

  /*
   * Closing always lands back on the unfinished batch when one exists: the
   * `?batch=` parameter is dropped, the server resolves the unfinished batch as
   * the workspace, and the effect above reopens it. With no unfinished batch
   * the workspace simply closes.
   */
  const handleWorkspaceOpenChange = (nextOpen: boolean) => {
    if (nextOpen) {
      setWorkspaceOpen(true);
      return;
    }
    if (data.activeBatch) {
      router.replace(batchHref(storeId, data.activeBatch.id), { scroll: false });
      setWorkspaceOpen(true);
      return;
    }
    setWorkspaceOpen(false);
    router.replace(`/inventory/racks/ready-parcel?store=${encodeURIComponent(storeId)}`, { scroll: false });
  };

  const openWorkspace = () => {
    if (!workspace) return;
    setWorkspaceOpen(true);
    router.replace(batchHref(storeId, workspace.batch.id), { scroll: false });
  };

  const loadHistory = React.useCallback(async (): Promise<
    { ok: true; batches: ReadyParcelBatchSummary[] } | { ok: false; error: string }
  > => {
    const result = await loadReadyParcelHistoryAction({ storeId });
    if (!result.ok) return { ok: false, error: result.error };
    return { ok: true, batches: result.data.batches };
  }, [storeId]);

  const startBatch = () => invoke(startReadyParcelBatchAction, {
    storeId,
    idempotencyKey: generateIdempotencyKey(),
  }, 'Ready Parcel batch started.', (result) => {
    setWorkspaceOpen(true);
    router.replace(batchHref(storeId, result.batchId), { scroll: false });
  });

  const navigate = (sequence: number) => {
    if (!batch || !currentBatchInput || !canUpdate || !isActive) return;
    invoke(navigateReadyParcelBatchAction, { ...currentBatchInput, sequence }, `Opened parcel ${sequence}.`);
  };

  const saveDecision = (entry: ReadyParcelEntryView, decision: 'PACKAGED' | 'UNPROCESSED') => {
    if (!batch || !currentBatchInput || !canUpdate || !isActive) return;
    invoke(setReadyParcelDecisionAction, {
      ...currentBatchInput,
      entryId: entry.id,
      expectedEntryVersion: entry.version,
      decision,
    }, decision === 'PACKAGED' ? 'Packaging saved.' : 'Packaging decision removed.');
  };

  const skip = () => {
    if (!batch || !currentBatchInput || !skipTarget || !canUpdate || !isActive) return;
    invoke(skipReadyParcelOrderAction, {
      ...currentBatchInput,
      entryId: skipTarget.id,
      expectedEntryVersion: skipTarget.version,
      expectedSequence: skipTarget.sequence,
      confirmation: 'SKIP',
    }, 'Order skipped.', () => setSkipTarget(null));
  };

  const refreshSuggestion = (entry: ReadyParcelEntryView) => {
    if (!batch || !currentBatchInput || !canUpdate || !isActive) return;
    invoke(refreshReadyParcelSuggestionAction, {
      ...currentBatchInput,
      entryId: entry.id,
      expectedEntryVersion: entry.version,
    }, 'Rack suggestion refreshed.');
  };

  const resetAllocation = (entry: ReadyParcelEntryView) => {
    if (!batch || !currentBatchInput || !canUpdate || !isActive) return;
    invoke(resetReadyParcelAllocationAction, {
      ...currentBatchInput,
      entryId: entry.id,
      expectedEntryVersion: entry.version,
    }, 'Rack selection reset.');
  };

  const pauseBatch = () => {
    if (!batch || !currentBatchInput || !canUpdate || !isActive) return;
    invoke(pauseReadyParcelBatchAction, currentBatchInput, 'Batch paused.');
  };

  const resumeBatch = () => {
    if (!batch || !currentBatchInput || !canUpdate || (!isPaused && !isActive)) return;
    invoke(resumeReadyParcelBatchAction, currentBatchInput, 'Batch resumed.');
  };

  const confirmBatch = () => {
    if (!batch || !currentBatchInput || !canConfirmNow) return;
    invoke(confirmReadyParcelBatchAction, currentBatchInput, 'Rack-out confirmed.', () => setConfirmOpen(false));
  };

  const discardBatch = () => {
    if (!batch || !currentBatchInput || !canDiscard || !isPaused && !isActive || discardText.trim() !== 'DISCARD') return;
    invoke(discardReadyParcelBatchAction, { ...currentBatchInput, confirmation: 'DISCARD' }, 'Batch discarded. Nothing was moved.', () => {
      setDiscardOpen(false);
      setDiscardText('');
      router.replace(`/inventory/racks/ready-parcel?store=${encodeURIComponent(storeId)}`);
    });
  };

  const canMutateCurrent = Boolean(canUpdate && isActive && currentEntry);
  const eligibleForStart = data.eligibleOrderCount;
  const readiness = data.startReadiness;

  return (
    <div className="space-y-4">
      {actionError ? (
        <Alert variant="destructive" role="alert">
          <ShieldAlert className="size-4" />
          <AlertTitle>{actionErrorCode === 'CONFLICT' || actionErrorCode === 'VERSION_CONFLICT' ? 'This batch changed' : 'Could not save'}</AlertTitle>
          <AlertDescription>{actionError}</AlertDescription>
        </Alert>
      ) : null}
      {pending ? <div className="flex min-h-10 items-center gap-2 rounded-lg border bg-muted/40 px-3 text-sm text-muted-foreground" role="status" aria-live="polite"><Loader2 className="size-4 animate-spin" /> Saving…</div> : null}

      {data.activeBatch && batch?.id !== data.activeBatch.id ? (
        <Alert>
          <Clock3 className="size-4" />
          <AlertTitle>You have an unfinished batch</AlertTitle>
          <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
            <span>Finish or discard it before starting another.</span>
            <Link className="font-medium text-primary underline-offset-4 hover:underline" href={batchHref(storeId, data.activeBatch.id)}>Open batch</Link>
          </AlertDescription>
        </Alert>
      ) : null}

      {!data.activeBatch && canStart ? (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2"><PackageCheck className="size-5" /> Start a batch</CardTitle>
            <CardDescription>{eligibleForStart} order{eligibleForStart === 1 ? '' : 's'} ready to dispatch in {data.store.name}.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {readiness.blocked ? <PendingRackWorkWarning readiness={readiness} /> : null}
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-end">
              <Button className="min-h-11" onClick={startBatch} disabled={pending || eligibleForStart === 0 || readiness.blocked}>
                {pending ? <Loader2 className="size-4 animate-spin" /> : <PackageCheck className="size-4" />}
                Start batch
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : null}
      {!canStart && !data.activeBatch && eligibleForStart > 0 ? (
        <p className="text-sm text-muted-foreground">You do not have permission to start a batch.</p>
      ) : null}
      {!data.activeBatch && eligibleForStart === 0 ? (
        <Card><CardContent className="flex items-center gap-3 p-5"><PackageOpen className="size-6 text-muted-foreground" /><div><h2 className="font-semibold">No orders ready to dispatch</h2><p className="text-sm text-muted-foreground">Orders appear here once they are ready to dispatch.</p></div></CardContent></Card>
      ) : null}

      {workspace ? (
        <>
          {!workspaceOpen ? (
            <Card>
              <CardHeader className="gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="space-y-1">
                  <CardTitle className="flex flex-wrap items-center gap-2">Batch {workspace.batch.id.slice(-8)} <BatchStatus status={workspace.batch.status} /></CardTitle>
                  <CardDescription>
                    {workspace.batch.storeName} · {workspace.batch.packagedCount} packaged · {workspace.batch.skippedCount} skipped · {workspace.batch.unprocessedCount} unprocessed
                  </CardDescription>
                </div>
                <Button type="button" className="min-h-11 shrink-0" onClick={openWorkspace}>
                  {isReadOnly ? 'View batch' : 'Continue batch'}
                </Button>
              </CardHeader>
            </Card>
          ) : null}
          <BatchWorkspace
            open={workspaceOpen}
            onOpenChange={handleWorkspaceOpenChange}
            workspace={workspace}
            currentEntry={currentEntry}
            entries={entries}
            isActive={isActive}
            isPaused={isPaused}
            isReadOnly={isReadOnly}
            canUpdate={canUpdate}
            canConfirm={canConfirm}
            canDiscard={canDiscard}
            canMutateCurrent={canMutateCurrent}
            canConfirmNow={canConfirmNow}
            hasUnprocessed={hasUnprocessed}
            pending={pending}
            navigate={navigate}
            saveDecision={saveDecision}
            requestSkip={(entry) => setSkipTarget(entry)}
            refreshSuggestion={refreshSuggestion}
            resetAllocation={resetAllocation}
            resumeBatch={resumeBatch}
            pauseBatch={pauseBatch}
            openConfirm={() => setConfirmOpen(true)}
            openDiscard={() => { setDiscardText(''); setDiscardOpen(true); }}
          />
        </>
      ) : null}

      <BatchHistory storeId={storeId} currentId={workspace?.batch.id ?? null} load={loadHistory} />

      <AlertDialog open={Boolean(skipTarget)} onOpenChange={(open) => { if (!open) setSkipTarget(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Skip this order?</AlertDialogTitle>
            <AlertDialogDescription>
              {skipTarget ? `${skipTarget.order.code} stays ready to dispatch. Nothing is taken out of a rack.` : ''}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>Keep processing</AlertDialogCancel>
            <AlertDialogAction disabled={pending || !canUpdate || !isActive} onClick={(event) => { event.preventDefault(); skip(); }}>
              {pending ? <Loader2 className="size-4 animate-spin" /> : <SkipForward className="size-4" />} Skip order
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Confirm rack-out?</AlertDialogTitle>
            <AlertDialogDescription>
              Stock is taken out of its racks and the packaged orders are marked as packed. Courier dispatch stays separate. If anything conflicts, the whole batch rolls back.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>Review batch</AlertDialogCancel>
            <AlertDialogAction disabled={pending || !canConfirmNow} onClick={(event) => { event.preventDefault(); confirmBatch(); }}>
              {pending ? <Loader2 className="size-4 animate-spin" /> : <CheckCircle2 className="size-4" />} Confirm rack-out
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={discardOpen} onOpenChange={(open) => { setDiscardOpen(open); if (!open) setDiscardText(''); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Discard this batch?</AlertDialogTitle>
            <AlertDialogDescription>
              Nothing is moved and the orders stay as they are. Type <strong>DISCARD</strong> to confirm.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <Input autoComplete="off" aria-label="Type DISCARD to confirm" value={discardText} onChange={(event) => setDiscardText(event.target.value)} placeholder="Type DISCARD" className="min-h-11" disabled={pending} />
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>Keep batch</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              disabled={pending || discardText.trim() !== 'DISCARD' || !canDiscard || !batch || (!isActive && !isPaused)}
              onClick={(event) => { event.preventDefault(); discardBatch(); }}
            >
              {pending ? <Loader2 className="size-4 animate-spin" /> : <XCircle className="size-4" />} Discard batch
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/**
 * Shown *before* the batch is started when products in the eligible orders
 * still have rack work outstanding. Products are named with their SKU — never a
 * database ID — and rack-in and rack-out are reported separately, each linking
 * straight to the Pending Rack Assign page filtered to that SKU.
 */
export function PendingRackWorkWarning({ readiness }: { readiness: ReadyParcelPageData['startReadiness'] }) {
  return (
    <Alert variant="destructive" data-testid="pending-rack-work-warning">
      <AlertTriangle className="size-4" />
      <AlertTitle>Finish pending rack work first</AlertTitle>
      <AlertDescription className="space-y-3">
        <p>These products still have rack work outstanding, so this batch cannot start.</p>
        <ul className="space-y-2">
          {readiness.blockers.map((blocker) => (
            <li key={blocker.stockItemId} className="space-y-1">
              <p className="font-medium text-foreground">{blocker.productName} <span className="font-mono text-xs font-normal">{blocker.sku}</span></p>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                {blocker.pendingIn > 0 ? (
                  <Link
                    href={`/inventory/racks/pending?task=IN&q=${encodeURIComponent(blocker.sku)}`}
                    className="inline-flex items-center gap-1 rounded-md border border-destructive/40 px-2 py-1 font-medium hover:bg-destructive/10"
                  >
                    Rack-in pending <span className="tabular-nums">{blocker.pendingIn}</span>
                  </Link>
                ) : null}
                {blocker.pendingOut > 0 ? (
                  <Link
                    href={`/inventory/racks/pending?task=OUT&q=${encodeURIComponent(blocker.sku)}`}
                    className="inline-flex items-center gap-1 rounded-md border border-destructive/40 px-2 py-1 font-medium hover:bg-destructive/10"
                  >
                    Rack-out pending <span className="tabular-nums">{blocker.pendingOut}</span>
                  </Link>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
        <div className="flex flex-wrap gap-2">
          {readiness.pendingInHref ? (
            <Button asChild variant="outline" className="min-h-10"><Link href={readiness.pendingInHref}>Open pending rack-in</Link></Button>
          ) : null}
          {readiness.pendingOutHref ? (
            <Button asChild variant="outline" className="min-h-10"><Link href={readiness.pendingOutHref}>Open pending rack-out</Link></Button>
          ) : null}
        </div>
      </AlertDescription>
    </Alert>
  );
}
