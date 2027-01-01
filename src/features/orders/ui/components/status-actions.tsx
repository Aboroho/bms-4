'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { ChevronDown } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { changeOrderStatusAction, overridePreviewAction, stockShortagesAction } from '@/features/orders/server/actions';
import { allowedOrderTransitions, isManualOrderStatus, ORDER_STATUS_LABELS } from '@/features/orders/domain/policies/order-status.policy';
import type { OrderStatus } from '@prisma/client';

/*
 * Moves that have dedicated, audited workflows (quantity-level delivery, return
 * receipt, exchange linking, Ready Parcel packaging) rather than being generic
 * order-status edits. Neither the menu nor the next-step strip may offer them.
 */
const DERIVED_ONLY_STATUSES = new Set<OrderStatus>([
  'PACKAGED',
  'DELIVERED',
  'PARTIALLY_DELIVERED',
  'RETURN_PROCESSING',
  'RETURNED',
  'DAMAGED',
  'EXCHANGE_PROCESSING',
  'PARTIALLY_EXCHANGED',
  'EXCHANGED',
  'MIXED',
]);

/**
 * The valid forward moves for the next-step strip.
 *
 * Same matrix and the same exclusions as the menu, minus the two entries that
 * already have their own control there: moving back to Pending only un-confirms
 * the order, and cancelling has a dedicated destructive confirmation.
 */
export function suggestedOrderStatuses(
  currentStatus: OrderStatus,
  options: { booked?: boolean; isExchange?: boolean } = {},
): OrderStatus[] {
  return allowedOrderTransitions(currentStatus).filter((status) =>
    status !== 'PENDING' &&
    status !== 'CANCELLED' &&
    status !== 'READY_TO_DISPATCH' &&
    !DERIVED_ONLY_STATUSES.has(status) &&
    !(status === 'DISPATCHED' && !options.booked) &&
    !(options.booked && status === 'CONFIRMED'),
  );
}

/**
 * Status menu built from the transition matrix. Transitions that change stock
 * explain the effect before they run. Dispatch is offered from Ready to
 * dispatch or Packaged while a live courier booking exists (the same handover
 * the courier card records). A reason of at least 5 characters is required for
 * a cancellation or any override; every dialog shows the reason box so the move
 * can carry an optional note.
 */
