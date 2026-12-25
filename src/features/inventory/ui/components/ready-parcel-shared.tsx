'use client';

import * as React from 'react';
import Link from 'next/link';
import { AlertTriangle, ArrowRight, Check, CheckCircle2, Clock3, History, Loader2, PackageOpen, RefreshCw, ShieldAlert, SkipForward, XCircle } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { formatDateTime } from '@/lib/dates';
import type { ReadyParcelBatchSummary, ReadyParcelEntryView, ReadyParcelWorkflowView } from '@/features/inventory/domain/ready-parcel.types';

/** Shared ready-parcel components: step nav, batch cards, status badges, helpers. */
export function ParcelStepNavigation({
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

export function BatchOverview({
  batch,
  entries,
  isActive,
  isPaused,
  isReadOnly,
  isCompleted,
  isDiscarded,
  canUpdate,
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
  navigate: (sequence: number) => void;
}) {
  const packagedConflicts = packageConflictsForEntries(entries);
  return (
    <>
      <div className="space-y-1">
        <h2 className="text-xl font-semibold">Review before rack-out</h2>
        <p className="text-sm text-muted-foreground">
          {batch.storeName} · {batch.creatorName} · {formatDateTime(batch.createdAt)} · {batch.totalOrders} parcel{batch.totalOrders === 1 ? '' : 's'}
          {isCompleted && batch.completedAt ? ` · Confirmed ${formatDateTime(batch.completedAt)}` : ''}
        </p>
      </div>
      {isPaused ? (
        <Alert><Clock3 className="size-4" /><AlertTitle>Batch paused</AlertTitle><AlertDescription>Resume to make changes.</AlertDescription></Alert>
      ) : null}
      {isCompleted ? (
        <Alert><CheckCircle2 className="size-4" /><AlertTitle>Completed batch</AlertTitle><AlertDescription>This is a read-only record of what was confirmed.</AlertDescription></Alert>
      ) : null}
      {isDiscarded ? (
        <Alert variant="destructive"><XCircle className="size-4" /><AlertTitle>Discarded by {batch.discardedByName ?? 'an authorized user'}</AlertTitle><AlertDescription>Nothing was moved.</AlertDescription></Alert>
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
          <AlertTitle>Rack selection needs attention</AlertTitle>
          <AlertDescription>{packagedConflicts.length} packaged parcel{packagedConflicts.length === 1 ? '' : 's'} can no longer be packed as saved. Review {packagedConflicts.length === 1 ? 'it' : 'them'} before confirming.</AlertDescription>
        </Alert>
      ) : null}
      {batch.unprocessedCount > 0 && !isReadOnly ? (
        <Alert>
          <Clock3 className="size-4" />
          <AlertTitle>{batch.unprocessedCount} parcel{batch.unprocessedCount === 1 ? '' : 's'} still need a decision</AlertTitle>
          <AlertDescription>Package or skip each one before confirming.</AlertDescription>
        </Alert>
      ) : null}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Parcels</CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          {entries.length === 0 ? <p className="px-4 pb-4 text-sm text-muted-foreground">No parcels in this batch.</p> : (
            <ul className="divide-y">
              {entries.map((entry) => (
                <li key={entry.id} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <p className="truncate font-medium"><span className="mr-2 font-mono text-xs text-muted-foreground">#{entry.sequence}</span>{entry.order.code}</p>
                    <p className="truncate text-xs text-muted-foreground">{entry.order.customerName} · {entry.order.lines.length} line(s) · {entry.order.lines.reduce((sum, line) => sum + line.quantity, 0)} unit(s)</p>
                    {entry.decision === 'PACKAGED' && entry.conflicts.length > 0 ? <p className="mt-1 text-xs text-destructive">{entry.conflicts[0]!.message}</p> : null}
                  </div>
                  <div className="flex shrink-0 items-center justify-between gap-2 sm:justify-end">
                    <DecisionBadge decision={entry.decision} />
                    {!isReadOnly ? (
                      <Button
                        type="button"
                        variant="outline"
                        className="min-h-10"
                        onClick={() => navigate(entry.sequence)}
                      >Review parcel {entry.sequence}</Button>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
      {isActive && !canUpdate ? <p className="text-sm text-muted-foreground">You do not have permission to change parcel decisions.</p> : null}
    </>
  );
}

/**
 * One order in the batch.
 *
 * The "completed packaging" checkbox lives *inside* this card and names the
 * order it belongs to, so there is never any doubt which parcel a decision
 * applies to. Rack allocations are shown as two separate visual chips — the
 * rack number and the quantity, `Rack 101 → 30` — which are indicators, not
 * buttons. All problems are reported once, in plain sentences, by product name
 * and SKU.
 */
export function ParcelCard({
  entry,
  readOnly,
  canUpdate,
  canMutate,
  pending,
  packagingPending,
  canTogglePackage,
  saveDecision,
  refreshSuggestion,
  resetAllocation,
}: {
  entry: ReadyParcelEntryView;
  readOnly: boolean;
  canUpdate: boolean;
  canMutate: boolean;
  /** Any card action (refresh/reset) is in flight — disables those buttons. */
  pending: boolean;
  /** This parcel's packaging toggle is saving; shown inline in the control. */
  packagingPending: boolean;
  canTogglePackage: boolean;
  saveDecision: (entry: ReadyParcelEntryView, decision: 'PACKAGED' | 'UNPROCESSED') => void;
  refreshSuggestion: (entry: ReadyParcelEntryView) => void;
  resetAllocation: (entry: ReadyParcelEntryView) => void;
}) {
  const order = entry.order;
  const allocation = entry.savedAllocation ?? entry.suggestion;
  const unitTotal = order.lines.reduce((sum, line) => sum + line.quantity, 0);
  const packagingId = `packaged-${entry.id}`;
  return (
    <Card className="overflow-hidden" data-order-code={order.code}>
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
            <div className="font-medium text-foreground">{unitTotal} unit{unitTotal === 1 ? '' : 's'} · one parcel</div>
          </div>
        </div>
        {order.deliveryAddress ? <p className="text-sm text-muted-foreground">{order.deliveryAddress}{[order.deliveryUpazila, order.deliveryDistrict].filter(Boolean).length ? ` · ${[order.deliveryUpazila, order.deliveryDistrict].filter(Boolean).join(', ')}` : ''}</p> : null}
      </CardHeader>
      <CardContent className="space-y-4 p-4 sm:p-5">
        {order.deliveryNote ? <div className="rounded-lg border bg-muted/30 p-3 text-sm"><span className="font-medium">Delivery note:</span> {order.deliveryNote}</div> : null}

        <div className="space-y-3" aria-label={`Products in ${order.code}`}>
          {order.lines.map((line) => {
            const lineAllocation = allocation.lines.find((row) => row.lineId === line.id);
            return (
              <div key={line.id} className="flex gap-3 rounded-xl border p-3">
                <ProductImage src={line.imageUrl} />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-col gap-1 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0">
                      {/* SKU only: the product title stays in the server snapshot but is not rendered. */}
                      <p className="font-mono text-sm font-medium">SKU {line.sku}</p>
                    </div>
                    <Badge variant="outline" className="self-start tabular-nums">Required × {line.quantity}</Badge>
                  </div>
                  <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
                    <span className="text-muted-foreground">Racks:</span>
                    {lineAllocation?.allocations.length ? (
                      <span className="flex flex-wrap items-center gap-1.5">
                        {lineAllocation.allocations.map((rack, index) => (
                          <RackAllocationChip key={`${rack.rackId}-${index}`} rackNumber={rack.rackNumber} quantity={rack.quantity} />
                        ))}
                      </span>
                    ) : <span className="text-muted-foreground">Not assigned to a rack</span>}
                  </div>
                  {lineAllocation && lineAllocation.shortfall > 0 ? <p className="mt-1 text-sm font-medium text-destructive">Short {lineAllocation.shortfall} of {lineAllocation.requiredQuantity} required.</p> : null}
                </div>
              </div>
            );
          })}
        </div>

        <ParcelConflicts entry={entry} allocation={allocation} />

        {!readOnly && entry.decision !== 'SKIPPED' && !entry.savedAllocation && entry.conflicts.length > 0 && canUpdate ? (
          <Button type="button" variant="outline" className="min-h-11" onClick={() => refreshSuggestion(entry)} disabled={pending || !canMutate}>
            {pending ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />} Refresh suggestion
          </Button>
        ) : null}

        {!readOnly && entry.savedAllocation ? (
          <div className="space-y-2 rounded-lg border bg-muted/30 p-3">
            <p className="text-sm text-muted-foreground">
              {entry.decision === 'PACKAGED'
                ? 'Rack selection saved for this parcel. Uncheck it to change the selection.'
                : 'This rack selection is saved and will be reused if you package the parcel again.'}
            </p>
            {entry.decision !== 'PACKAGED' && canUpdate ? (
              <Button type="button" variant="outline" className="min-h-11" onClick={() => resetAllocation(entry)} disabled={pending || !canMutate}>
                {pending ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />} Reset rack selection
              </Button>
            ) : null}
          </div>
        ) : null}

        {/*
          The packaging decision belongs to this order, so it is made here and
          the label names the order. While the save is in flight the spinner
          replaces the checkbox *inside this control only* — the rest of the
          workspace stays interactive, and the saved state appears once the
          server confirms. The toggle is not clickable again until it settles.
        */}
        {!readOnly ? (
          <label
            htmlFor={packagingId}
            data-testid="parcel-packaging-checkbox"
            aria-busy={packagingPending || undefined}
            className={`flex min-h-12 min-w-0 items-center gap-3 rounded-lg border px-3 py-2 ${entry.decision === 'PACKAGED' ? 'border-success/50 bg-success/5' : 'bg-background'} ${canTogglePackage && !packagingPending ? 'cursor-pointer' : 'cursor-not-allowed opacity-70'}`}
          >
            {packagingPending ? (
              <Loader2 className="size-4 shrink-0 animate-spin" aria-hidden="true" />
            ) : (
              <Checkbox
                id={packagingId}
                checked={entry.decision === 'PACKAGED'}
                onCheckedChange={(checked) => saveDecision(entry, checked ? 'PACKAGED' : 'UNPROCESSED')}
                disabled={!canTogglePackage}
                aria-label={`I have completed packaging order ${order.code}.`}
              />
            )}
            <span className="min-w-0">
              <span className="block truncate text-sm font-semibold">I have completed packaging {order.code}.</span>
              <span className="block truncate text-xs text-muted-foreground">
                {packagingPending
                  ? 'Saving…'
                  : entry.decision === 'PACKAGED'
                    ? 'Saved'
                    : entry.decision === 'SKIPPED'
                      ? 'Skipped · undo the skip to change this parcel'
                      : canUpdate ? 'Saves the decision for this order' : 'View-only access'}
              </span>
            </span>
          </label>
        ) : null}
      </CardContent>
    </Card>
  );
}

/**
 * `Rack 101 → 30` as two clearly separate chips: the rack, then the quantity.
 * These are visual indicators only — deliberately not buttons.
 */
export function RackAllocationChip({ rackNumber, quantity }: { rackNumber: number; quantity: number }) {
  return (
    <span className="inline-flex items-center gap-1" data-testid="rack-allocation">
      <span className="inline-flex items-center rounded-md border border-primary/30 bg-primary/10 px-2 py-1 text-xs font-semibold text-primary" data-testid="rack-allocation-rack">
        Rack {rackNumber}
      </span>
      <ArrowRight className="size-3 text-muted-foreground" aria-hidden="true" />
      <span className="inline-flex items-center rounded-md border border-success/30 bg-success/10 px-2 py-1 text-xs font-semibold tabular-nums text-success" data-testid="rack-allocation-quantity">
        {quantity}
      </span>
    </span>
  );
}

/**
 * One consolidated alert for everything wrong with this parcel, deduplicated by
 * message. Variants and the frozen allocation frequently describe the same
 * underlying problem, so they are merged into a single list rather than two
 * or three near-identical alerts.
 */
function ParcelConflicts({
  entry,
  allocation,
}: {
  entry: ReadyParcelEntryView;
  allocation: ReadyParcelEntryView['suggestion'];
}) {
  if (entry.decision === 'SKIPPED') return null;

  const messages: string[] = [];
  const seen = new Set<string>();
  const add = (message: string) => {
    if (!message || seen.has(message)) return;
    seen.add(message);
    messages.push(message);
  };

  for (const conflict of entry.conflicts) add(conflict.message);
  for (const variant of allocation.variants) {
    const label = itemLabelForEntry(entry, variant.stockItemId);
    if (variant.blockedByPending) {
      if (variant.pendingIn > 0 && variant.pendingOut > 0) add(`Complete the pending rack work before packaging ${label}.`);
      else if (variant.pendingIn > 0) add(`Complete the pending rack-in before packaging ${label}.`);
      else if (variant.pendingOut > 0) add(`Complete the pending rack-out before packaging ${label}.`);
    }
    if (variant.shortfall > 0) add(`Not enough stock is available in the selected racks for ${label}.`);
  }

  if (messages.length > 0) {
    return (
      <Alert variant="destructive" data-testid="parcel-conflicts">
        <ShieldAlert className="size-4" />
        <AlertTitle>This parcel needs attention</AlertTitle>
        <AlertDescription>
          <ul className="list-disc space-y-1 pl-4">
            {messages.map((message) => <li key={message}>{message}</li>)}
          </ul>
        </AlertDescription>
      </Alert>
    );
  }
  return (
    <Alert>
      <CheckCircle2 className="size-4" />
      <AlertTitle>Ready to pack</AlertTitle>
      <AlertDescription>{entry.savedAllocation ? 'Rack selection is saved for this parcel.' : 'Racks are assigned and nothing is pending.'}</AlertDescription>
    </Alert>
  );
}

/** The SKU for a stock item in this parcel — never its ID or title. */
function itemLabelForEntry(entry: ReadyParcelEntryView, stockItemId: string): string {
  const line = entry.order.lines.find((row) => row.stockItemId === stockItemId);
  return line ? line.sku : 'this product';
}

export function ProductImage({ src }: { src: string | null }) {
  return src
    ? <img src={src} alt="" className="size-16 shrink-0 rounded-lg border object-cover" loading="lazy" />
    : <span className="flex size-16 shrink-0 items-center justify-center rounded-lg border bg-muted"><PackageOpen className="size-6 text-muted-foreground" aria-hidden /></span>;
}

/**
 * Batch history, loaded only when the user asks for it.
 *
 * The Ready Parcel page does not fetch historical batches, so this component
 * starts as a single "Batch history" button. Pressing it calls the dedicated,
 * permission-checked history action once, shows a loading state while it runs,
 * and surfaces a clear error if it fails. Completed and discarded snapshots
 * still open from here exactly as before.
 */
export function BatchHistory({
  storeId,
  currentId,
  load,
  onView,
}: {
  storeId: string;
  currentId: string | null;
  load: () => Promise<{ ok: true; batches: ReadyParcelBatchSummary[] } | { ok: false; error: string }>;
  /** Opens the batch's workspace client-side; falls back to a link when absent. */
  onView?: (batchId: string) => void;
}) {
  const [state, setState] = React.useState<
    { status: 'idle' } | { status: 'loading' } | { status: 'error'; error: string } | { status: 'loaded'; batches: ReadyParcelBatchSummary[] }
  >({ status: 'idle' });

  const open = () => {
    setState({ status: 'loading' });
    void load().then((result) => {
      setState(result.ok ? { status: 'loaded', batches: result.batches } : { status: 'error', error: result.error });
    });
  };

  if (state.status === 'idle') {
    return (
      <Button type="button" variant="outline" className="min-h-11" onClick={open}>
        <History className="size-4" /> Batch history
      </Button>
    );
  }

  return (
    <Card data-testid="batch-history">
      <CardHeader className="flex-row items-center justify-between gap-3 space-y-0">
        <CardTitle className="flex items-center gap-2 text-base"><History className="size-4" /> Batch history</CardTitle>
        <Button type="button" variant="ghost" className="min-h-10 px-2" onClick={() => setState({ status: 'idle' })}>Hide</Button>
      </CardHeader>
      <CardContent>
        {state.status === 'loading' ? (
          <div className="flex min-h-16 items-center gap-2 text-sm text-muted-foreground" role="status" aria-live="polite">
            <Loader2 className="size-4 animate-spin" /> Loading batch history…
          </div>
        ) : state.status === 'error' ? (
          <div className="space-y-2">
            <p className="text-sm text-destructive" role="alert">{state.error}</p>
            <Button type="button" variant="outline" className="min-h-10" onClick={open}>Try again</Button>
          </div>
        ) : state.batches.length === 0 ? (
          <p className="text-sm text-muted-foreground">No completed or discarded batches yet.</p>
        ) : (
          <ul className="divide-y rounded-lg border">
            {state.batches.map((row) => (
              <li key={row.id} className="flex flex-col gap-2 px-3 py-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <p className="flex flex-wrap items-center gap-2 font-medium">Batch {row.id.slice(-8)} <BatchStatus status={row.status} /></p>
                  <p className="text-xs text-muted-foreground">{formatDateTime(row.completedAt ?? row.createdAt)} · {row.packagedCount} packaged · {row.skippedCount} skipped · {row.totalOrders} total · {row.creatorName}</p>
                </div>
                {onView ? (
                  <button type="button" onClick={() => onView(row.id)} aria-current={currentId === row.id ? 'page' : undefined} className="inline-flex min-h-10 items-center justify-center rounded-md border px-3 text-sm font-medium hover:bg-accent">View snapshot</button>
                ) : (
                  <Link href={batchHref(storeId, row.id)} aria-current={currentId === row.id ? 'page' : undefined} className="inline-flex min-h-10 items-center justify-center rounded-md border px-3 text-sm font-medium hover:bg-accent">View snapshot</Link>
                )}
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

export function CompletedSnapshot({ snapshot }: { snapshot: ReadyParcelWorkflowView['batch']['snapshot'] }) {
  if (!snapshot) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Confirmation record</CardTitle>
        <CardDescription>
          Confirmed by {snapshot.confirmedBy.name} on {formatDateTime(snapshot.completedAt)} · created by {snapshot.createdBy.name}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {snapshot.orders.map((order) => (
          <div key={`${snapshot.batchId}-${order.sequence}`} className="rounded-lg border p-3">
            <div className="flex flex-wrap items-center justify-between gap-2"><p className="font-semibold">#{order.sequence} · {order.order.code}</p><DecisionBadge decision={order.decision} /></div>
            <p className="mt-1 text-xs text-muted-foreground">{order.order.customerName} · {order.order.lines.length} line{order.order.lines.length === 1 ? '' : 's'}</p>
            {order.rackMutations.length ? (
              <p className="mt-2 flex flex-wrap items-center gap-1.5">
                {order.rackMutations.map((row, index) => <RackAllocationChip key={`${row.rackStockId}-${index}`} rackNumber={row.rackNumber} quantity={row.quantity} />)}
              </p>
            ) : <p className="mt-2 text-sm text-muted-foreground">No rack movement for this skipped order.</p>}
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

export function CountCard({ label, value, tone = 'muted' }: { label: string; value: number; tone?: 'success' | 'warning' | 'danger' | 'muted' }) {
  const toneClass = tone === 'success' ? 'border-success/30 bg-success/5' : tone === 'warning' ? 'border-warning/40 bg-warning/5' : tone === 'danger' ? 'border-destructive/30 bg-destructive/5' : 'bg-muted/30';
  return <div className={`rounded-lg border p-3 ${toneClass}`}><p className="text-xs text-muted-foreground">{label}</p><p className="text-2xl font-bold tabular-nums">{value}</p></div>;
}

export function BatchStatus({ status }: { status: ReadyParcelBatchSummary['status'] }) {
  switch (status) {
    case 'IN_PROGRESS': return <Badge variant="info">In progress</Badge>;
    case 'PAUSED': return <Badge variant="warning">Paused</Badge>;
    case 'COMPLETED': return <Badge variant="success">Completed</Badge>;
    case 'DISCARDED': return <Badge variant="destructive">Discarded</Badge>;
  }
}

export function DecisionBadge({ decision }: { decision: ReadyParcelEntryView['decision'] | 'PACKAGED' | 'SKIPPED' }) {
  if (decision === 'PACKAGED') return <Badge variant="success"><Check className="size-3" /> Packaged</Badge>;
  if (decision === 'SKIPPED') return <Badge variant="warning"><SkipForward className="size-3" /> Skipped</Badge>;
  return <Badge variant="muted"><Clock3 className="size-3" /> Unprocessed</Badge>;
}

export function decisionLabel(decision: ReadyParcelEntryView['decision']) {
  if (decision === 'PACKAGED') return 'packaged';
  if (decision === 'SKIPPED') return 'skipped';
  return 'unprocessed';
}

export function packageConflictsForEntries(entries: ReadyParcelEntryView[]) {
  return entries.filter((entry) => entry.decision === 'PACKAGED' && entry.conflicts.length > 0);
}

export function batchHref(storeId: string, batchId: string) {
  return `/inventory/racks/ready-parcel?store=${encodeURIComponent(storeId)}&batch=${encodeURIComponent(batchId)}`;
}
