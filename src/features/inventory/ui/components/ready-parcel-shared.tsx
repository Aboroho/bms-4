'use client';

import Link from 'next/link';
import { AlertTriangle, Check, CheckCircle2, Clock3, History, Loader2, PackageOpen, RefreshCw, ShieldAlert, SkipForward, XCircle } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { formatDateTime } from '@/lib/dates';
import type { ReadyParcelBatchSummary, ReadyParcelEntryView, ReadyParcelWorkflowView } from '@/features/inventory/domain/ready-parcel.types';
import { can } from '@/lib/auth/authorize';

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

export function ParcelCard({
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

export function ProductImage({ src }: { src: string | null }) {
  return src
    ? <img src={src} alt="" className="size-16 shrink-0 rounded-lg border object-cover" loading="lazy" />
    : <span className="flex size-16 shrink-0 items-center justify-center rounded-lg border bg-muted"><PackageOpen className="size-6 text-muted-foreground" aria-hidden /></span>;
}

export function BatchHistory({ storeId, rows, currentId }: { storeId: string; rows: ReadyParcelBatchSummary[]; currentId: string | null }) {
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

export function CompletedSnapshot({ snapshot }: { snapshot: ReadyParcelWorkflowView['batch']['snapshot'] }) {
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