export function OrderStatusActions({
  orderId,
  currentStatus,
  version,
  canOverride,
  canChangeStatus,
  /**
   * Statuses the user may actually move this order to, resolved server-side
   * with `permissionForTransition` in the ORDER's store (the same mapping the
   * status command enforces). Targets outside the set are hidden, not
   * disabled — an action the server would refuse must not be offered.
   * Undefined = no restriction (legacy callers, tests).
   */
  permittedTargets,
  isExchange = false,
  booked = false,
  consignmentCancelled = false,
  layout = 'menu',
  dispatchInMenu = true,
  triggerVariant = 'default',
  triggerClassName = 'w-full gap-2 sm:w-auto',
}: {
  orderId: string;
  currentStatus: OrderStatus;
  version: number;
  canOverride: boolean;
  canChangeStatus: boolean;
  permittedTargets?: OrderStatus[];
  isExchange?: boolean;
  /** A courier booking exists, so Pending and Confirmed are no longer reachable (§3.2). */
  booked?: boolean;
  /** The courier booking was cancelled, so dispatch is refused until a live parcel is booked. */
  consignmentCancelled?: boolean;
  /**
   * `menu` is the full "Change status" dropdown (override targets included).
   * `suggestions` renders the valid forward transitions as inline buttons for the
   * next-step strip, and shares the same confirmation dialog and stock checks.
   */
  layout?: 'menu' | 'suggestions';
  /**
   * Whether the menu may offer "Dispatched". The order action bar's dedicated
   * Mark dispatched action passes `false` while that action is available, so the
   * same operation is never offered twice.
   */
  dispatchInMenu?: boolean;
  /** Presentation of the menu trigger inside the order action bar. */
  triggerVariant?: 'default' | 'outline';
  triggerClassName?: string;
}) {
  const router = useRouter();
  const [target, setTarget] = React.useState<OrderStatus | null>(null);
  const [overrideMode, setOverrideMode] = React.useState(false);
  const [reason, setReason] = React.useState('');
  const [rackOutConfirmed, setRackOutConfirmed] = React.useState(false);
  const [pending, startTransition] = React.useTransition();
  // Spec 7.6: confirming checks stock first and explains any shortfall.
  const [shortages, setShortages] = React.useState<Array<{ lineId: string; sku: string; productTitle: string; required: number; available: number; shortBy: number }> | null>(null);
  const [checking, setChecking] = React.useState(false);
  // Spec 7.6: an override previews every line's stock effect and courier outcome.
  const [preview, setPreview] = React.useState<{
    stock: Array<{ sku: string; productTitle: string; quantity: number; effect: string; note: string }>;
    courier: string;
    settlement: string;
  } | null>(null);
  const allStatuses = Object.keys(ORDER_STATUS_LABELS) as OrderStatus[];
  const rawAllowed = allowedOrderTransitions(currentStatus);
  // Dispatch appears only with a live booking. Ready-to-dispatch needs the
  // explicit pending-rack-out warning; Packaged posts its ledger movement but
  // must not create another rack-out or deduct rack stock.
  const dispatchOffered = (currentStatus === 'READY_TO_DISPATCH' || currentStatus === 'PACKAGED') && booked && !consignmentCancelled;
  /*
   * §3.2: once the courier holds the parcel the order cannot go back to Pending
   * or Confirmed — On hold and Pre-order are the only pauses. Hiding the two
   * targets here keeps the menu honest instead of offering a refused action.
   */
  const allowed = rawAllowed.filter((status) =>
    status !== 'READY_TO_DISPATCH' &&
    !DERIVED_ONLY_STATUSES.has(status) &&
    !(status === 'DISPATCHED' && !dispatchOffered) &&
    !(status === 'DISPATCHED' && !dispatchInMenu) &&
    !(isExchange && status === 'CANCELLED') &&
    !(booked && (status === 'PENDING' || status === 'CONFIRMED')) &&
    // Hide (not disable) targets this user may not perform in the order's
    // store — the server re-checks with the same permission mapping.
    (permittedTargets === undefined || permittedTargets.includes(status)),
  );
  const unavailable = allStatuses.filter(
    (status) =>
      status !== currentStatus &&
      // An override can only force what changeOrderStatus accepts: the manual
      // workflow targets (policy §8.3). Dispatch is the courier handover and
      // Ready-to-dispatch is reached only through booking; derived statuses
      // (delivered, lost, partial states, …) have dedicated workflows.
      // Offering any of them here produced menu items the server always
      // refused — the menu must mirror the backend, not contradict it.
      isManualOrderStatus(status) &&
      !allowed.includes(status) &&
      !(isExchange && status === 'CANCELLED'),
  );
  const reasonRequired = Boolean(target) && (target === 'CANCELLED' || overrideMode);
  /*
   * The next-step strip offers the moves that take the order forward. Moving back
   * to Pending only un-confirms it, and cancelling already has its own destructive
   * confirmation beside this strip, so neither is repeated here. Both stay in the
   * full menu, which remains the complete list.
   */
  const suggestions = layout === 'suggestions'
    ? suggestedOrderStatuses(currentStatus, { booked, isExchange }).filter(
        (status) => permittedTargets === undefined || permittedTargets.includes(status),
      )
    : [];

  const submit = () => {
    if (!target) return;
    // A short pre-order cannot advance even for administrators; stock arrival
    // makes it eligible, but a staff member must still change its status.
    if (currentStatus === 'PRE_ORDER' && target !== 'CANCELLED' && shortages && shortages.length > 0) {
      toast.error('Restock every listed line before advancing this pre-order.');
      return;
    }
    if (reasonRequired && reason.trim().length < 5) {
      toast.error(target === 'CANCELLED' ? 'Provide a cancellation reason of at least 5 characters.' : 'Provide an override reason of at least 5 characters.');
      return;
    }
    if (target === 'DISPATCHED' && currentStatus === 'READY_TO_DISPATCH' && !rackOutConfirmed) {
      toast.error('Acknowledge the pending rack-out warning before dispatching this order.');
      return;
    }
    // Existing behavior: confirming a pending order with shortages moves it to On Hold.
    const nextTarget = (shortages && shortages.length > 0 && target === 'CONFIRMED' && !overrideMode) ? 'ON_HOLD' : target;
    startTransition(async () => {
      const result = await changeOrderStatusAction({
        orderId,
        status: nextTarget,
        reason: reason.trim() || null,
        override: overrideMode,
        confirmRackOutWarning: rackOutConfirmed,
      });
      if (result.ok) {
        toast.success(nextTarget === 'DISPATCHED' ? 'Parcel dispatched.' : `Order moved to ${ORDER_STATUS_LABELS[nextTarget]}.`);
        setTarget(null);
        setOverrideMode(false);
        setReason('');
        setShortages(null);
        router.refresh();
      } else {
        toast.error(result.error);
      }
    });
    /*
     * Order.version is the *document-edit* revision: updateOrder, line and
     * payment writes bump it and take expectedVersion as a stale-write guard.
     * Status moves deliberately stay outside that protocol — the service
     * re-reads the order inside the transaction and re-validates the
     * transition matrix against live state, so there is no stale write to
     * detect. (Intentional by design.)
     */
    void version;
  };

  if (!canChangeStatus) return null;
  if (layout === 'suggestions' && suggestions.length === 0) return null;

  /*
   * What the move does to stock, in the ledger's own terms (policy §9).
   *
   * Booking units into an order moves them from Available to Booked; the
   * reservation reduces sellable stock but leaves physical on-hand unchanged.
   * Dispatch then moves those units out of the store. Cancelling and holding give the units
   * back. None of these header moves touches a quantity that is already out with
   * a courier — that is the line-level delivery workflow.
   */
  const stockEffect = (status: OrderStatus) => {
    if (status === 'DISPATCHED') return currentStatus === 'PACKAGED'
      ? 'Every Packaged line moves from Booked to Outgoing transit. Rack quantities were removed during Ready Parcel and will not be deducted or queued again.'
      : 'Every Ready-to-dispatch line moves from Booked to Outgoing transit. A pending rack-out task is created; rack quantities stay unchanged until that task is completed.';
    if (status === 'CANCELLED') return 'Booked units return to Available, so they can be sold again. Nothing physically moves.';
    if (status === 'PRE_ORDER' || status === 'ON_HOLD') return 'Units leave Booked and return to Available; the order no longer reserves them.';
    if (status === 'PENDING' || status === 'CONFIRMED') return 'Units move from Available to Booked for this store. They stay in the store until dispatch.';
    return 'No stock change. Only the order status and its history are updated.';
  };

  /*
   * Confirming a short order would only relabel an over-promised booking: Pending →
   * Confirmed posts no movement (the units were booked at creation), and no
   * override can create stock that is not on the shelf. The order is therefore
   * held instead, and the summary says so before the button is pressed.
   */
  const effectiveTarget = target && shortages && shortages.length > 0 && target === 'CONFIRMED' && !overrideMode ? 'ON_HOLD' : target;
  const actionSummary = target
    ? overrideMode
      ? `Force the order from ${ORDER_STATUS_LABELS[currentStatus]} to ${ORDER_STATUS_LABELS[target]}.`
      : effectiveTarget && effectiveTarget !== target
        ? `Move the order from ${ORDER_STATUS_LABELS[currentStatus]} to ${ORDER_STATUS_LABELS[effectiveTarget]} instead of ${ORDER_STATUS_LABELS[target]} — the units are not available.`
        : `Move the order from ${ORDER_STATUS_LABELS[currentStatus]} to ${ORDER_STATUS_LABELS[target]}.`
    : '';

  return (
    <>
      {layout === 'menu' ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="sm" variant={triggerVariant} className={triggerClassName}>
              Change status <ChevronDown className="size-3.5" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-60">
            <DropdownMenuLabel>Allowed next steps</DropdownMenuLabel>
            {allowed.length === 0 ? <DropdownMenuItem disabled>No further transitions</DropdownMenuItem> : null}
            {allowed.map((status) => (
              <DropdownMenuItem
                key={status}
                onSelect={() => {
                  setTarget(status);
                  setOverrideMode(false);
                  setReason('');
                  setRackOutConfirmed(false);
                  setShortages(null);
                  const requiresStockCheck = status === 'CONFIRMED' || (currentStatus === 'PRE_ORDER' && status !== 'CANCELLED');
                  if (requiresStockCheck) {
                    setChecking(true);
                    void stockShortagesAction({ orderId }).then((response) => {
                      setChecking(false);
                      if (response.ok) setShortages(response.data.shortages);
                    });
                  }
                }}
              >
                {ORDER_STATUS_LABELS[status]}
              </DropdownMenuItem>
            ))}
            {canOverride && unavailable.length > 0 ? (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuLabel>Administrator override</DropdownMenuLabel>
                {unavailable.map((status) => (
                  <DropdownMenuItem
                    key={status}
                    variant="destructive"
                    onSelect={() => {
                      setTarget(status);
                      setOverrideMode(true);
                      setReason('');
                      setRackOutConfirmed(false);
                      setShortages(null);
                      setPreview(null);
                      const requiresStockCheck = currentStatus === 'PRE_ORDER' && status !== 'CANCELLED';
                      setChecking(requiresStockCheck);
                      if (requiresStockCheck) {
                        void stockShortagesAction({ orderId }).then((response) => {
                          setChecking(false);
                          if (response.ok) setShortages(response.data.shortages);
                        });
                      }
                      void overridePreviewAction({ orderId, target: status }).then((response) => {
                        if (response.ok) setPreview(response.data);
                      });
                    }}
                  >
                    Force {ORDER_STATUS_LABELS[status]}
                  </DropdownMenuItem>
                ))}
              </>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          {suggestions.map((status) => (
            <Button
              key={status}
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                setTarget(status);
                setOverrideMode(false);
                setReason('');
                setRackOutConfirmed(false);
                setShortages(null);
                // Suggestions never include cancellation, so any pre-order move here is an advance.
                const requiresStockCheck = status === 'CONFIRMED' || currentStatus === 'PRE_ORDER';
                if (requiresStockCheck) {
                  setChecking(true);
                  void stockShortagesAction({ orderId }).then((response) => {
                    setChecking(false);
                    if (response.ok) setShortages(response.data.shortages);
                  });
                }
              }}
            >
              {ORDER_STATUS_LABELS[status]}
            </Button>
          ))}
        </div>
      )}

      <ResponsiveDialog mobileDefaultHeight={0.58}
        open={Boolean(target)}
        onOpenChange={(open) => { if (!open) { setTarget(null); setOverrideMode(false); setReason(''); setRackOutConfirmed(false); } }}
        title={(effectiveTarget ?? target) ? `${overrideMode ? 'Override status' : 'Change status'} to ${ORDER_STATUS_LABELS[(effectiveTarget ?? target) as OrderStatus]}` : 'Change status'}
        description={actionSummary}
        maxWidth="sm:max-w-md"
        footer={
          <>
            <Button variant="outline" onClick={() => { setTarget(null); setOverrideMode(false); setReason(''); setRackOutConfirmed(false); }} disabled={pending}>
              Cancel
            </Button>
            <Button
              onClick={submit}
              loading={pending}
              disabled={checking || (reasonRequired && reason.trim().length < 5) || (currentStatus === 'PRE_ORDER' && target !== 'CANCELLED' && Boolean(shortages?.length)) || (target === 'DISPATCHED' && currentStatus === 'READY_TO_DISPATCH' && !rackOutConfirmed)}
              variant={target === 'CANCELLED' || (shortages && shortages.length > 0) ? 'destructive' : 'default'}
            >
              {currentStatus === 'PRE_ORDER' && target !== 'CANCELLED' && shortages?.length
                ? 'Restock before advancing'
                : shortages && shortages.length > 0 && target === 'CONFIRMED' && !overrideMode
                  ? 'Move to On hold instead'
                  : 'Confirm change'}
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <div className="rounded-md border bg-muted/30 px-3 py-2.5 text-sm">
            <p className="font-medium text-foreground">{actionSummary}</p>
            <p className="mt-1 text-muted-foreground">
              {overrideMode
                ? 'Stock movements follow the normal workflow, but the move is not restricted by the transition matrix. Courier, settlement, line quantities, receipts and timestamps are untouched.'
                : (effectiveTarget ?? target)
                  ? stockEffect((effectiveTarget ?? target) as OrderStatus)
                  : ''}
            </p>
          </div>

          {target === 'DISPATCHED' && currentStatus === 'READY_TO_DISPATCH' ? (
            <div role="alert" className="space-y-2 rounded-md border border-warning/40 bg-warning/10 p-3 text-sm">
              <p className="font-semibold">This bypasses the Ready Parcel packaging step.</p>
              <p className="text-xs text-muted-foreground">This order is not packaged. Dispatch creates pending rack-out work and does not deduct rack quantities — remove the units separately from Pending Rack Assign → Rack out. (Dispatching a Packaged order creates no such work.)</p>
              <label className="flex min-h-10 cursor-pointer items-center gap-2 text-xs font-medium">
                <input
                  type="checkbox"
                  checked={rackOutConfirmed}
                  onChange={(event) => setRackOutConfirmed(event.target.checked)}
                  className="size-4 accent-primary"
                />
                I understand this bypasses packaging and creates pending rack-out work — dispatch anyway.
              </label>
            </div>
          ) : null}

          {overrideMode ? (
            <p className="rounded-md border border-destructive/40 bg-destructive/5 p-2 text-xs text-destructive">
              This bypasses the normal transition matrix. The status change is recorded in history.
            </p>
          ) : null}

          {overrideMode && preview ? (
            <div className="space-y-2 rounded-md border p-2 text-xs">
              <table className="w-full min-w-0">
                <thead>
                  <tr className="text-muted-foreground">
                    <th className="text-left font-medium">Line</th>
                    <th className="text-right font-medium">Qty</th>
                    <th className="text-left font-medium">Effect</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.stock.map((entry) => (
                    <tr key={entry.sku}>
                      <td className="pr-2">
                        <span className="block break-words">{entry.productTitle}</span>
                        <span className="block break-all font-mono text-xs text-muted-foreground">{entry.sku}</span>
                      </td>
                      <td className="text-right tabular-nums">{entry.quantity}</td>
                      <td className="pl-2">
                        <span className={entry.effect === 'none' ? 'text-muted-foreground' : 'font-medium'}>{entry.note}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="space-y-0.5 border-t pt-1 text-muted-foreground">
                <p>Courier · {preview.courier}</p>
                <p>Settlement · {preview.settlement}</p>
              </div>
            </div>
          ) : null}

          <label className="block space-y-1">
            <span className="text-xs font-medium text-muted-foreground">
              Reason {reasonRequired ? <span className="text-destructive">*</span> : <span className="text-muted-foreground">(optional)</span>}
            </span>
            <Input
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder={target === 'CANCELLED' ? 'Why is this order being cancelled?' : overrideMode ? 'Why is this status being forced?' : 'Optional note for the activity log'}
              maxLength={500}
            />
          </label>

          {checking ? <p className="text-xs text-muted-foreground">Checking stock…</p> : null}

          {shortages && shortages.length > 0 ? (
            <div className="space-y-2 rounded-md border border-destructive/40 bg-destructive/5 p-2">
              <p className="text-xs font-medium text-destructive">
                {currentStatus === 'PRE_ORDER' ? 'Not enough stock to advance this pre-order' : 'Not enough stock to confirm'}
              </p>
              <table className="w-full min-w-0 text-xs">
                <thead>
                  <tr className="text-muted-foreground">
                    <th className="text-left font-medium">Item</th>
                    <th className="text-right font-medium">Required</th>
                    <th className="text-right font-medium">Available</th>
                    <th className="text-right font-medium">Short by</th>
                  </tr>
                </thead>
                <tbody>
                  {shortages.map((entry) => (
                    <tr key={entry.lineId}>
                      <td className="pr-2">
                        {entry.productTitle}
                        <span className="block font-mono text-xs text-muted-foreground">{entry.sku}</span>
                      </td>
                      <td className="text-right tabular-nums">{entry.required}</td>
                      <td className="text-right tabular-nums">{entry.available}</td>
                      <td className="text-right font-medium tabular-nums text-destructive">{entry.shortBy}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="text-xs text-muted-foreground">
                {currentStatus === 'PRE_ORDER'
                  ? 'Every listed line must be fully covered before this pre-order can advance. Stock arrival does not change status automatically.'
                  : 'Confirmation needs the units booked on the shelf. Receive or transfer stock to this store, or hold the order as a Pre-order until it arrives. Overriding the status cannot create the units.'}
              </p>
            </div>
          ) : null}
        </div>
      </ResponsiveDialog>
    </>
  );
}
