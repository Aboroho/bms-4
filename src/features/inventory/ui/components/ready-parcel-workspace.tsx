'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AlertTriangle, CheckCircle2, Loader2, PackageCheck, PackageOpen, Play, ShieldAlert, SkipForward, XCircle } from 'lucide-react';
import { toast } from 'sonner';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { generateIdempotencyKey } from '@/lib/utils';
import type { ActionResult } from '@/lib/errors';
import type { ReadyParcelBatchSummary, ReadyParcelEntryView, ReadyParcelMutationResult, ReadyParcelPageData, ReadyParcelWorkflowView } from '@/features/inventory/domain/ready-parcel.types';
import { confirmReadyParcelBatchAction, discardReadyParcelBatchAction, loadReadyParcelHistoryAction, loadReadyParcelWorkspaceAction, pauseReadyParcelBatchAction, refreshReadyParcelSuggestionAction, resetReadyParcelAllocationAction, resumeReadyParcelBatchAction, setReadyParcelDecisionAction, skipReadyParcelOrderAction, startReadyParcelBatchAction } from '@/features/inventory/server/ready-parcel.actions';
import { BatchHistory, BatchStatus } from '@/features/inventory/ui/components/ready-parcel-shared';
import { BatchWorkspace } from '@/features/inventory/ui/components/batch-workspace';

