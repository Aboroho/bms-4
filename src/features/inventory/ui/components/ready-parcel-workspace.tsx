'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  Clock3,
  History,
  Loader2,
  PackageCheck,
  PackageOpen,
  RefreshCw,
  ShieldAlert,
  SkipForward,
  X,
  XCircle,
} from 'lucide-react';
import { toast } from 'sonner';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { formatDateTime } from '@/lib/dates';
import { generateIdempotencyKey } from '@/lib/utils';
import type { ActionResult } from '@/lib/errors';
import type {
  ReadyParcelBatchSummary,
  ReadyParcelEntryView,
  ReadyParcelPageData,
  ReadyParcelWorkflowView,
} from '@/features/inventory/domain/ready-parcel.types';
import {
  confirmReadyParcelBatchAction,
  discardReadyParcelBatchAction,
  navigateReadyParcelBatchAction,
  pauseReadyParcelBatchAction,
  refreshReadyParcelSuggestionAction,
  resetReadyParcelAllocationAction,
  resumeReadyParcelBatchAction,
  setReadyParcelDecisionAction,
  skipReadyParcelOrderAction,
  startReadyParcelBatchAction,
} from '@/features/inventory/server/ready-parcel.actions';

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

function BatchWorkspace({
  open,
  onOpenChange,
  workspace,
  currentEntry,
  entries,
  isActive,
  isPaused,
  isReadOnly,
  canUpdate,
  canConfirm,
  canDiscard,
  canMutateCurrent,
  canConfirmNow,
  hasUnprocessed,
  pending,
  navigate,
  saveDecision,
  requestSkip,
  refreshSuggestion,
  resetAllocation,
  resumeBatch,
  pauseBatch,
  openConfirm,
  openDiscard,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspace: ReadyParcelWorkflowView;
  currentEntry: ReadyParcelEntryView | undefined;
  entries: ReadyParcelEntryView[];
  isActive: boolean;
  isPaused: boolean;
  isReadOnly: boolean;
  canUpdate: boolean;
  canConfirm: boolean;
  canDiscard: boolean;
  canMutateCurrent: boolean;
  canConfirmNow: boolean;
  hasUnprocessed: boolean;
  pending: boolean;
  navigate: (sequence: number) => void;
  saveDecision: (entry: ReadyParcelEntryView, decision: 'PACKAGED' | 'UNPROCESSED') => void;
  requestSkip: (entry: ReadyParcelEntryView) => void;
  refreshSuggestion: (entry: ReadyParcelEntryView) => void;
  resetAllocation: (entry: ReadyParcelEntryView) => void;
  resumeBatch: () => void;
  pauseBatch: () => void;
  openConfirm: () => void;
  openDiscard: () => void;
}) {
  const { batch } = workspace;
  const isCompleted = batch.status === 'COMPLETED';
  const isDiscarded = batch.status === 'DISCARDED';
  const isOverview = isReadOnly || !currentEntry;
  const sequence = currentEntry?.sequence ?? batch.currentSequence;
  const packageConflicts = packageConflictsForEntries(entries);
  const canTogglePackage = Boolean(
    currentEntry
      && canMutateCurrent
      && (currentEntry.decision === 'PACKAGED' || (currentEntry.decision === 'UNPROCESSED' && currentEntry.conflicts.length === 0)),
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        className="left-0 top-0 flex h-[100dvh] w-screen max-h-[100dvh] max-w-none translate-x-0 translate-y-0 flex-col gap-0 overflow-hidden rounded-none border-0 p-0 sm:left-[50%] sm:top-[50%] sm:h-[min(92dvh,900px)] sm:w-[calc(100vw-3rem)] sm:max-h-[calc(100dvh-3rem)] sm:max-w-6xl sm:translate-x-[-50%] sm:translate-y-[-50%] sm:rounded-2xl sm:border sm:p-0"
      >
        <div className="flex h-full min-h-0 flex-col">
          <DialogHeader className="flex shrink-0 flex-row items-start justify-between gap-3 border-b px-4 py-3 pr-4 pt-[max(0.75rem,env(safe-area-inset-top))] text-left sm:px-6 sm:py-4">
            <div className="min-w-0 space-y-1">
              <DialogTitle className="text-base sm:text-lg">
                {isOverview ? 'Ready Parcel · Batch overview' : 'Ready Parcel'}
              </DialogTitle>
              <DialogDescription className="truncate text-xs">
                {isOverview
                  ? `${batch.storeName} · ${entries.length} parcel${entries.length === 1 ? '' : 's'} · ${batch.id.slice(-8)}`
                  : `Parcel ${sequence} of ${entries.length} · ${currentEntry.order.code} · ${currentEntry.order.customerName}`}
              </DialogDescription>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <BatchStatus status={batch.status} />
              {isActive && canUpdate ? (
                <Button type="button" variant="ghost" className="min-h-10 px-2" aria-label="Pause batch" onClick={pauseBatch} disabled={pending}>
                  <Clock3 className="size-4" /> <span className="hidden sm:inline">Pause</span>
                </Button>
              ) : null}
              {isPaused && canUpdate ? (
                <Button type="button" variant="outline" className="min-h-10 px-2" aria-label="Resume batch" onClick={resumeBatch} disabled={pending}>
                  <Clock3 className="size-4" /> <span className="hidden sm:inline">Resume</span>
                </Button>
              ) : null}
              <DialogClose asChild>
                <Button type="button" variant="ghost" size="icon" aria-label="Close Ready Parcel workspace" className="size-10 shrink-0">
                  <X className="size-4" aria-hidden="true" />
                </Button>
              </DialogClose>
            </div>
          </DialogHeader>

          <main className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-4 sm:px-6 sm:py-5">
            {isOverview ? (
              <div className="mx-auto max-w-5xl space-y-4 pb-2">
                <BatchOverview
                  batch={batch}
                  entries={entries}
                  isActive={isActive}
                  isPaused={isPaused}
                  isReadOnly={isReadOnly}
                  isCompleted={isCompleted}
                  isDiscarded={isDiscarded}
                  canUpdate={canUpdate}
                  pending={pending}
                  navigate={navigate}
                />
                {isCompleted && batch.snapshot ? <CompletedSnapshot snapshot={batch.snapshot} /> : null}
              </div>
            ) : currentEntry ? (
              <div className="mx-auto max-w-4xl space-y-4 pb-2">
                {isPaused ? (
                  <Alert>
                    <Clock3 className="size-4" />
                    <AlertTitle>Batch paused</AlertTitle>
                    <AlertDescription>Saved decisions and rack suggestions are retained. Resume the batch to continue.</AlertDescription>
                  </Alert>
                ) : null}
                <ParcelCard
                  entry={currentEntry}
                  readOnly={isPaused || isReadOnly}
                  canUpdate={canUpdate}
                  canMutate={canMutateCurrent}
                  pending={pending}
                  refreshSuggestion={refreshSuggestion}
                  resetAllocation={resetAllocation}
                />
              </div>
            ) : null}
          </main>

          <div className="shrink-0 border-t bg-card px-3 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-6 sm:py-3">
            {isOverview ? (
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <p className="text-sm font-semibold">
                    {isReadOnly
                      ? isCompleted ? 'Completed snapshot' : 'Discarded batch'
                      : isPaused ? 'Batch is paused.'
                        : hasUnprocessed ? `${batch.unprocessedCount} unprocessed parcel(s) remain.`
                          : packageConflicts.length > 0 ? 'Resolve frozen-allocation conflicts before confirming.'
                            : 'All parcel decisions are saved.'}
                  </p>
                  <p className="mt-0.5 text-[11px] text-muted-foreground">
                    {isActive
                      ? 'Confirming changes physical rack quantities only; ledger stock stays Booked until courier dispatch.'
                      : isReadOnly ? 'Courier dispatch remains a separate action.' : 'Resume the batch to continue; no rack-out has been applied yet.'}
                  </p>
                </div>
                <div className="grid grid-cols-2 gap-2 sm:flex sm:shrink-0">
                  {!isReadOnly ? (
                    <Button
                      type="button"
                      variant="outline"
                      className="min-h-11"
                      onClick={() => navigate(entries.length)}
                      disabled={!isActive || !canUpdate || pending || entries.length === 0}
                    >
                      <ArrowLeft className="size-4" /> Review parcels
                    </Button>
                  ) : null}
                  {!isReadOnly && canDiscard ? (
                    <Button type="button" variant="destructive" className="min-h-11" onClick={openDiscard} disabled={pending}>
                      <XCircle className="size-4" /> Cancel batch
                    </Button>
                  ) : null}
                  {!isReadOnly ? (
                    <DialogClose asChild>
                      <Button type="button" variant="ghost" className="min-h-11" disabled={pending}>Cancel</Button>
                    </DialogClose>
                  ) : null}
                  {!isReadOnly ? (
                    <Button type="button" className="min-h-11" onClick={openConfirm} disabled={!canConfirm || !canConfirmNow || pending || !isActive}>
                      {pending ? <Loader2 className="size-4 animate-spin" /> : <CheckCircle2 className="size-4" />}
                      Confirm physical rack-out
                    </Button>
                  ) : (
                    <DialogClose asChild><Button type="button" variant="outline" className="col-span-2 min-h-11 sm:col-span-1">Close</Button></DialogClose>
                  )}
                </div>
              </div>
            ) : currentEntry ? (
              <>
                <ParcelStepNavigation
                  entries={entries}
                  currentSequence={sequence}
                  pending={pending}
                  disabled={!isActive || !canUpdate}
                  navigate={navigate}
                />
                <div className="mt-3 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <label className={`flex min-h-12 min-w-0 items-center gap-3 rounded-lg border px-3 py-2 ${currentEntry.decision === 'PACKAGED' ? 'border-success/50 bg-success/5' : 'bg-background'} ${canTogglePackage ? 'cursor-pointer' : 'cursor-not-allowed opacity-70'}`}>
                    <Checkbox
                      checked={currentEntry.decision === 'PACKAGED'}
                      onCheckedChange={(checked) => saveDecision(currentEntry, checked ? 'PACKAGED' : 'UNPROCESSED')}
                      disabled={!canTogglePackage || pending}
                      aria-label="I have completed packaging this parcel."
                    />
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-semibold">I have completed packaging this parcel.</span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {currentEntry.decision === 'PACKAGED'
                          ? 'Saved · rack allocation reserved'
                          : currentEntry.decision === 'SKIPPED'
                            ? 'Skipped · undo skip to change this parcel'
                            : canUpdate ? 'Saves the rack decision for this parcel' : 'View-only access'}
                      </span>
                    </span>
                  </label>
                  <div className="grid grid-cols-3 gap-2 sm:flex sm:shrink-0">
                    <Button
                      type="button"
                      variant="outline"
                      className="min-h-11 px-2 sm:px-3"
                      onClick={() => navigate(sequence - 1)}
                      disabled={!isActive || !canUpdate || pending || sequence <= 1}
                    >
                      <ArrowLeft className="size-4" /> Previous
                    </Button>
                    {currentEntry.decision === 'SKIPPED' ? (
                      <Button
                        type="button"
                        variant="outline"
                        className="min-h-11 px-2 sm:px-3"
                        onClick={() => saveDecision(currentEntry, 'UNPROCESSED')}
                        disabled={!canMutateCurrent || pending}
                      >Undo skip</Button>
                    ) : (
                      <Button
                        type="button"
                        variant="outline"
                        className="min-h-11 px-2 sm:px-3"
                        onClick={() => requestSkip(currentEntry)}
                        disabled={!canMutateCurrent || pending}
                      ><SkipForward className="size-4" /> Skip</Button>
                    )}
                    <Button
                      type="button"
                      className="min-h-11 px-2 sm:px-3"
                      onClick={() => navigate(sequence + 1)}
                      disabled={!isActive || !canUpdate || pending || sequence > entries.length}
                    >
                      {sequence === entries.length ? 'Review batch' : 'Next'} <ArrowRight className="size-4" />
                    </Button>
                  </div>
                </div>
                {!canUpdate ? <p className="mt-2 text-xs text-muted-foreground">You can view this batch but do not have permission to update or resume decisions.</p> : null}
              </>
            ) : null}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function ParcelStepNavigation({
  entries,
  currentSequence,
  pending,
  disabled,
  navigate,
}: {
  entries: ReadyParcelEntryView[];
  currentSequence: number;
  pending: boolean;
  disabled: boolean;
  navigate: (sequence: number) => void;
}) {
  return (
    <nav aria-label="Parcel step navigation" className="flex max-w-full gap-1 overflow-x-auto rounded-lg border bg-muted/20 p-1.5">
      {entries.map((entry) => (
        <button
          key={entry.id}
          type="button"
          aria-current={entry.sequence === currentSequence ? 'step' : undefined}
          aria-label={`Open parcel ${entry.sequence}, ${decisionLabel(entry.decision)}`}
          onClick={() => navigate(entry.sequence)}
          disabled={disabled || pending || entry.sequence === currentSequence}
          className={`min-h-9 min-w-9 rounded-md border px-2.5 text-sm font-semibold tabular-nums transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${entry.sequence === currentSequence ? 'border-primary bg-primary text-primary-foreground' : entry.decision === 'PACKAGED' ? 'border-success/50 bg-success/10 text-success' : entry.decision === 'SKIPPED' ? 'border-warning/50 bg-warning/10 text-warning-foreground' : 'bg-background hover:bg-accent'}`}
        >{entry.sequence}</button>
      ))}
    </nav>
  );
}

function BatchOverview({
  batch,
  entries,
  isActive,
  isPaused,
  isReadOnly,
  isCompleted,
  isDiscarded,
  canUpdate,
  pending,
  navigate,
}: {
  batch: ReadyParcelWorkflowView['batch'];
  entries: ReadyParcelEntryView[];
  isActive: boolean;
  isPaused: boolean;
  isReadOnly: boolean;
  isCompleted: boolean;
  isDiscarded: boolean;
  canUpdate: boolean;
  pending: boolean;
  navigate: (sequence: number) => void;
}) {
  const packagedConflicts = packageConflictsForEntries(entries);
  return (
    <>
      <div className="space-y-1">
        <p className="text-xs font-semibold uppercase tracking-wide text-primary">Final batch overview</p>
        <h2 className="text-xl font-semibold">Review decisions before rack-out</h2>
        <p className="text-sm text-muted-foreground">
          {batch.storeName} · Started by {batch.creatorName} on {formatDateTime(batch.createdAt)} · {batch.totalOrders} fixed member{batch.totalOrders === 1 ? '' : 's'}
          {isCompleted && batch.completedAt ? ` · Confirmed ${formatDateTime(batch.completedAt)}` : ''}
        </p>
      </div>
      {isPaused ? (
        <Alert><Clock3 className="size-4" /><AlertTitle>Batch paused</AlertTitle><AlertDescription>Saved decisions and rack suggestions are retained. Resume before changing the batch.</AlertDescription></Alert>
      ) : null}
      {isCompleted ? (
        <Alert><CheckCircle2 className="size-4" /><AlertTitle>Completed historical snapshot</AlertTitle><AlertDescription>This record is read-only and comes from the confirmation-time snapshot, not the current order, product, customer, or rack records. Courier dispatch remains separate.</AlertDescription></Alert>
      ) : null}
      {isDiscarded ? (
        <Alert variant="destructive"><XCircle className="size-4" /><AlertTitle>Discarded by {batch.discardedByName ?? 'an authorized user'}</AlertTitle><AlertDescription>No rack or inventory ledger movements were applied. This history is read-only.</AlertDescription></Alert>
      ) : null}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <CountCard label="Parcels" value={batch.totalOrders} />
        <CountCard label="Packaged" value={batch.packagedCount} tone="success" />
        <CountCard label="Skipped" value={batch.skippedCount} tone="warning" />
        <CountCard label="Unprocessed" value={batch.unprocessedCount} tone={batch.unprocessedCount > 0 ? 'danger' : 'muted'} />
      </div>
      {packagedConflicts.length > 0 && !isReadOnly ? (
        <Alert variant="destructive">
          <AlertTriangle className="size-4" />
          <AlertTitle>Frozen rack allocation conflict</AlertTitle>
          <AlertDescription>{packagedConflicts.length} packaged parcel(s) no longer validate against live rack stock or pending work. Review the affected parcels to uncheck or reset an allocation before confirming.</AlertDescription>
        </Alert>
      ) : null}
      {batch.unprocessedCount > 0 && !isReadOnly ? (
        <Alert>
          <Clock3 className="size-4" />
          <AlertTitle>Some parcels still need a decision</AlertTitle>
          <AlertDescription>Review each unprocessed parcel and either mark it packaged or skip it before confirming the batch.</AlertDescription>
        </Alert>
      ) : null}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Parcels in this batch</CardTitle>
          <CardDescription>Choose a parcel to review its order, rack suggestion, and saved packaging decision.</CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          {entries.length === 0 ? <p className="px-4 pb-4 text-sm text-muted-foreground">This batch has no parcel entries.</p> : (
            <ul className="divide-y">
              {entries.map((entry) => (
                <li key={entry.id} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <p className="truncate font-medium"><span className="mr-2 font-mono text-xs text-muted-foreground">#{entry.sequence}</span>{entry.order.code}</p>
                    <p className="truncate text-xs text-muted-foreground">{entry.order.customerName} · {entry.order.lines.length} line(s) · {entry.order.lines.reduce((sum, line) => sum + line.quantity, 0)} unit(s)</p>
                    {entry.decision === 'PACKAGED' && entry.conflicts.length > 0 ? <p className="mt-1 text-xs text-destructive">Rack allocation needs attention</p> : null}
                  </div>
                  <div className="flex shrink-0 items-center justify-between gap-2 sm:justify-end">
                    <DecisionBadge decision={entry.decision} />
                    {!isReadOnly ? (
                      <Button
                        type="button"
                        variant="outline"
                        className="min-h-10"
                        onClick={() => navigate(entry.sequence)}
                        disabled={!isActive || !canUpdate || pending}
                      >Review parcel {entry.sequence}</Button>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
      {isActive && !canUpdate ? <p className="text-sm text-muted-foreground">You can review this batch but do not have permission to change parcel decisions.</p> : null}
    </>
  );
}

function ParcelCard({
  entry,
  readOnly,
  canUpdate,
  canMutate,
  pending,
  refreshSuggestion,
  resetAllocation,
}: {
  entry: ReadyParcelEntryView;
  readOnly: boolean;
  canUpdate: boolean;
  canMutate: boolean;
  pending: boolean;
  refreshSuggestion: (entry: ReadyParcelEntryView) => void;
  resetAllocation: (entry: ReadyParcelEntryView) => void;
}) {
  const order = entry.order;
  const allocation = entry.savedAllocation ?? entry.suggestion;
  return (
    <Card className="overflow-hidden">
      <CardHeader className="bg-muted/20">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <CardTitle className="text-xl">{order.code}</CardTitle>
              <DecisionBadge decision={entry.decision} />
            </div>
            <CardDescription>{order.customerName} · {order.customerPhone || 'No phone'} · {order.channel.replaceAll('_', ' ')}</CardDescription>
          </div>
          <div className="text-sm text-muted-foreground sm:text-right">
            <div>{formatDateTime(order.orderDate)}</div>
            <div className="font-medium text-foreground">{order.lines.reduce((sum, line) => sum + line.quantity, 0)} unit(s) · one parcel</div>
          </div>
        </div>
        {order.deliveryAddress ? <p className="text-sm text-muted-foreground">{order.deliveryAddress}{[order.deliveryUpazila, order.deliveryDistrict].filter(Boolean).length ? ` · ${[order.deliveryUpazila, order.deliveryDistrict].filter(Boolean).join(', ')}` : ''}</p> : null}
      </CardHeader>
      <CardContent className="space-y-4 p-4 sm:p-5">
        {order.deliveryNote ? <div className="rounded-lg border bg-muted/30 p-3 text-sm"><span className="font-medium">Delivery note:</span> {order.deliveryNote}</div> : null}
        <div className="space-y-3" aria-label="Products in this parcel">
          {order.lines.map((line) => {
            const lineAllocation = allocation.lines.find((row) => row.lineId === line.id);
            return (
              <div key={line.id} className="flex gap-3 rounded-xl border p-3">
                <ProductImage src={line.imageUrl} />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-col gap-1 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0">
                      <p className="font-medium">{line.productTitle}{line.variantLabel ? ` · ${line.variantLabel}` : ''}</p>
                      <p className="font-mono text-xs text-muted-foreground">SKU {line.sku}</p>
                    </div>
                    <Badge variant="outline" className="self-start tabular-nums">Required × {line.quantity}</Badge>
                  </div>
                  <div className="mt-2 text-sm">
                    <span className="font-medium">Rack allocation: </span>
                    {lineAllocation?.allocations.length ? lineAllocation.allocations.map((rack, index) => (
                      <span key={`${rack.rackId}-${index}`} className="mr-2 inline-flex items-center rounded-md bg-primary/10 px-2 py-1 text-xs font-semibold text-primary">Rack {rack.rackNumber} × {rack.quantity}</span>
                    )) : <span className="text-muted-foreground">No rack stock allocated</span>}
                  </div>
                  {lineAllocation && lineAllocation.shortfall > 0 ? <p className="mt-1 text-sm font-medium text-destructive">Short {lineAllocation.shortfall} of {lineAllocation.requiredQuantity} required unit(s).</p> : null}
                </div>
              </div>
            );
          })}
        </div>

        {allocation.variants.some((variant) => variant.blockedByPending || variant.shortfall > 0) ? (
          <div className="space-y-2">
            {allocation.variants.filter((variant) => variant.blockedByPending || variant.shortfall > 0).map((variant) => (
              <Alert variant="destructive" key={variant.stockItemId}>
                <AlertTriangle className="size-4" />
                <AlertTitle>{variant.stockItemId}</AlertTitle>
                <AlertDescription>
                  {variant.blockedByPending ? `Pending rack movement must be resolved first (rack-in ${variant.pendingIn}, rack-out ${variant.pendingOut}). ` : ''}
                  {variant.shortfall > 0 ? `Rack shortage: ${variant.planned} of ${variant.requested} required units are currently allocatable; short ${variant.shortfall}.` : ''}
                </AlertDescription>
              </Alert>
            ))}
          </div>
        ) : null}

        {entry.conflicts.length > 0 ? (
          <Alert variant="destructive">
            <ShieldAlert className="size-4" />
            <AlertTitle>Rack allocation needs attention</AlertTitle>
            <AlertDescription><ul className="list-disc space-y-1 pl-4">{entry.conflicts.slice(0, 5).map((conflict) => <li key={conflict}>{conflict}</li>)}</ul></AlertDescription>
          </Alert>
        ) : entry.decision !== 'SKIPPED' ? (
          <Alert><CheckCircle2 className="size-4" /><AlertTitle>Full rack coverage</AlertTitle><AlertDescription>{entry.savedAllocation ? 'This frozen allocation is saved and will be reused exactly if packaged again.' : 'The current saved suggestion covers the parcel and has no pending rack work.'}</AlertDescription></Alert>
        ) : null}

        {!readOnly && entry.decision !== 'SKIPPED' && !entry.savedAllocation && entry.conflicts.length > 0 && canUpdate ? (
          <Button type="button" variant="outline" className="min-h-11" onClick={() => refreshSuggestion(entry)} disabled={pending || !canMutate}>
            {pending ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />} Refresh suggestion
          </Button>
        ) : null}
        {!readOnly && entry.savedAllocation ? (
          <div className="space-y-2 rounded-lg border border-warning/40 bg-warning/5 p-3">
            <p className="text-sm text-muted-foreground">
              {entry.decision === 'PACKAGED'
                ? 'This allocation is frozen. Uncheck or skip the package decision first; then reset it to release the saved pick and calculate a new suggestion.'
                : 'This frozen allocation will be reused if packaged again. Reset it to release the saved pick and calculate a new suggestion from current rack stock.'}
            </p>
            {entry.decision !== 'PACKAGED' && canUpdate ? (
              <Button type="button" variant="outline" className="min-h-11" onClick={() => resetAllocation(entry)} disabled={pending || !canMutate}>
                {pending ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />} Reset frozen allocation
              </Button>
            ) : null}
          </div>
        ) : null}

      </CardContent>
    </Card>
  );
}

function ProductImage({ src }: { src: string | null }) {
  return src
    ? <img src={src} alt="" className="size-16 shrink-0 rounded-lg border object-cover" loading="lazy" />
    : <span className="flex size-16 shrink-0 items-center justify-center rounded-lg border bg-muted"><PackageOpen className="size-6 text-muted-foreground" aria-hidden /></span>;
}

function BatchHistory({ storeId, rows, currentId }: { storeId: string; rows: ReadyParcelBatchSummary[]; currentId: string | null }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base"><History className="size-4" /> Batch history</CardTitle>
          <CardDescription>Completed batches open from their stored confirmation-time snapshot. Discarded batches record the authorized actor and have no rack or inventory-ledger changes.</CardDescription>
      </CardHeader>
      <CardContent>
        <ul className="divide-y rounded-lg border">
          {rows.map((row) => (
            <li key={row.id} className="flex flex-col gap-2 px-3 py-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <p className="flex flex-wrap items-center gap-2 font-medium">Batch {row.id.slice(-8)} <BatchStatus status={row.status} /></p>
                <p className="text-xs text-muted-foreground">{formatDateTime(row.completedAt ?? row.createdAt)} · {row.packagedCount} packaged · {row.skippedCount} skipped · {row.totalOrders} total · by {row.creatorName}</p>
              </div>
              <Link href={batchHref(storeId, row.id)} aria-current={currentId === row.id ? 'page' : undefined} className="inline-flex min-h-10 items-center justify-center rounded-md border px-3 text-sm font-medium hover:bg-accent">View snapshot</Link>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}

function CompletedSnapshot({ snapshot }: { snapshot: ReadyParcelWorkflowView['batch']['snapshot'] }) {
  if (!snapshot) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Immutable confirmation record</CardTitle>
        <CardDescription>
          Confirmed by {snapshot.confirmedBy.name} on {formatDateTime(snapshot.completedAt)} · created by {snapshot.createdBy.name} · {snapshot.rackMutations.length} rack mutation record(s) · {snapshot.orders.reduce((sum, order) => sum + order.movementIds.length, 0)} inventory movement reference(s)
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {snapshot.orders.map((order) => (
          <div key={`${snapshot.batchId}-${order.sequence}`} className="rounded-lg border p-3">
            <div className="flex flex-wrap items-center justify-between gap-2"><p className="font-semibold">#{order.sequence} · {order.order.code}</p><DecisionBadge decision={order.decision} /></div>
            <p className="mt-1 text-xs text-muted-foreground">{order.order.customerName} · {order.order.lines.length} line(s) · {order.movementIds.length} movement ref(s)</p>
            {order.rackMutations.length ? <p className="mt-2 text-sm">{order.rackMutations.map((row) => `Rack ${row.rackNumber} × ${row.quantity}`).join(' · ')}</p> : <p className="mt-2 text-sm text-muted-foreground">No rack movement was applied to this skipped order.</p>}
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

function CountCard({ label, value, tone = 'muted' }: { label: string; value: number; tone?: 'success' | 'warning' | 'danger' | 'muted' }) {
  const toneClass = tone === 'success' ? 'border-success/30 bg-success/5' : tone === 'warning' ? 'border-warning/40 bg-warning/5' : tone === 'danger' ? 'border-destructive/30 bg-destructive/5' : 'bg-muted/30';
  return <div className={`rounded-lg border p-3 ${toneClass}`}><p className="text-xs text-muted-foreground">{label}</p><p className="text-2xl font-bold tabular-nums">{value}</p></div>;
}

function BatchStatus({ status }: { status: ReadyParcelBatchSummary['status'] }) {
  switch (status) {
    case 'IN_PROGRESS': return <Badge variant="info">In progress</Badge>;
    case 'PAUSED': return <Badge variant="warning">Paused</Badge>;
    case 'COMPLETED': return <Badge variant="success">Completed</Badge>;
    case 'DISCARDED': return <Badge variant="destructive">Discarded</Badge>;
  }
}

function DecisionBadge({ decision }: { decision: ReadyParcelEntryView['decision'] | 'PACKAGED' | 'SKIPPED' }) {
  if (decision === 'PACKAGED') return <Badge variant="success"><Check className="size-3" /> Packaged</Badge>;
  if (decision === 'SKIPPED') return <Badge variant="warning"><SkipForward className="size-3" /> Skipped</Badge>;
  return <Badge variant="muted"><Clock3 className="size-3" /> Unprocessed</Badge>;
}

function decisionLabel(decision: ReadyParcelEntryView['decision']) {
  if (decision === 'PACKAGED') return 'packaged';
  if (decision === 'SKIPPED') return 'skipped';
  return 'unprocessed';
}

function packageConflictsForEntries(entries: ReadyParcelEntryView[]) {
  return entries.filter((entry) => entry.decision === 'PACKAGED' && entry.conflicts.length > 0);
}

function batchHref(storeId: string, batchId: string) {
  return `/inventory/racks/ready-parcel?store=${encodeURIComponent(storeId)}&batch=${encodeURIComponent(batchId)}`;
}
