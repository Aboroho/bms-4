'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { CheckCircle2, Clock3, Loader2, PackageCheck, PackageOpen, ShieldAlert, SkipForward, XCircle } from 'lucide-react';
import { toast } from 'sonner';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { generateIdempotencyKey } from '@/lib/utils';
import type { ActionResult } from '@/lib/errors';
import type { ReadyParcelEntryView, ReadyParcelPageData } from '@/features/inventory/domain/ready-parcel.types';
import { confirmReadyParcelBatchAction, discardReadyParcelBatchAction, navigateReadyParcelBatchAction, pauseReadyParcelBatchAction, refreshReadyParcelSuggestionAction, resetReadyParcelAllocationAction, resumeReadyParcelBatchAction, setReadyParcelDecisionAction, skipReadyParcelOrderAction, startReadyParcelBatchAction } from '@/features/inventory/server/ready-parcel.actions';
import { BatchHistory, BatchStatus, batchHref } from '@/features/inventory/ui/components/ready-parcel-shared';
import { BatchWorkspace } from '@/features/inventory/ui/components/batch-workspace';
import { can } from '@/lib/auth/authorize';

/** Ready-parcel rack workflow: pick, pack, confirm batches. */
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
  const [workspaceOpen, setWorkspaceOpen] = React.useState(Boolean(data.workspace));

  const workspace = data.workspace;
  const batch = workspace?.batch;
  const workspaceId = workspace?.batch.id;
  const hasWorkspace = Boolean(workspace);
  React.useEffect(() => {
    setWorkspaceOpen(hasWorkspace);
  }, [workspaceId, hasWorkspace]);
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

  const handleWorkspaceOpenChange = (nextOpen: boolean) => {
    setWorkspaceOpen(nextOpen);
    if (!nextOpen) {
      router.replace(`/inventory/racks/ready-parcel?store=${encodeURIComponent(storeId)}`, { scroll: false });
    }
  };

  const openWorkspace = () => {
    if (!workspace) return;
    setWorkspaceOpen(true);
    router.replace(batchHref(storeId, workspace.batch.id), { scroll: false });
  };

  const startBatch = () => invoke(startReadyParcelBatchAction, {
    storeId,
    idempotencyKey: generateIdempotencyKey(),
  }, 'Ready Parcel batch started.', (result) => {
    setWorkspaceOpen(true);
    router.replace(`/inventory/racks/ready-parcel?store=${encodeURIComponent(storeId)}&batch=${encodeURIComponent(result.batchId)}`, { scroll: false });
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
    }, decision === 'PACKAGED' ? 'Package decision saved.' : 'Package decision unchecked.');
  };

  const skip = () => {
    if (!batch || !currentBatchInput || !skipTarget || !canUpdate || !isActive) return;
    invoke(skipReadyParcelOrderAction, {
      ...currentBatchInput,
      entryId: skipTarget.id,
      expectedEntryVersion: skipTarget.version,
      expectedSequence: skipTarget.sequence,
      confirmation: 'SKIP',
    }, 'Order skipped. It remains Ready to dispatch.', () => setSkipTarget(null));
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
    }, 'Frozen rack allocation released and recalculated.');
  };

  const pauseBatch = () => {
    if (!batch || !currentBatchInput || !canUpdate || !isActive) return;
    invoke(pauseReadyParcelBatchAction, currentBatchInput, 'Batch paused. Your saved decisions and suggestions are unchanged.');
  };

  const resumeBatch = () => {
    if (!batch || !currentBatchInput || !canUpdate || (!isPaused && !isActive)) return;
    invoke(resumeReadyParcelBatchAction, currentBatchInput, 'Batch resumed.');
  };

  const confirmBatch = () => {
    if (!batch || !currentBatchInput || !canConfirmNow) return;
    invoke(confirmReadyParcelBatchAction, currentBatchInput, 'Physical rack-out confirmed. Orders remain Packaged until courier dispatch.', () => setConfirmOpen(false));
  };

  const discardBatch = () => {
    if (!batch || !currentBatchInput || !canDiscard || !isPaused && !isActive || discardText.trim() !== 'DISCARD') return;
    invoke(discardReadyParcelBatchAction, { ...currentBatchInput, confirmation: 'DISCARD' }, 'Batch discarded. No inventory movements were applied.', () => {
      setDiscardOpen(false);
      setDiscardText('');
      router.replace(`/inventory/racks/ready-parcel?store=${encodeURIComponent(storeId)}`);
    });
  };

  const canMutateCurrent = Boolean(canUpdate && isActive && currentEntry);
  const eligibleForStart = data.eligibleOrderCount;

  return (
    <div className="space-y-4">
      {actionError ? (
        <Alert variant="destructive" role="alert">
          <ShieldAlert className="size-4" />
          <AlertTitle>{actionErrorCode === 'CONFLICT' || actionErrorCode === 'VERSION_CONFLICT' ? 'Conflict — saved batch changed' : 'Could not save this action'}</AlertTitle>
          <AlertDescription>{actionError} Refresh the batch and retry if the saved version changed.</AlertDescription>
        </Alert>
      ) : null}
      {pending ? <div className="flex min-h-10 items-center gap-2 rounded-lg border bg-muted/40 px-3 text-sm text-muted-foreground" role="status" aria-live="polite"><Loader2 className="size-4 animate-spin" /> Saving Ready Parcel changes…</div> : null}

      {data.activeBatch && batch?.id !== data.activeBatch.id ? (
        <Alert>
          <Clock3 className="size-4" />
          <AlertTitle>Unfinished batch must be resolved first</AlertTitle>
          <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
            <span>{data.activeBatch.status === 'PAUSED' ? 'A paused batch is ready to resume.' : 'A batch is already in progress for this store.'} Start another only after confirming or discarding it.</span>
            <Link className="font-medium text-primary underline-offset-4 hover:underline" href={batchHref(storeId, data.activeBatch.id)}>Open batch</Link>
          </AlertDescription>
        </Alert>
      ) : null}

      {!data.activeBatch && canStart ? (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2"><PackageCheck className="size-5" /> Start a Ready Parcel batch</CardTitle>
            <CardDescription>
              Capture the current ordered membership of this store’s Ready-to-dispatch orders. The batch can be paused, resumed, or explicitly discarded.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-sm text-muted-foreground">{eligibleForStart} eligible order{eligibleForStart === 1 ? '' : 's'} in {data.store.name}.</p>
            <Button className="min-h-11" onClick={startBatch} disabled={pending || eligibleForStart === 0}>
              {pending ? <Loader2 className="size-4 animate-spin" /> : <PackageCheck className="size-4" />}
              Start batch
            </Button>
          </CardContent>
        </Card>
      ) : null}
      {!canStart && !data.activeBatch && eligibleForStart > 0 ? (
        <p className="text-sm text-muted-foreground">You can view Ready Parcel batches, but do not have permission to start one.</p>
      ) : null}
      {!data.activeBatch && eligibleForStart === 0 ? (
        <Card><CardContent className="flex items-center gap-3 p-5"><PackageOpen className="size-6 text-muted-foreground" /><div><h2 className="font-semibold">No eligible orders right now</h2><p className="text-sm text-muted-foreground">Ready-to-dispatch orders in this selected store will appear when available.</p></div></CardContent></Card>
      ) : null}

      {workspace ? (
        <>
          {!workspaceOpen ? (
            <Card>
              <CardHeader className="gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="space-y-1">
                  <CardTitle className="flex flex-wrap items-center gap-2">Ready Parcel batch {workspace.batch.id.slice(-8)} <BatchStatus status={workspace.batch.status} /></CardTitle>
                  <CardDescription>
                    {workspace.batch.storeName} · {workspace.batch.packagedCount} packaged · {workspace.batch.skippedCount} skipped · {workspace.batch.unprocessedCount} unprocessed
                  </CardDescription>
                </div>
                <Button type="button" className="min-h-11 shrink-0" onClick={openWorkspace}>
                  {workspace.batch.status === 'COMPLETED' || workspace.batch.status === 'DISCARDED' ? 'View batch' : 'Continue batch'}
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

      {data.history.length > 0 ? <BatchHistory storeId={storeId} rows={data.history} currentId={workspace?.batch.id ?? null} /> : null}

      <AlertDialog open={Boolean(skipTarget)} onOpenChange={(open) => { if (!open) setSkipTarget(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Skip this order?</AlertDialogTitle>
            <AlertDialogDescription>
              {skipTarget ? `${skipTarget.order.code} will have no physical rack-out or inventory-ledger movement and will remain Ready to dispatch. This decision is saved, then the wizard advances to the next parcel or final overview.` : 'This order will remain Ready to dispatch.'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>Keep processing</AlertDialogCancel>
            <AlertDialogAction disabled={pending || !canUpdate || !isActive} onClick={(event) => { event.preventDefault(); skip(); }}>
              {pending ? <Loader2 className="size-4 animate-spin" /> : <SkipForward className="size-4" />} Confirm skip
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Confirm physical rack-out?</AlertDialogTitle>
            <AlertDialogDescription>
              This applies every frozen rack allocation atomically and marks the selected orders Packaged. It reduces physical rack quantities only: inventory remains Booked until courier dispatch posts the ledger movement. It does not dispatch or book courier parcels. Any conflict rolls back the entire batch.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>Review batch</AlertDialogCancel>
            <AlertDialogAction disabled={pending || !canConfirmNow} onClick={(event) => { event.preventDefault(); confirmBatch(); }}>
              {pending ? <Loader2 className="size-4 animate-spin" /> : <CheckCircle2 className="size-4" />} Confirm physical rack-out
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={discardOpen} onOpenChange={(open) => { setDiscardOpen(open); if (!open) setDiscardText(''); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Discard this unfinished batch?</AlertDialogTitle>
            <AlertDialogDescription>
              Discarding records who did it and permanently releases the store for a new batch. It does not change orders or inventory. Type <strong>DISCARD</strong> to continue.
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