/**
 * Ready Parcel: start, work through and confirm a parcel batch.
 *
 * Opening this page loads only the landing summary (store, eligible count,
 * unfinished-batch counts, start readiness). The workspace — entries and rack
 * state — is loaded afterwards by an explicit Resume/View action and held in
 * local state. From then on:
 *
 *   - browsing parcels (previous/next/number/overview) is pure client state:
 *     zero requests, zero writes, works with the server slow or down;
 *   - each mutation returns the updated entry views, applied locally by ID —
 *     no success toast and no page refresh for packaging, skipping or
 *     browsing;
 *   - `currentSequence` is only the resume bookmark the server updates on
 *     meaningful mutations.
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
  const [workspace, setWorkspace] = React.useState<ReadyParcelWorkflowView | null>(null);
  const [workspaceOpen, setWorkspaceOpen] = React.useState(false);
  const [loadingBatchId, setLoadingBatchId] = React.useState<string | null>(null);
  const [activeSequence, setActiveSequence] = React.useState<number | null>(null);
  const [direction, setDirection] = React.useState<'next' | 'prev' | null>(null);
  const [packagingPendingId, setPackagingPendingId] = React.useState<string | null>(null);
  const [actionPending, setActionPending] = React.useState<string | null>(null);
  const [actionError, setActionError] = React.useState<string | null>(null);
  const [actionErrorCode, setActionErrorCode] = React.useState<string | null>(null);
  const [skipTargetId, setSkipTargetId] = React.useState<string | null>(null);
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  const [discardOpen, setDiscardOpen] = React.useState(false);
  const [discardText, setDiscardText] = React.useState('');
  const dirtyRef = React.useRef(false);

  const batch = workspace?.batch;
  const entries = workspace?.entries ?? [];
  const isActive = batch?.status === 'IN_PROGRESS';
  const isPaused = batch?.status === 'PAUSED';
  const canMutateCurrent = Boolean(canUpdate && isActive);
  const packageConflicts = entries.filter((entry) => entry.decision === 'PACKAGED' && entry.conflicts.length > 0);
  const unprocessedCount = entries.filter((entry) => entry.decision === 'UNPROCESSED').length;
  const canConfirmNow = Boolean(isActive && unprocessedCount === 0 && packageConflicts.length === 0 && canConfirm);
  const skipTarget = skipTargetId ? entries.find((entry) => entry.id === skipTargetId) ?? null : null;
  const eligibleForStart = data.eligibleOrderCount;
  const readiness = data.startReadiness;

  const handleError = React.useCallback((result: { error: string; code?: string }) => {
    setActionError(result.error);
    setActionErrorCode(result.code ?? null);
    toast.error(result.error);
    return result.code ?? null;
  }, []);

  const isConflictCode = (code: string | null) => code === 'CONFLICT' || code === 'VERSION_CONFLICT' || code === 'NOT_FOUND';

  /** Re-reads the open workspace after a conflict so versions resync; browsing position is local and survives. */
  const reloadWorkspace = React.useCallback(async (batchId: string) => {
    const result = await loadReadyParcelWorkspaceAction({ storeId, batchId });
    if (result.ok) setWorkspace(result.data);
  }, [storeId]);

  const initialPosition = (view: ReadyParcelWorkflowView): number | null => {
    if (view.batch.status === 'COMPLETED' || view.batch.status === 'DISCARDED') return null;
    const seq = view.batch.currentSequence;
    return seq >= 1 && seq <= view.entries.length ? seq : null;
  };

  const openBatch = React.useCallback(async (batchId: string) => {
    setActionError(null);
    setActionErrorCode(null);
    setLoadingBatchId(batchId);
    try {
      const result = await loadReadyParcelWorkspaceAction({ storeId, batchId });
      if (!result.ok) {
        handleError(result);
        return;
      }
      setWorkspace(result.data);
      setActiveSequence(initialPosition(result.data));
      setDirection(null);
      setWorkspaceOpen(true);
    } finally {
      setLoadingBatchId(null);
    }
  }, [storeId, handleError]);

  const closeWorkspace = React.useCallback(() => {
    setWorkspaceOpen(false);
    setWorkspace(null);
    setActiveSequence(null);
    setDirection(null);
    setSkipTargetId(null);
    if (dirtyRef.current) {
      dirtyRef.current = false;
      router.refresh();
    }
  }, [router]);

  const animationTokenRef = React.useRef(0);

  /** Local parcel browsing: no requests, no writes. Direction drives the slide animation (CSS collapses it under reduced-motion). */
  const goTo = (sequence: number) => {
    if (!workspace) return;
    const target = sequence > entries.length ? null : Math.max(1, sequence);
    const currentPos = activeSequence ?? entries.length + 1;
    const targetPos = target ?? entries.length + 1;
    if (targetPos === currentPos) return;
    setDirection(targetPos > currentPos ? 'next' : 'prev');
    setActiveSequence(target);
    // Fallback clear if animationend never fires (e.g. element remounts);
    // tokenised so a rapid second navigation is never cut short.
    const token = ++animationTokenRef.current;
    window.setTimeout(() => {
      if (animationTokenRef.current === token) setDirection(null);
    }, 320);
  };

  const batchInput = React.useCallback(() => {
    if (!workspace) return null;
    return {
      storeId,
      batchId: workspace.batch.id,
      expectedBatchVersion: workspace.batch.version,
      idempotencyKey: generateIdempotencyKey(),
    };
  }, [workspace, storeId]);

  const applyMutation = React.useCallback((result: ReadyParcelMutationResult) => {
    dirtyRef.current = true;
    setWorkspace((prev) => {
      if (!prev) return prev;
      const byId = new Map<string, ReadyParcelEntryView>([[result.entry.id, result.entry], ...result.refreshed.map((entry) => [entry.id, entry] as const)]);
      return {
        ...prev,
        batch: {
          ...prev.batch,
          version: result.batchVersion,
          currentSequence: result.currentSequence,
          totalOrders: result.counts.totalOrders,
          packagedCount: result.counts.packaged,
          skippedCount: result.counts.skipped,
          unprocessedCount: result.counts.unprocessed,
        },
        entries: prev.entries.map((entry) => byId.get(entry.id) ?? entry),
      };
    });
  }, []);

  const saveDecision = async (entry: ReadyParcelEntryView, decision: 'PACKAGED' | 'UNPROCESSED') => {
    const input = batchInput();
    if (!input || !canUpdate || !isActive || packagingPendingId !== null) return;
    setPackagingPendingId(entry.id);
    try {
      const result = await setReadyParcelDecisionAction({
        ...input,
        entryId: entry.id,
        expectedEntryVersion: entry.version,
        decision,
      });
      if (!result.ok) {
        const code = handleError(result);
        if (isConflictCode(code)) await reloadWorkspace(input.batchId);
        return;
      }
      applyMutation(result.data);
    } finally {
      setPackagingPendingId(null);
    }
  };

  const skipEntry = async () => {
    const input = batchInput();
    if (!input || !skipTarget || !canUpdate || !isActive) return;
    setActionPending('skip');
    try {
      const result = await skipReadyParcelOrderAction({
        ...input,
        entryId: skipTarget.id,
        expectedEntryVersion: skipTarget.version,
        expectedSequence: skipTarget.sequence,
        confirmation: 'SKIP',
      });
      if (!result.ok) {
        const code = handleError(result);
        if (isConflictCode(code)) {
          setSkipTargetId(null);
          await reloadWorkspace(input.batchId);
        }
        return;
      }
      applyMutation(result.data);
      setSkipTargetId(null);
      // Advance locally to the next parcel (or the overview past the last),
      // without waiting on any refresh. Failure above never advances.
      const next = skipTarget.sequence >= entries.length ? null : skipTarget.sequence + 1;
      setDirection('next');
      const token = ++animationTokenRef.current;
      window.setTimeout(() => {
        if (animationTokenRef.current === token) setDirection(null);
      }, 320);
      setActiveSequence(next);
    } finally {
      setActionPending(null);
    }
  };

  const runEntryAction = async (key: string, entry: ReadyParcelEntryView, call: (input: NonNullable<ReturnType<typeof batchInput>>, entry: ReadyParcelEntryView) => Promise<ActionResult<ReadyParcelMutationResult>>, successMessage: string) => {
    const input = batchInput();
    if (!input || !canUpdate || !isActive) return;
    setActionPending(key);
    try {
      const result = await call(input, entry);
      if (!result.ok) {
        const code = handleError(result);
        if (isConflictCode(code)) await reloadWorkspace(input.batchId);
        return;
      }
      applyMutation(result.data);
      toast.success(successMessage);
    } finally {
      setActionPending(null);
    }
  };

  const refreshSuggestion = (entry: ReadyParcelEntryView) => runEntryAction('refresh', entry,
    (input, target) => refreshReadyParcelSuggestionAction({ ...input, entryId: target.id, expectedEntryVersion: target.version }),
    'Rack suggestion refreshed.');

  const resetAllocation = (entry: ReadyParcelEntryView) => runEntryAction('reset', entry,
    (input, target) => resetReadyParcelAllocationAction({ ...input, entryId: target.id, expectedEntryVersion: target.version }),
    'Rack selection reset.');

  const runLifecycle = async (key: string, call: () => Promise<ActionResult<{ saved: boolean; batchVersion: number; status: 'PAUSED' | 'IN_PROGRESS' | 'DISCARDED' }>>, successMessage: string) => {
    setActionPending(key);
    try {
      const result = await call();
      if (!result.ok) {
        const code = handleError(result);
        if (isConflictCode(code) && batch) await reloadWorkspace(batch.id);
        return;
      }
      dirtyRef.current = true;
      setWorkspace((prev) => prev ? { ...prev, batch: { ...prev.batch, version: result.data.batchVersion, status: result.data.status } } : prev);
      toast.success(successMessage);
    } finally {
      setActionPending(null);
    }
  };

  const pauseBatch = () => {
    const input = batchInput();
    if (!input || !canUpdate || !isActive) return;
    void runLifecycle('pause', () => pauseReadyParcelBatchAction(input), 'Batch paused.');
  };

  const resumeBatch = () => {
    const input = batchInput();
    if (!input || !canUpdate || !isPaused) return;
    void runLifecycle('resume', () => resumeReadyParcelBatchAction(input), 'Batch resumed.');
  };

  const confirmBatch = async () => {
    const input = batchInput();
    if (!input || !canConfirmNow) return;
    setActionPending('confirm');
    try {
      const result = await confirmReadyParcelBatchAction(input);
      if (!result.ok) {
        const code = handleError(result);
        if (isConflictCode(code)) await reloadWorkspace(input.batchId);
        return;
      }
      setConfirmOpen(false);
      toast.success('Rack-out confirmed.');
      setWorkspaceOpen(false);
      setWorkspace(null);
      setActiveSequence(null);
      dirtyRef.current = false;
      router.refresh();
    } finally {
      setActionPending(null);
    }
  };

  const discardBatch = async () => {
    const input = batchInput();
    if (!input || !canDiscard || (!isActive && !isPaused) || discardText.trim() !== 'DISCARD') return;
    setActionPending('discard');
    try {
      const result = await discardReadyParcelBatchAction({ ...input, confirmation: 'DISCARD' });
      if (!result.ok) {
        const code = handleError(result);
        if (isConflictCode(code)) await reloadWorkspace(input.batchId);
        return;
      }
      setDiscardOpen(false);
      setDiscardText('');
      toast.success('Batch discarded. Nothing was moved.');
      setWorkspaceOpen(false);
      setWorkspace(null);
      setActiveSequence(null);
      dirtyRef.current = false;
      router.refresh();
    } finally {
      setActionPending(null);
    }
  };

  const startBatch = async () => {
    setActionPending('start');
    setActionError(null);
    setActionErrorCode(null);
    try {
      const result = await startReadyParcelBatchAction({ storeId, idempotencyKey: generateIdempotencyKey() });
      if (!result.ok) {
        handleError(result);
        return;
      }
      toast.success('Ready Parcel batch started.');
      await openBatch(result.data.batchId);
    } finally {
      setActionPending(null);
    }
  };

  const loadHistory = React.useCallback(async (): Promise<
    { ok: true; batches: ReadyParcelBatchSummary[] } | { ok: false; error: string }
  > => {
    const result = await loadReadyParcelHistoryAction({ storeId });
    if (!result.ok) return { ok: false, error: result.error };
    return { ok: true, batches: result.data.batches };
  }, [storeId]);

  const activeBatch = data.activeBatch;
  const showingActive = Boolean(activeBatch && batch?.id === activeBatch.id && workspaceOpen);

  return (
    <div className="space-y-4">
      {actionError ? (
        <Alert variant="destructive" role="alert">
          <ShieldAlert className="size-4" />
          <AlertTitle>{actionErrorCode === 'CONFLICT' || actionErrorCode === 'VERSION_CONFLICT' ? 'This batch changed' : 'Could not save'}</AlertTitle>
          <AlertDescription>{actionError}</AlertDescription>
        </Alert>
      ) : null}

      {activeBatch && !showingActive ? (
        <Card>
          <CardHeader className="gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="space-y-1">
              <CardTitle className="flex flex-wrap items-center gap-2">Batch {activeBatch.id.slice(-8)} <BatchStatus status={activeBatch.status} /></CardTitle>
              <CardDescription>
                {activeBatch.storeName} · {activeBatch.packagedCount} packaged · {activeBatch.skippedCount} skipped · {activeBatch.unprocessedCount} unprocessed · {activeBatch.totalOrders} total
              </CardDescription>
            </div>
            <Button
              type="button"
              className="min-h-11 shrink-0"
              onClick={() => void openBatch(activeBatch.id)}
              disabled={loadingBatchId !== null}
            >
              {loadingBatchId === activeBatch.id ? <Loader2 className="size-4 animate-spin" /> : <Play className="size-4" />}
              Resume batch
            </Button>
          </CardHeader>
        </Card>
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
              <Button className="min-h-11" onClick={() => void startBatch()} disabled={actionPending === 'start' || eligibleForStart === 0 || readiness.blocked}>
                {actionPending === 'start' ? <Loader2 className="size-4 animate-spin" /> : <PackageCheck className="size-4" />}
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
        <BatchWorkspace
          open={workspaceOpen}
          onOpenChange={(next) => { if (!next) closeWorkspace(); }}
          workspace={workspace}
          activeSequence={activeSequence}
          direction={direction}
          onNavigate={goTo}
          onAnimationEnd={() => setDirection(null)}
          canUpdate={canUpdate}
          canConfirm={canConfirm}
          canDiscard={canDiscard}
          canMutateCurrent={canMutateCurrent}
          canConfirmNow={canConfirmNow}
          packagingPendingEntryId={packagingPendingId}
          actionPending={actionPending}
          saveDecision={(entry, decision) => void saveDecision(entry, decision)}
          requestSkip={(entry) => setSkipTargetId(entry.id)}
          refreshSuggestion={refreshSuggestion}
          resetAllocation={resetAllocation}
          resumeBatch={resumeBatch}
          pauseBatch={pauseBatch}
          openConfirm={() => setConfirmOpen(true)}
          openDiscard={() => { setDiscardText(''); setDiscardOpen(true); }}
        />
      ) : null}

      <BatchHistory storeId={storeId} currentId={workspace?.batch.id ?? null} load={loadHistory} onView={(batchId) => void openBatch(batchId)} />

      <AlertDialog open={Boolean(skipTarget)} onOpenChange={(open) => { if (!open) setSkipTargetId(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Skip this order?</AlertDialogTitle>
            <AlertDialogDescription>
              {skipTarget ? `${skipTarget.order.code} stays ready to dispatch. Nothing is taken out of a rack.` : ''}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={actionPending === 'skip'}>Keep processing</AlertDialogCancel>
            <AlertDialogAction disabled={actionPending === 'skip' || !canUpdate || !isActive} onClick={(event) => { event.preventDefault(); void skipEntry(); }}>
              {actionPending === 'skip' ? <Loader2 className="size-4 animate-spin" /> : <SkipForward className="size-4" />} Skip order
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
            <AlertDialogCancel disabled={actionPending === 'confirm'}>Review batch</AlertDialogCancel>
            <AlertDialogAction disabled={actionPending === 'confirm' || !canConfirmNow} onClick={(event) => { event.preventDefault(); void confirmBatch(); }}>
              {actionPending === 'confirm' ? <Loader2 className="size-4 animate-spin" /> : <CheckCircle2 className="size-4" />} Confirm rack-out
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
          <Input autoComplete="off" aria-label="Type DISCARD to confirm" value={discardText} onChange={(event) => setDiscardText(event.target.value)} placeholder="Type DISCARD" className="min-h-11" disabled={actionPending === 'discard'} />
          <AlertDialogFooter>
            <AlertDialogCancel disabled={actionPending === 'discard'}>Keep batch</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              disabled={actionPending === 'discard' || discardText.trim() !== 'DISCARD' || !canDiscard || !batch || (!isActive && !isPaused)}
              onClick={(event) => { event.preventDefault(); void discardBatch(); }}
            >
              {actionPending === 'discard' ? <Loader2 className="size-4 animate-spin" /> : <XCircle className="size-4" />} Discard batch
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
