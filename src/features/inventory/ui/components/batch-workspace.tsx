'use client';

import * as React from 'react';
import { ArrowLeft, ArrowRight, CheckCircle2, Clock3, Loader2, SkipForward, X, XCircle } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import type { ReadyParcelEntryView, ReadyParcelWorkflowView } from '@/features/inventory/domain/ready-parcel.types';
import { BatchOverview, BatchStatus, CompletedSnapshot, ParcelCard, ParcelStepNavigation, packageConflictsForEntries } from '@/features/inventory/ui/components/ready-parcel-shared';

/**
 * The batch editing workspace. Browsing (previous/next/direct number/overview)
 * is entirely local state owned by the parent: this component never fetches,
 * writes or refreshes — it renders whichever parcel `activeSequence` names
 * and slides it in directionally. Header, footer and step navigation stay
 * fixed; only the parcel card animates.
 */
export function BatchWorkspace({
  open,
  onOpenChange,
  workspace,
  activeSequence,
  direction,
  onNavigate,
  onAnimationEnd,
  canUpdate,
  canConfirm,
  canDiscard,
  canMutateCurrent,
  canConfirmNow,
  packagingPendingEntryId,
  actionPending,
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
  /** Local browsing position; null means the final overview. */
  activeSequence: number | null;
  direction: 'next' | 'prev' | null;
  onNavigate: (sequence: number) => void;
  onAnimationEnd: () => void;
  canUpdate: boolean;
  canConfirm: boolean;
  canDiscard: boolean;
  canMutateCurrent: boolean;
  canConfirmNow: boolean;
  packagingPendingEntryId: string | null;
  actionPending: string | null;
  saveDecision: (entry: ReadyParcelEntryView, decision: 'PACKAGED' | 'UNPROCESSED') => void;
  requestSkip: (entry: ReadyParcelEntryView) => void;
  refreshSuggestion: (entry: ReadyParcelEntryView) => void;
  resetAllocation: (entry: ReadyParcelEntryView) => void;
  resumeBatch: () => void;
  pauseBatch: () => void;
  openConfirm: () => void;
  openDiscard: () => void;
}) {
  const { batch, entries } = workspace;
  const isActive = batch.status === 'IN_PROGRESS';
  const isPaused = batch.status === 'PAUSED';
  const isReadOnly = batch.status === 'COMPLETED' || batch.status === 'DISCARDED';
  const isCompleted = batch.status === 'COMPLETED';
  const isDiscarded = batch.status === 'DISCARDED';
  const currentEntry = activeSequence != null ? entries.find((entry) => entry.sequence === activeSequence) : undefined;
  const isOverview = isReadOnly || !currentEntry;
  const sequence = currentEntry?.sequence ?? batch.currentSequence;
  const packageConflicts = packageConflictsForEntries(entries);
  const unprocessedCount = entries.filter((entry) => entry.decision === 'UNPROCESSED').length;
  const busy = actionPending !== null || packagingPendingEntryId !== null;
  const canTogglePackage = Boolean(
    currentEntry
      && canMutateCurrent
      && packagingPendingEntryId === null
      && (currentEntry.decision === 'PACKAGED' || (currentEntry.decision === 'UNPROCESSED' && currentEntry.conflicts.length === 0)),
  );
  const slideClass = direction === 'next' ? 'ready-parcel-slide-next' : direction === 'prev' ? 'ready-parcel-slide-prev' : undefined;

  const scrollRef = React.useRef<HTMLElement | null>(null);
  const viewKey = currentEntry ? `parcel-${currentEntry.id}` : 'overview';
  React.useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (typeof el.scrollTo === 'function') el.scrollTo({ top: 0 });
    else el.scrollTop = 0;
  }, [viewKey]);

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
                {isOverview ? 'Batch overview' : 'Ready Parcel'}
              </DialogTitle>
              <DialogDescription className="truncate text-xs">
                {isOverview
                  ? `${batch.storeName} · ${entries.length} parcel${entries.length === 1 ? '' : 's'}`
                  : `Parcel ${sequence} of ${entries.length} · ${currentEntry.order.code} · ${currentEntry.order.customerName}`}
              </DialogDescription>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <BatchStatus status={batch.status} />
              {isActive && canUpdate ? (
                <Button type="button" variant="ghost" className="min-h-10 px-2" aria-label="Pause batch" onClick={pauseBatch} disabled={busy}>
                  {actionPending === 'pause' ? <Loader2 className="size-4 animate-spin" /> : <Clock3 className="size-4" />} <span className="hidden sm:inline">Pause</span>
                </Button>
              ) : null}
              {isPaused && canUpdate ? (
                <Button type="button" variant="outline" className="min-h-10 px-2" aria-label="Resume batch" onClick={resumeBatch} disabled={busy}>
                  {actionPending === 'resume' ? <Loader2 className="size-4 animate-spin" /> : <Clock3 className="size-4" />} <span className="hidden sm:inline">Resume</span>
                </Button>
              ) : null}
              <DialogClose asChild>
                <Button type="button" variant="ghost" size="icon" aria-label="Close Ready Parcel workspace" className="size-10 shrink-0">
                  <X className="size-4" aria-hidden="true" />
                </Button>
              </DialogClose>
            </div>
          </DialogHeader>

          <main ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-4 sm:px-6 sm:py-5">
            {isOverview ? (
              <div key="overview" className={`mx-auto max-w-5xl space-y-4 pb-2 ${slideClass ?? ''}`} onAnimationEnd={onAnimationEnd}>
                <BatchOverview
                  batch={batch}
                  entries={entries}
                  isActive={isActive}
                  isPaused={isPaused}
                  isReadOnly={isReadOnly}
                  isCompleted={isCompleted}
                  isDiscarded={isDiscarded}
                  canUpdate={canUpdate}
                  navigate={onNavigate}
                />
                {isCompleted && batch.snapshot ? <CompletedSnapshot snapshot={batch.snapshot} /> : null}
              </div>
            ) : currentEntry ? (
              <div key={`parcel-${currentEntry.id}`} className={`mx-auto max-w-4xl space-y-4 pb-2 ${slideClass ?? ''}`} onAnimationEnd={onAnimationEnd}>
                {isPaused ? (
                  <Alert>
                    <Clock3 className="size-4" />
                    <AlertTitle>Batch paused</AlertTitle>
                    <AlertDescription>Resume to continue.</AlertDescription>
                  </Alert>
                ) : null}
                <ParcelCard
                  entry={currentEntry}
                  readOnly={isPaused || isReadOnly}
                  canUpdate={canUpdate}
                  canMutate={canMutateCurrent}
                  pending={actionPending === 'refresh' || actionPending === 'reset'}
                  packagingPending={packagingPendingEntryId === currentEntry.id}
                  canTogglePackage={canTogglePackage}
                  saveDecision={saveDecision}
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
                      ? isCompleted ? 'Completed batch' : 'Discarded batch'
                      : isPaused ? 'Batch is paused.'
                        : unprocessedCount > 0 ? `${unprocessedCount} parcel${unprocessedCount === 1 ? '' : 's'} still need a decision.`
                          : packageConflicts.length > 0 ? 'Fix the rack selection problems before confirming.'
                            : 'All decisions are saved.'}
                  </p>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {isActive
                      ? 'Confirming takes the stock out of its racks. The courier dispatch stays separate.'
                      : isReadOnly ? 'Courier dispatch stays separate.' : 'Resume to continue. Nothing has been moved yet.'}
                  </p>
                </div>
                <div className="grid grid-cols-2 gap-2 sm:flex sm:shrink-0">
                  {!isReadOnly ? (
                    <Button
                      type="button"
                      variant="outline"
                      className="min-h-11"
                      onClick={() => onNavigate(entries.length)}
                      disabled={entries.length === 0}
                    >
                      <ArrowLeft className="size-4" /> Review parcels
                    </Button>
                  ) : null}
                  {!isReadOnly && canDiscard ? (
                    <Button type="button" variant="destructive" className="min-h-11" onClick={openDiscard} disabled={busy}>
                      <XCircle className="size-4" /> Discard batch
                    </Button>
                  ) : null}
                  {!isReadOnly ? (
                    <DialogClose asChild>
                      <Button type="button" variant="ghost" className="min-h-11" disabled={busy}>Cancel</Button>
                    </DialogClose>
                  ) : null}
                  {!isReadOnly ? (
                    <Button type="button" className="min-h-11" onClick={openConfirm} disabled={!canConfirm || !canConfirmNow || busy || !isActive}>
                      {actionPending === 'confirm' ? <Loader2 className="size-4 animate-spin" /> : <CheckCircle2 className="size-4" />}
                      Confirm rack-out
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
                  pending={false}
                  disabled={false}
                  navigate={onNavigate}
                />
                {/*
                  The packaging checkbox lives inside the order card above, so
                  this bar carries navigation only. Browsing is local state:
                  these controls stay enabled through in-flight saves and even
                  if the server is unreachable.
                */}
                <div className="mt-3 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <p className="text-xs text-muted-foreground">
                    {!canUpdate
                      ? 'You do not have permission to change parcel decisions.'
                      : currentEntry.decision === 'PACKAGED'
                        ? 'Packaging saved for this order.'
                        : currentEntry.decision === 'SKIPPED'
                          ? 'This order is skipped.'
                          : 'Tick the order above once it is packed.'}
                  </p>
                  <div className="grid grid-cols-3 gap-2 sm:flex sm:shrink-0">
                    <Button
                      type="button"
                      variant="outline"
                      className="min-h-11 px-2 sm:px-3"
                      onClick={() => onNavigate(sequence - 1)}
                      disabled={sequence <= 1}
                    >
                      <ArrowLeft className="size-4" /> Previous
                    </Button>
                    {currentEntry.decision === 'SKIPPED' ? (
                      <Button
                        type="button"
                        variant="outline"
                        className="min-h-11 px-2 sm:px-3"
                        onClick={() => saveDecision(currentEntry, 'UNPROCESSED')}
                        disabled={!canMutateCurrent || packagingPendingEntryId === currentEntry.id}
                      >Undo skip</Button>
                    ) : (
                      <Button
                        type="button"
                        variant="outline"
                        className="min-h-11 px-2 sm:px-3"
                        onClick={() => requestSkip(currentEntry)}
                        disabled={!canMutateCurrent || packagingPendingEntryId !== null}
                      ><SkipForward className="size-4" /> Skip</Button>
                    )}
                    <Button
                      type="button"
                      className="min-h-11 px-2 sm:px-3"
                      onClick={() => onNavigate(sequence + 1)}
                      disabled={sequence > entries.length}
                    >
                      {sequence === entries.length ? 'Review batch' : 'Next'} <ArrowRight className="size-4" />
                    </Button>
                  </div>
                </div>
              </>
            ) : null}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
