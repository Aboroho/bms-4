'use client';

import { ArrowLeft, ArrowRight, CheckCircle2, Clock3, Loader2, SkipForward, X, XCircle } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Checkbox } from '@/components/ui/checkbox';
import type { ReadyParcelEntryView, ReadyParcelWorkflowView } from '@/features/inventory/domain/ready-parcel.types';
import { BatchOverview, BatchStatus, CompletedSnapshot, ParcelCard, ParcelStepNavigation, packageConflictsForEntries } from '@/features/inventory/ui/components/ready-parcel-shared';
import { can } from '@/lib/auth/authorize';

/** Active batch editing workspace used inside the ready-parcel flow. */
export function BatchWorkspace({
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
                  <p className="mt-0.5 text-xs text-muted-foreground">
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
