'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { ArrowRight, Check, PackageCheck, RotateCcw, Truck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { ReceiveExchangeGoodsButton } from '@/features/returns/ui/components//receive-exchange-goods-button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { StatusBadge } from '@/components/shared/status-badge';
import { changeOrderLineAllocationAction } from '@/features/orders/server/actions';
import {
  allowedReturnDeliveryTransitions,
  RETURN_DELIVERY_STATUS_LABELS,
  type ReturnDeliveryStatus,
} from '@/features/orders/domain/policies/order-status.policy';
import { formatDateTime } from '@/lib/dates';
import { generateIdempotencyKey } from '@/lib/utils';

type StatusEvent = {
  id: string;
  fromStatus: string | null;
  toStatus: string;
  quantity: number | null;
  reason: string | null;
  note: string | null;
  actorName: string | null;
  createdAt: string;
};

type Allocation = {
  id: string;
  sku: string;
  variantLabel: string | null;
  imageUrl: string | null;
  quantity: number;
  availableQuantity: number;
  availableByTarget: Partial<Record<ReturnDeliveryStatus, number>>;
  status: string;
  history: StatusEvent[];
  exchangeReceipt?: {
    exchangeLinkId: string;
    exchangeOrderCode: string;
    productTitle: string;
    variantLabel: string | null;
    sku: string;
    quantity: number;
    storeId: string;
    storeName: string;
    canReceive: boolean;
  } | null;
};

type Draft = { targetStatus: ReturnDeliveryStatus | ''; quantity: string };

const STATUS_SET = new Set<string>(Object.keys(RETURN_DELIVERY_STATUS_LABELS));
const RECEIPT_STATUSES = new Set<ReturnDeliveryStatus>(['RETURNED', 'EXCHANGED', 'DAMAGED', 'LOST']);

function labelFor(status: string): string {
  return Object.prototype.hasOwnProperty.call(RETURN_DELIVERY_STATUS_LABELS, status)
    ? RETURN_DELIVERY_STATUS_LABELS[status as ReturnDeliveryStatus]
    : status.replaceAll('_', ' ').toLowerCase().replace(/^./, (character) => character.toUpperCase());
}

function needsPhysicalReceipt(target: ReturnDeliveryStatus): boolean {
  return RECEIPT_STATUSES.has(target);
}

function inventoryEffect(from: string, to: ReturnDeliveryStatus, quantity: number, storeName: string): string {
  if (to === 'RETURN_PROCESSING') {
    return 'No inventory adjustment. This records an expected return only; stock changes when the goods are physically received.';
  }
  if (from === 'DISPATCHED' && to === 'RETURNED') {
    return `Move ${quantity} unit(s) from Outgoing transit back to Available at ${storeName || 'the order store'}. Confirm physical receipt and inspection before recording this final outcome.`;
  }
  if (to === 'DELIVERED' && (from === 'RETURNED' || from === 'EXCHANGED')) {
    return `Move ${quantity} unit(s) from Available back into Complete at the original receipt location(s), undoing the receipt. The server rejects it if Available no longer holds the units.`;
  }
  if (to === 'DELIVERED') return 'No inventory adjustment.';
  if (to === 'DAMAGED') {
    return `Move ${quantity} unit(s) from Incoming transit to damaged inventory at ${storeName || 'the selected receiving store'}.`;
  }
  if (to === 'LOST') {
    return `Write off ${quantity} unit(s) from Incoming transit to Lost at ${storeName || 'the selected receiving store'}.`;
  }
  return `Move ${quantity} unit(s) from Incoming transit to Available at ${storeName || 'the selected receiving store'}, where they become sellable again.`;
}

function availableForTarget(allocation: Allocation, target: ReturnDeliveryStatus): number {
  return allocation.availableByTarget[target] ?? 0;
}

