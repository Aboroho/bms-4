'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { ChevronDown } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { changeOrderStatusAction, overridePreviewAction, stockShortagesAction } from '@/features/orders/actions';
import { allowedOrderTransitions, ORDER_STATUS_LABELS } from '@/features/orders/status-rules';
import type { OrderStatus } from '@prisma/client';

/**
 * Status menu built from the transition matrix. Transitions that change stock
 * explain the effect before they run. The confirmation dialog summarizes the
 * action; no reason is required for an allowed status change.
 */
export function OrderStatusActions({
  orderId,
  currentStatus,
  version,
  canOverride,
  canChangeStatus,
  isExchange = false,
  booked = false,
}: {
  orderId: string;
  currentStatus: OrderStatus;
  version: number;
  canOverride: boolean;
  canChangeStatus: boolean;
  isExchange?: boolean;
  /** A courier booking exists, so Pending and Confirmed are no longer reachable (§3.2). */
  booked?: boolean;
}) {
  const router = useRouter();
  const [target, setTarget] = React.useState<OrderStatus | null>(null);
  const [overrideMode, setOverrideMode] = React.useState(false);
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
  // These moves have dedicated, audited workflows (booking, the physical dispatch
  // handover on the courier card, quantity-level delivery, return receipt,
  // exchange linking) and are not generic status edits.
  const derivedOnly = new Set<OrderStatus>([
    'DISPATCHED',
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
  /*
   * §3.2: once the courier holds the parcel the order cannot go back to Pending
   * or Confirmed — On hold and Pre-order are the only pauses. Hiding the two
   * targets here keeps the menu honest instead of offering a refused action.
   */
  const allowed = rawAllowed.filter((status) =>
    status !== 'READY_TO_DISPATCH' &&
    !derivedOnly.has(status) &&
    !(isExchange && status === 'CANCELLED') &&
    !(booked && (status === 'PENDING' || status === 'CONFIRMED')),
  );
  const unavailable = allStatuses.filter(
    (status) =>
      status !== currentStatus &&
      (status !== 'READY_TO_DISPATCH' || (canOverride && currentStatus === 'CONFIRMED')) &&
      !allowed.includes(status) &&
      !derivedOnly.has(status) &&
      !(isExchange && status === 'CANCELLED'),
  );

  const submit = () => {
    if (!target) return;
    // A short pre-order cannot advance even for administrators; stock arrival
    // makes it eligible, but a staff member must still change its status.
    if (currentStatus === 'PRE_ORDER' && target !== 'CANCELLED' && shortages && shortages.length > 0) {
      toast.error('Restock every listed line before advancing this pre-order.');
      return;
    }
    // Existing behavior: confirming a pending order with shortages moves it to On Hold.
    const nextTarget = (shortages && shortages.length > 0 && target === 'CONFIRMED' && !overrideMode) ? 'ON_HOLD' : target;
    startTransition(async () => {
      const result = await changeOrderStatusAction({ orderId, status: nextTarget, reason: null, override: overrideMode });
      if (result.ok) {
        toast.success(`Order moved to ${ORDER_STATUS_LABELS[nextTarget]}.`);
        setTarget(null);
        setOverrideMode(false);
        setShortages(null);
        router.refresh();
      } else {
        toast.error(result.error);
      }
    });
    void version;
  };

  if (!canChangeStatus) return null;

  /*
   * What the move does to stock, in the ledger's own terms (policy §9).
   *
   * Booking units into an order takes them out of On hand and parks them in
   * Booked; the reservation is that bucket pair, so On hand has already gone down
   * by the time anything is dispatched. Cancelling and holding give the units
   * back. None of these header moves touches a quantity that is already out with
   * a courier — that is the line-level delivery workflow.
   */
  const stockEffect = (status: OrderStatus) => {
    if (status === 'CANCELLED') return 'Booked units return to On hand, so they can be sold again. Nothing physically moves.';
    if (status === 'PRE_ORDER' || status === 'ON_HOLD') return 'Units leave Booked and return to On hand, but stay promised to this order.';
    if (status === 'PENDING' || status === 'CONFIRMED') return 'Units move from On hand to Booked for this store. They stay on the shelf until the parcel leaves.';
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
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button size="sm" variant="outline">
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

      <ResponsiveDialog
        open={Boolean(target)}
        onOpenChange={(open) => { if (!open) { setTarget(null); setOverrideMode(false); } }}
        title={(effectiveTarget ?? target) ? `${overrideMode ? 'Override status' : 'Change status'} to ${ORDER_STATUS_LABELS[(effectiveTarget ?? target) as OrderStatus]}` : 'Change status'}
        description={actionSummary}
        maxWidth="sm:max-w-md"
        footer={
          <>
            <Button variant="outline" onClick={() => { setTarget(null); setOverrideMode(false); }} disabled={pending}>
              Cancel
            </Button>
            <Button
              onClick={submit}
              loading={pending}
              disabled={checking || (currentStatus === 'PRE_ORDER' && target !== 'CANCELLED' && Boolean(shortages?.length))}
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
                ? target === 'READY_TO_DISPATCH'
                  ? 'Administrative status override only. It does not create or verify a courier booking.'
                  : 'Stock movements follow the normal workflow, but the move is not restricted by the transition matrix. Courier, settlement, line quantities, receipts and timestamps are untouched.'
                : (effectiveTarget ?? target)
                  ? stockEffect((effectiveTarget ?? target) as OrderStatus)
                  : ''}
            </p>
          </div>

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
                        <span className="block break-all font-mono text-[10px] text-muted-foreground">{entry.sku}</span>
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
                        <span className="block font-mono text-[10px] text-muted-foreground">{entry.sku}</span>
                      </td>
                      <td className="text-right tabular-nums">{entry.required}</td>
                      <td className="text-right tabular-nums">{entry.available}</td>
                      <td className="text-right font-medium tabular-nums text-destructive">{entry.shortBy}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="text-[11px] text-muted-foreground">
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
