'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { ArrowRight, Check, ChevronDown, PackageCheck, RotateCcw, Truck } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { StatusBadge } from '@/components/shared/status-badge';
import { changeOrderLineAllocationAction } from '@/features/orders/server/actions';
import { cancelExchangeAction, receiveExchangeGoodsAction } from '@/features/returns/server/actions';
import {
  allowedReturnDeliveryTransitions,
  RETURN_DELIVERY_STATUS_LABELS,
  type ReturnDeliveryStatus,
} from '@/features/orders/domain/policies/order-status.policy';
import { formatDateTime } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { generateIdempotencyKey } from '@/lib/utils';

type StatusEvent = {
  id: string;
  fromStatus: string | null;
  toStatus: string;
  quantity: number | null;
  reason: string | null;
  note: string | null;
  actorName: string | null;
  /** True when a system writer generated the record; only user reasons show. */
  isSystem?: boolean;
  createdAt: string;
};

/** A replacement item on the linked exchange order, with the price it sold for. */
type ExchangeItem = {
  id: string;
  sku: string;
  productTitle: string;
  variantLabel: string | null;
  quantity: number;
  unitPrice: string;
  lineTotal: string;
};

type ExchangeReceipt = {
  exchangeLinkId: string;
  exchangeOrderCode: string;
  productTitle: string;
  variantLabel: string | null;
  sku: string;
  quantity: number;
  storeId: string;
  storeName: string;
  canReceive: boolean;
  exchangeItems: ExchangeItem[];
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
  exchangeReceipt?: ExchangeReceipt | null;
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

/**
 * What the signed-in user may do with one line quantity. Each outcome has its
 * own granular permission, so the set is passed per target rather than as one
 * blanket "can receive returns" flag — exactly what the server enforces.
 */
export type LineOutcomePermissions = {
  markDelivered: boolean;
  startReturnProcessing: boolean;
  markReturned: boolean;
  markDamaged: boolean;
  markLost: boolean;
};

function visibleTargets(
  allocation: Allocation,
  permissions: LineOutcomePermissions,
): ReturnDeliveryStatus[] {
  return allowedReturnDeliveryTransitions(allocation.status).filter((target) => {
    // Exchange processing and Exchanged are never generic line-status actions:
    // they belong to the exchange workflow, which has its own control below.
    if (target === 'EXCHANGED' || target === 'EXCHANGE_PROCESSING') return false;
    if (availableForTarget(allocation, target) <= 0) return false;
    if (target === 'RETURN_PROCESSING') return permissions.startReturnProcessing;
    if (target === 'RETURNED') return permissions.markReturned;
    if (target === 'DAMAGED') return permissions.markDamaged;
    if (target === 'LOST') return permissions.markLost;
    if (target === 'DELIVERED') return permissions.markDelivered;
    return false;
  });
}

/**
 * An exchange-processing line is not an ordinary transition: the units sit in
 * exchange transit until the customer's original goods arrive. The two honest
 * outcomes re-use the exchange workflows that already own this state:
 *
 *   Returned  → the goods arrived, so `receiveExchangeGoods` posts the receipt.
 *   Delivered → they never came back, which cancels the linked replacement and
 *               requires a reason, exactly like `cancelExchange` already does.
 */
type ExchangeTarget = Extract<ReturnDeliveryStatus, 'RETURNED' | 'DELIVERED'>;

function exchangeTargets(
  allocation: Allocation,
  canCancelExchange: boolean,
): ExchangeTarget[] {
  if (allocation.status !== 'EXCHANGE_PROCESSING' || !allocation.exchangeReceipt) return [];
  const targets: ExchangeTarget[] = [];
  if (allocation.exchangeReceipt.canReceive) targets.push('RETURNED');
  if (canCancelExchange) targets.push('DELIVERED');
  return targets;
}

/**
 * The replacement item's own sold price — never the returned item's price or cost.
 *
 * `boxed` is the full block shown beside the status choice; the lighter list is
 * for the history row, so the same money is never presented twice at full weight.
 */
function ExchangeItemPrices({ receipt, boxed = false }: { receipt: ExchangeReceipt; boxed?: boolean }) {
  if (receipt.exchangeItems.length === 0) return null;
  return (
    <div className={boxed ? 'mt-2 rounded-md border bg-muted/20 px-2.5 py-2 text-xs' : 'mt-2 text-xs'}>
      <p className="font-medium">
        Exchange item sold price
        <span className="ml-1 font-normal text-muted-foreground">· replacement {receipt.exchangeOrderCode}</span>
      </p>
      <ul className={boxed ? 'mt-1 space-y-1' : 'mt-0.5 space-y-0.5'}>
        {receipt.exchangeItems.map((item) => (
          <li key={item.id} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
            {/* The SKU is the identifier here — no product titles or variants. */}
            <span className={`min-w-0 break-all font-mono ${boxed ? 'font-medium' : ''}`}>{item.sku}</span>
            <span className="shrink-0 tabular-nums">
              {formatMoney(item.unitPrice)} each
              {item.quantity > 1 ? <span className="text-muted-foreground"> · {item.quantity} = {formatMoney(item.lineTotal)}</span> : null}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Product history and per-allocation status controls for the order's Return & Delivery module. */
export function LineOutcomesPanel({
  orderId,
  version,
  allocations,
  lineOutcomePermissions,
  canCancelExchange,
  stores,
  defaultStoreId,
}: {
  orderId: string;
  version: number;
  allocations: Allocation[];
  /** One flag per granular line-outcome permission, resolved for this order's own store. */
  lineOutcomePermissions: LineOutcomePermissions;
  /** Holds both exchange cancellation and order cancellation; needed for Returned → Delivered. */
  canCancelExchange: boolean;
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
  /*
   * Line transitions start collapsed: most visits to this tab are about reading
   * product history, and a dozen open selects made the section look far busier
   * than the one line that usually needs changing.
   */
  const [transitionsOpen, setTransitionsOpen] = React.useState(false);
  /* Product history per allocation starts collapsed; each line opens on its own. */
  const [openHistory, setOpenHistory] = React.useState<Record<string, boolean>>({});

  const activeAllocation = allocations.find((allocation) => allocation.id === activeAllocationId) ?? null;
  const activeDraft = activeAllocation ? drafts[activeAllocation.id] : undefined;
  const activeTarget = activeDraft?.targetStatus || '';
  const activeQuantity = activeAllocation ? (activeAllocation.exchangeReceipt && activeAllocation.status === 'EXCHANGE_PROCESSING'
    ? activeAllocation.exchangeReceipt.quantity
    : Number(activeDraft?.quantity ?? 0)) : 0;
  /* An exchange-processing line settles through the exchange workflows, not the quantity transition. */
  const activeExchange = activeAllocation && activeAllocation.status === 'EXCHANGE_PROCESSING' && activeAllocation.exchangeReceipt
    ? activeAllocation.exchangeReceipt
    : null;
  const activeStoreName = stores.find((store) => store.id === storeId)?.name ?? '';
  const exchangeReceiptStoreName = activeExchange
    ? (stores.find((store) => store.id === activeExchange.storeId)?.name || activeExchange.storeName)
    : '';
  const directCourierReturn = activeAllocation?.status === 'DISPATCHED' && activeTarget === 'RETURNED';
  const reasonRequired = activeExchange
    ? activeTarget === 'DELIVERED'
    : false;
  const needsReceipt = !activeExchange && Boolean(activeTarget && needsPhysicalReceipt(activeTarget as ReturnDeliveryStatus));
  const canConfirm = activeExchange
    ? activeTarget === 'RETURNED'
      ? activeExchange.canReceive
      : activeTarget === 'DELIVERED'
        ? canCancelExchange && reason.trim().length >= 5
        : false
    : Boolean(
        activeAllocation && activeTarget &&
          Number.isInteger(activeQuantity) && activeQuantity > 0 && activeQuantity <= availableForTarget(activeAllocation, activeTarget as ReturnDeliveryStatus) &&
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

  const finish = (message: string) => {
    if (activeAllocation) {
      setDrafts((current) => {
        const next = { ...current };
        delete next[activeAllocation.id];
        return next;
      });
    }
    toast.success(message);
    setActiveAllocationId(null);
    setError(null);
    router.refresh();
  };

  const confirmTransition = () => {
    if (!activeAllocation || !activeTarget || !canConfirm || pending) return;
    startTransition(async () => {
      /*
       * Exchange-processing lines run through the exchange commands that already
       * own this state; the ordinary quantity transition is refused for them by
       * the server, and nothing here writes the database directly.
       */
      if (activeExchange) {
        if (activeTarget === 'RETURNED') {
          const result = await receiveExchangeGoodsAction({
            exchangeLinkId: activeExchange.exchangeLinkId,
            storeId: activeExchange.storeId,
            note: note.trim() || null,
            idempotencyKey: `exchange-receipt-${activeExchange.exchangeLinkId}-${Date.now()}`,
          });
          if (!result.ok) {
            setError(result.error);
            toast.error(result.error);
            return;
          }
          finish(`${result.data.units} original unit(s) returned to ${exchangeReceiptStoreName || 'stock'}.`);
          return;
        }
        const result = await cancelExchangeAction({
          exchangeLinkId: activeExchange.exchangeLinkId,
          reason: reason.trim(),
        });
        if (!result.ok) {
          setError(result.error);
          toast.error(result.error);
          return;
        }
        finish(`Recorded as delivered. Replacement order ${activeExchange.exchangeOrderCode} was cancelled.`);
        return;
      }

      const result = await changeOrderLineAllocationAction({
        orderId,
        orderLineId: activeAllocation.id,
        expectedVersion: version,
        idempotencyKey: generateIdempotencyKey(),
        quantity: activeQuantity,
        targetStatus: activeTarget as ReturnDeliveryStatus,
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
      finish(`${activeQuantity} unit(s) changed to ${labelFor(activeTarget)}.`);
    });
  };

  // Only lines that actually have a valid transition belong in the section.
  const transitionRows = allocations
    .map((allocation) => ({
      allocation,
      targets: visibleTargets(allocation, lineOutcomePermissions),
      exchange: exchangeTargets(allocation, canCancelExchange),
    }))
    .filter((row) => row.targets.length > 0 || row.exchange.length > 0);

  return (
    <div className="space-y-4">
      {transitionRows.length > 0 ? (
        <Card>
          <button
            type="button"
            aria-expanded={transitionsOpen}
            aria-controls="line-status-transitions"
            onClick={() => setTransitionsOpen((open) => !open)}
            className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left"
          >
            <span className="min-w-0">
              <span className="flex flex-wrap items-center gap-2 text-base font-semibold">
                <RotateCcw className="size-4 shrink-0" aria-hidden />
                Line status transitions
                <Badge variant="secondary">{transitionRows.length} line{transitionRows.length === 1 ? '' : 's'}</Badge>
              </span>
              <span className="mt-0.5 block text-xs text-muted-foreground">
                {transitionsOpen
                  ? 'Pick a target status for one line, then confirm. Each change is recorded with its inventory effect.'
                  : 'Open to record a return, a delivery outcome or an exchange receipt for the lines that can still change.'}
              </span>
            </span>
            <ChevronDown
              aria-hidden
              className={`size-4 shrink-0 text-muted-foreground transition-transform ${transitionsOpen ? 'rotate-180' : ''}`}
            />
          </button>
          {transitionsOpen ? (
            <CardContent id="line-status-transitions" className="space-y-3 border-t pt-3">
              {transitionRows.map(({ allocation, targets, exchange }) => {
                const draft = drafts[allocation.id] ?? { targetStatus: '', quantity: String(allocation.availableQuantity) };
                const quantity = Number(draft.quantity);
                const targetAvailable = draft.targetStatus
                  ? availableForTarget(allocation, draft.targetStatus as ReturnDeliveryStatus)
                  : allocation.availableQuantity;
                const validQuantity = Number.isInteger(quantity) && quantity > 0 && quantity <= targetAvailable;
                const isExchangeRow = exchange.length > 0;
                // An exchange row's options come from the exchange outcomes, not the quantity matrix.
                const isValidTarget = !draft.targetStatus || (isExchangeRow
                  ? exchange.includes(draft.targetStatus as ExchangeTarget)
                  : targets.includes(draft.targetStatus as ReturnDeliveryStatus));
                const optionValues: Array<{ value: ReturnDeliveryStatus; label: string }> = isExchangeRow
                  ? exchange.map((value) => ({ value, label: labelFor(value) }))
                  : targets.map((value) => ({ value, label: RETURN_DELIVERY_STATUS_LABELS[value] }));
                return (
                  <article key={allocation.id} className="min-w-0 rounded-lg border bg-card p-3">
                    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5 text-xs">
                      <span className="break-all font-mono text-sm font-semibold">{allocation.sku}</span>
                      {allocation.variantLabel ? <span className="text-muted-foreground">{allocation.variantLabel}</span> : null}
                      <StatusBadge status={allocation.status} label={labelFor(allocation.status)} />
                      <span className="text-muted-foreground">
                        Allocated <span className="font-medium tabular-nums text-foreground">{allocation.quantity}</span> ·
                        {' '}available <span className="font-medium tabular-nums text-foreground">{isExchangeRow ? allocation.exchangeReceipt?.quantity ?? 0 : allocation.availableQuantity}</span>
                      </span>
                    </div>

                    {isExchangeRow && allocation.exchangeReceipt ? <ExchangeItemPrices receipt={allocation.exchangeReceipt} boxed /> : null}

                    {optionValues.length === 0 ? (
                      <p className="mt-2 rounded-md border border-warning/40 bg-warning/5 px-3 py-2 text-xs text-muted-foreground">
                        {allocation.exchangeReceipt
                          ? 'Exchange permission and receiving-store access required'
                          : 'No available transition'}
                      </p>
                    ) : (
                      <div className={`mt-2 grid min-w-0 gap-2 ${isExchangeRow ? 'sm:grid-cols-[minmax(0,20rem)_auto]' : 'sm:grid-cols-[minmax(0,20rem)_6.5rem_auto]'} sm:items-end sm:justify-start`}>
                        <div className="space-y-1">
                          <Label htmlFor={`allocation-status-${allocation.id}`} className="text-xs text-muted-foreground">Target status</Label>
                          <Select
                            value={draft.targetStatus || undefined}
                            onValueChange={(value) => {
                              const targetStatus = value as ReturnDeliveryStatus;
                              const maximum = isExchangeRow
                                ? allocation.exchangeReceipt?.quantity ?? 0
                                : availableForTarget(allocation, targetStatus);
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
                            <SelectTrigger id={`allocation-status-${allocation.id}`} aria-label={`Target status for ${allocation.sku}`} className="min-w-0">
                              <SelectValue placeholder="Choose target status" />
                            </SelectTrigger>
                            <SelectContent>
                              {optionValues.map((option) => (
                                <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>

                        {isExchangeRow ? null : (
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
                        )}

                        <Button
                          type="button"
                          className="w-full sm:w-auto"
                          disabled={!draft.targetStatus || !isValidTarget || (!isExchangeRow && !validQuantity)}
                          onClick={() => openConfirmation(allocation)}
                        >
                          <RotateCcw className="size-4" />
                          Change to {draft.targetStatus ? labelFor(draft.targetStatus) : '…'}
                        </Button>
                      </div>
                    )}


                  </article>
                );
              })}
            </CardContent>
          ) : null}
        </Card>
      ) : null}

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex flex-wrap items-center gap-2 text-base">
            <Truck className="size-4" /> Product history &amp; quantity status
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          {allocations.length === 0 ? (
            <p className="rounded-md border p-4 text-center text-sm text-muted-foreground">
              No dispatched quantity allocations yet. Product delivery history appears after the order is dispatched.
            </p>
          ) : allocations.map((allocation) => {
            const row = transitionRows.find((candidate) => candidate.allocation.id === allocation.id);
            return (
              <article key={allocation.id} className="min-w-0 rounded-lg border bg-card p-3">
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
                    <p className="mt-1.5 text-xs text-muted-foreground">
                      {row
                        ? `${row.targets.length + row.exchange.length} status change${row.targets.length + row.exchange.length === 1 ? '' : 's'} available — open Line status transitions.`
                        : allocation.exchangeReceipt
                          ? allocation.exchangeReceipt.canReceive
                            ? `Original goods awaiting receipt from ${allocation.exchangeReceipt.exchangeOrderCode}.`
                            : 'Exchange permission and receiving-store access required'
                          : 'No available transition'}
                    </p>
                    {allocation.status === 'EXCHANGE_PROCESSING' && allocation.exchangeReceipt
                      ? <ExchangeItemPrices receipt={allocation.exchangeReceipt} />
                      : null}
                  </div>
                </div>

                <div className="mt-3 border-t pt-3">
                  <button
                    type="button"
                    onClick={() => setOpenHistory((current) => ({ ...current, [allocation.id]: !current[allocation.id] }))}
                    aria-expanded={Boolean(openHistory[allocation.id])}
                    aria-controls={`allocation-history-${allocation.id}`}
                    className="flex w-full items-center justify-between gap-2 rounded-md px-1 py-1 text-left text-xs font-medium text-foreground hover:bg-muted/40"
                  >
                    <span>Status transition history ({allocation.history.length})</span>
                    <ChevronDown
                      className={`size-3.5 shrink-0 text-muted-foreground transition-transform ${openHistory[allocation.id] ? 'rotate-180' : ''}`}
                      aria-hidden
                    />
                  </button>
                  {openHistory[allocation.id] ? (
                  <div id={`allocation-history-${allocation.id}`} className="mt-2">
                  {allocation.history.length === 0 ? (
                    <p className="text-xs text-muted-foreground">No dispatched-or-later transition has been recorded for this allocation.</p>
                  ) : (
                    <ol className="space-y-2">
                      {allocation.history.map((event) => (
                        <li key={event.id} className="flex min-w-0 flex-col gap-1 rounded-md bg-muted/30 px-2.5 py-2 text-xs sm:flex-row sm:items-start sm:justify-between sm:gap-3">
                          <div className="min-w-0 space-y-1">
                            <p className="flex flex-wrap items-center gap-1.5">
                              {event.fromStatus && STATUS_SET.has(event.fromStatus) ? <StatusBadge status={event.fromStatus} label={labelFor(event.fromStatus)} /> : null}
                              {event.fromStatus && STATUS_SET.has(event.fromStatus) ? <ArrowRight className="size-3 shrink-0 text-muted-foreground" aria-hidden /> : null}
                              <StatusBadge status={event.toStatus} label={labelFor(event.toStatus)} />
                              {event.quantity !== null ? <span className="text-muted-foreground">· {event.quantity} unit(s)</span> : null}
                            </p>
                            {/* Only a reason a person typed is shown here; system
                                reasons stay visible in the full Activity History. */}
                            {event.reason && !event.isSystem ? <p className="break-words text-muted-foreground">Reason: {event.reason}</p> : null}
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
                  ) : null}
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
              <div><dt className="text-xs text-muted-foreground">{activeExchange ? 'Units being returned' : 'Quantity being changed'}</dt><dd className="font-semibold tabular-nums">{activeQuantity}</dd></div>
              {activeExchange && activeTarget === 'RETURNED' ? (
                <div className="sm:col-span-2"><dt className="text-xs text-muted-foreground">Receiving store</dt><dd className="break-words">{exchangeReceiptStoreName || 'The receiving store'}</dd></div>
              ) : null}
              {activeExchange ? null : (
                <div className="sm:col-span-2">
                  <dt className="text-xs text-muted-foreground">Inventory effect</dt>
                  <dd className="mt-0.5 break-words">
                    {inventoryEffect(activeAllocation.status, activeTarget as ReturnDeliveryStatus, activeQuantity, activeStoreName)}
                  </dd>
                </div>
              )}
            </dl>

            {activeExchange ? (
              <>
                {/* One concise irreversible-action warning where it applies — no
                    repeated inventory-effect or relationship paragraphs. */}
                {activeTarget === 'DELIVERED' ? (
                  <p role="alert" className="rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-xs font-medium">
                    This cancels replacement order {activeExchange.exchangeOrderCode} and cannot be undone from here.
                  </p>
                ) : null}
                <div className="space-y-1.5">
                  <Label htmlFor="return-delivery-reason">
                    Reason {reasonRequired ? <span className="text-destructive">*</span> : <span className="font-normal text-muted-foreground">(optional)</span>}
                  </Label>
                  <Textarea
                    id="return-delivery-reason"
                    value={reason}
                    onChange={(event) => setReason(event.target.value)}
                    maxLength={500}
                    rows={2}
                    aria-required={reasonRequired}
                    placeholder={reasonRequired
                      ? 'Why were the original goods not returned? (at least 5 characters)'
                      : 'Add a reason if helpful'}
                  />

                </div>
                {activeTarget === 'RETURNED' ? (
                  <div className="space-y-1.5">
                    <Label htmlFor="return-delivery-note">Note <span className="font-normal text-muted-foreground">(optional)</span></Label>
                    <Textarea id="return-delivery-note" value={note} onChange={(event) => setNote(event.target.value)} maxLength={500} rows={2} placeholder="Add an optional note" />
                  </div>
                ) : null}
              </>
            ) : (
              <>
                {directCourierReturn ? (
                  <label className="flex items-start gap-3 rounded-md border border-warning/40 bg-warning/5 p-3 text-sm">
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
              </>
            )}
          </div>
        ) : null}
      </ResponsiveDialog>
    </div>
  );
}