function visibleTargets(
  allocation: Allocation,
  canRecordDelivery: boolean,
  canStartReturn: boolean,
  canReceiveReturn: boolean,
): ReturnDeliveryStatus[] {
  return allowedReturnDeliveryTransitions(allocation.status).filter((target) => {
    if (availableForTarget(allocation, target) <= 0 || target === 'EXCHANGED') return false;
    if (target === 'RETURN_PROCESSING') return canStartReturn;
    if (allocation.status === 'DISPATCHED' && target === 'RETURNED') return canReceiveReturn;
    if (allocation.status === 'RETURN_PROCESSING' && ['RETURNED', 'DAMAGED', 'LOST'].includes(target)) return canReceiveReturn;
    if (target === 'DELIVERED') return canRecordDelivery;
    return false;
  });
}

/** Product history and per-allocation status controls for the order's Return & Delivery module. */
export function LineOutcomesPanel({
  orderId,
  version,
  allocations,
  canRecordDelivery,
  canStartReturn,
  canReceiveReturn,
  stores,
  defaultStoreId,
}: {
  orderId: string;
  version: number;
  allocations: Allocation[];
  canRecordDelivery: boolean;
  canStartReturn: boolean;
  canReceiveReturn: boolean;
  stores: Array<{ id: string; name: string }>;
  defaultStoreId: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  const [drafts, setDrafts] = React.useState<Record<string, Draft>>({});
  const [activeAllocationId, setActiveAllocationId] = React.useState<string | null>(null);
  const [reason, setReason] = React.useState('');
  const [note, setNote] = React.useState('');
  const [storeId, setStoreId] = React.useState(defaultStoreId);
  const [physicallyReceivedAndInspected, setPhysicallyReceivedAndInspected] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const activeAllocation = allocations.find((allocation) => allocation.id === activeAllocationId) ?? null;
  const activeDraft = activeAllocation ? drafts[activeAllocation.id] : undefined;
  const activeTarget = activeDraft?.targetStatus || '';
  const activeQuantity = Number(activeDraft?.quantity ?? 0);
  const needsReceipt = Boolean(activeTarget && needsPhysicalReceipt(activeTarget));
  const directCourierReturn = activeAllocation?.status === 'DISPATCHED' && activeTarget === 'RETURNED';
  const activeStoreName = stores.find((store) => store.id === storeId)?.name ?? '';
  const canConfirm = Boolean(
    activeAllocation && activeTarget &&
      Number.isInteger(activeQuantity) && activeQuantity > 0 && activeQuantity <= availableForTarget(activeAllocation, activeTarget) &&
      (!needsReceipt || Boolean(storeId)) &&
      (!directCourierReturn || physicallyReceivedAndInspected),
  );

  const openConfirmation = (allocation: Allocation) => {
    const draft = drafts[allocation.id] ?? { targetStatus: '', quantity: String(allocation.availableQuantity) };
    if (!draft.targetStatus) return;
    setDrafts((current) => ({ ...current, [allocation.id]: draft }));
    setReason('');
    setNote('');
    setStoreId(defaultStoreId || stores[0]?.id || '');
    setPhysicallyReceivedAndInspected(false);
    setError(null);
    setActiveAllocationId(allocation.id);
  };

  const closeConfirmation = () => {
    if (pending) return;
    setActiveAllocationId(null);
    setError(null);
  };

  const confirmTransition = () => {
    if (!activeAllocation || !activeTarget || !canConfirm || pending) return;
    startTransition(async () => {
      const result = await changeOrderLineAllocationAction({
        orderId,
        orderLineId: activeAllocation.id,
        expectedVersion: version,
        idempotencyKey: generateIdempotencyKey(),
        quantity: activeQuantity,
        targetStatus: activeTarget,
        storeId: needsReceipt ? storeId : null,
        physicallyReceivedAndInspected,
        reason: reason.trim() || null,
        note: note.trim() || null,
      });
      if (!result.ok) {
        setError(result.error);
        toast.error(result.error);
        return;
      }
      toast.success(`${activeQuantity} unit(s) changed to ${labelFor(activeTarget)}.`);
      setDrafts((current) => {
        const next = { ...current };
        delete next[activeAllocation.id];
        return next;
      });
      setActiveAllocationId(null);
      setError(null);
      router.refresh();
    });
  };

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex flex-wrap items-center gap-2 text-base">
            <Truck className="size-4" /> Product history &amp; quantity status
          </CardTitle>
          <CardDescription>
            Each row is an independently tracked quantity allocation. Use the controls on that row to move only the selected units; partial changes split a new allocation. Linked exchange goods are received here so their original line, link and inventory movement settle together.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {allocations.length === 0 ? (
            <p className="rounded-md border p-4 text-center text-sm text-muted-foreground">
              No dispatched quantity allocations yet. Product delivery history appears after the order is dispatched.
            </p>
          ) : allocations.map((allocation) => {
            const targets = visibleTargets(allocation, canRecordDelivery, canStartReturn, canReceiveReturn);
            const draft = drafts[allocation.id] ?? { targetStatus: '', quantity: String(allocation.availableQuantity) };
            const quantity = Number(draft.quantity);
            const targetAvailable = draft.targetStatus
              ? availableForTarget(allocation, draft.targetStatus)
              : allocation.availableQuantity;
            const validQuantity = Number.isInteger(quantity) && quantity > 0 && quantity <= targetAvailable;
            const isValidTarget = !draft.targetStatus || targets.includes(draft.targetStatus);
            return (
              <article key={allocation.id} className="min-w-0 rounded-lg border bg-card p-3">
                <div className="grid min-w-0 gap-3 lg:grid-cols-[minmax(0,1.2fr)_minmax(12rem,0.75fr)_7rem_auto] lg:items-center">
                  <div className="flex min-w-0 items-start gap-3">
                    {allocation.imageUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={allocation.imageUrl} alt="" className="size-12 shrink-0 rounded-md border object-cover" />
                    ) : (
                      <span className="flex size-12 shrink-0 items-center justify-center rounded-md border bg-muted text-muted-foreground">
                        <PackageCheck className="size-5" aria-hidden />
                      </span>
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="break-all font-mono text-sm font-semibold">{allocation.sku}</p>
                      {allocation.variantLabel ? <p className="break-words text-xs text-muted-foreground">{allocation.variantLabel}</p> : null}
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs">
                        <StatusBadge status={allocation.status} label={labelFor(allocation.status)} />
                        <span className="text-muted-foreground">Allocation quantity</span>
                        <span className="font-medium tabular-nums">{allocation.quantity}</span>
                        <span className="text-muted-foreground">Available</span>
                        <span className="font-medium tabular-nums">{allocation.availableQuantity}</span>
                      </div>
                    </div>
                  </div>

                  {targets.length > 0 ? (
                    <Select
                      value={draft.targetStatus || undefined}
                      onValueChange={(value) => {
                        const targetStatus = value as ReturnDeliveryStatus;
                        const maximum = availableForTarget(allocation, targetStatus);
                        const currentQuantity = Number(draft.quantity);
                        setDrafts((current) => ({
                          ...current,
                          [allocation.id]: {
                            targetStatus,
                            quantity: Number.isInteger(currentQuantity) && currentQuantity > 0 && currentQuantity <= maximum
                              ? draft.quantity
                              : String(maximum),
                          },
                        }));
                      }}
                    >
                      <SelectTrigger aria-label={`Target status for ${allocation.sku}`} className="min-w-0">
                        <SelectValue placeholder="Choose target status" />
                      </SelectTrigger>
                      <SelectContent>
                        {targets.map((target) => (
                          <SelectItem key={target} value={target}>{RETURN_DELIVERY_STATUS_LABELS[target]}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  ) : allocation.exchangeReceipt ? (
                    <p className="rounded-md border border-warning/40 bg-warning/5 px-3 py-2 text-center text-xs text-muted-foreground">Original goods awaiting receipt</p>
                  ) : (
                    <p className="rounded-md bg-muted/40 px-3 py-2 text-center text-xs text-muted-foreground">No available transition</p>
                  )}

                  {targets.length > 0 ? (
                    <div className="space-y-1">
                      <Label htmlFor={`allocation-quantity-${allocation.id}`} className="text-xs text-muted-foreground">Quantity</Label>
                      <Input
                        id={`allocation-quantity-${allocation.id}`}
                        type="number"
                        min={1}
                        max={targetAvailable}
                        step={1}
                        inputMode="numeric"
                        value={draft.quantity}
                        aria-label={`Quantity for ${allocation.sku}`}
                        onChange={(event) => setDrafts((current) => ({
                          ...current,
                          [allocation.id]: { ...draft, quantity: event.target.value },
                        }))}
                      />
                    </div>
                  ) : null}

                  {targets.length > 0 ? (
                    <Button
                      type="button"
                      className="w-full lg:w-auto"
                      disabled={!draft.targetStatus || !isValidTarget || !validQuantity}
                      onClick={() => openConfirmation(allocation)}
                    >
                      <RotateCcw className="size-4" />
                      Change to {draft.targetStatus ? RETURN_DELIVERY_STATUS_LABELS[draft.targetStatus] : '…'}
                    </Button>
                  ) : allocation.exchangeReceipt ? (
                    allocation.exchangeReceipt.canReceive ? (
                      <ReceiveExchangeGoodsButton
                        exchangeLinkId={allocation.exchangeReceipt.exchangeLinkId}
                        exchangeOrderCode={allocation.exchangeReceipt.exchangeOrderCode}
                        productTitle={allocation.exchangeReceipt.productTitle}
                        variantLabel={allocation.exchangeReceipt.variantLabel}
                        sku={allocation.exchangeReceipt.sku}
                        quantity={allocation.exchangeReceipt.quantity}
                        storeId={allocation.exchangeReceipt.storeId}
                        storeName={allocation.exchangeReceipt.storeName}
                      />
                    ) : (
                      <p className="rounded-md border px-3 py-2 text-center text-xs text-muted-foreground">Exchange permission and receiving-store access required</p>
                    )
                  ) : null}
                </div>

                <div className="mt-3 border-t pt-3">
                  <p className="mb-2 text-xs font-medium">Status transition history</p>
                  {allocation.history.length === 0 ? (
                    <p className="text-xs text-muted-foreground">No dispatched-or-later transition has been recorded for this allocation.</p>
                  ) : (
                    <ol className="space-y-2">
                      {allocation.history.map((event, index) => (
                        <li key={event.id} className="flex min-w-0 flex-col gap-1 rounded-md bg-muted/30 px-2.5 py-2 text-xs sm:flex-row sm:items-start sm:justify-between sm:gap-3">
                          <div className="min-w-0 space-y-1">
                            <p className="flex flex-wrap items-center gap-1.5">
                              {index === 0 && event.toStatus === 'DISPATCHED' ? (
                                <StatusBadge status="DISPATCHED" label={RETURN_DELIVERY_STATUS_LABELS.DISPATCHED} />
                              ) : (
                                <>
                                  {event.fromStatus && STATUS_SET.has(event.fromStatus) ? <StatusBadge status={event.fromStatus} label={labelFor(event.fromStatus)} /> : null}
                                  {event.fromStatus && STATUS_SET.has(event.fromStatus) ? <ArrowRight className="size-3 shrink-0 text-muted-foreground" aria-hidden /> : null}
                                  <StatusBadge status={event.toStatus} label={labelFor(event.toStatus)} />
                                </>
                              )}
                              {event.quantity !== null ? <span className="text-muted-foreground">· {event.quantity} unit(s)</span> : null}
                            </p>
                            {event.reason ? <p className="break-words text-muted-foreground">Reason: {event.reason}</p> : null}
                            {event.note ? <p className="break-words text-muted-foreground">Note: {event.note}</p> : null}
                          </div>
                          <p className="shrink-0 text-left text-muted-foreground sm:text-right">
                            {event.actorName ?? 'System'} · {formatDateTime(event.createdAt)}
                          </p>
                        </li>
                      ))}
                    </ol>
                  )}
                </div>
              </article>
            );
          })}
        </CardContent>
      </Card>

      <ResponsiveDialog mobileDefaultHeight={0.68}
        open={Boolean(activeAllocation && activeTarget)}
        onOpenChange={(open) => { if (!open) closeConfirmation(); }}
        title={activeTarget ? `Confirm change to ${labelFor(activeTarget)}` : 'Confirm quantity status change'}
        description="Only this allocation and quantity will change. The status history and inventory ledger are recorded atomically."
        maxWidth="max-w-xl"
        footer={
          <>
            <Button type="button" variant="outline" onClick={closeConfirmation} disabled={pending}>Cancel</Button>
            <Button type="button" onClick={confirmTransition} loading={pending} disabled={!canConfirm || pending}>
              <Check className="size-4" /> Confirm change
            </Button>
          </>
        }
      >
        {activeAllocation && activeTarget ? (
          <div className="space-y-4">
            {error ? <p className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive" role="alert">{error}</p> : null}
            <dl className="grid gap-2 rounded-md border p-3 text-sm sm:grid-cols-2">
              <div className="min-w-0"><dt className="text-xs text-muted-foreground">SKU</dt><dd className="break-all font-mono font-medium">{activeAllocation.sku}</dd></div>
              {activeAllocation.variantLabel ? <div className="min-w-0"><dt className="text-xs text-muted-foreground">Variant</dt><dd className="break-words">{activeAllocation.variantLabel}</dd></div> : null}
              <div><dt className="text-xs text-muted-foreground">Current status</dt><dd><StatusBadge status={activeAllocation.status} label={labelFor(activeAllocation.status)} /></dd></div>
              <div><dt className="text-xs text-muted-foreground">Target status</dt><dd><StatusBadge status={activeTarget} label={labelFor(activeTarget)} /></dd></div>
              <div><dt className="text-xs text-muted-foreground">Quantity being changed</dt><dd className="font-semibold tabular-nums">{activeQuantity}</dd></div>
              <div className="sm:col-span-2"><dt className="text-xs text-muted-foreground">Inventory effect</dt><dd className="mt-0.5 break-words">{inventoryEffect(activeAllocation.status, activeTarget, activeQuantity, activeStoreName)}</dd></div>
            </dl>

            {directCourierReturn ? (
              <label className="flex items-start gap-3 rounded-md border border-amber-500/40 bg-amber-500/5 p-3 text-sm">
                <input
                  type="checkbox"
                  checked={physicallyReceivedAndInspected}
                  onChange={(event) => setPhysicallyReceivedAndInspected(event.target.checked)}
                  className="mt-0.5 size-4 rounded border-input"
                />
                <span>I confirm these goods have been physically received from the courier and inspected.</span>
              </label>
            ) : null}

            {needsReceipt ? (
              <div className="space-y-1.5">
                <Label htmlFor="return-delivery-receiving-store">Received at store</Label>
                <Select value={storeId || undefined} onValueChange={setStoreId}>
                  <SelectTrigger id="return-delivery-receiving-store" aria-label="Received at store">
                    <SelectValue placeholder="Choose receiving store" />
                  </SelectTrigger>
                  <SelectContent>
                    {stores.map((store) => <SelectItem key={store.id} value={store.id}>{store.name}</SelectItem>)}
                  </SelectContent>
                </Select>
                {stores.length === 0 ? <p className="text-xs text-destructive">No active store is available for receiving these goods.</p> : null}
              </div>
            ) : null}

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="return-delivery-reason">Reason <span className="font-normal text-muted-foreground">(optional)</span></Label>
                <Textarea id="return-delivery-reason" value={reason} onChange={(event) => setReason(event.target.value)} maxLength={500} rows={2} placeholder="Add a reason if helpful" />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="return-delivery-note">Note <span className="font-normal text-muted-foreground">(optional)</span></Label>
                <Textarea id="return-delivery-note" value={note} onChange={(event) => setNote(event.target.value)} maxLength={500} rows={2} placeholder="Add an optional note" />
              </div>
            </div>
          </div>
        ) : null}
      </ResponsiveDialog>
    </div>
  );
}
