'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { ChevronDown } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { changeOrderStatusAction, overridePreviewAction, stockShortagesAction } from '@/features/orders/actions';
import { allowedInternalTransitions, INTERNAL_STATUS_LABELS } from '@/features/orders/status-rules';
import type { OrderInternalStatus } from '@prisma/client';

/**
 * Status menu built from the transition matrix. Transitions that change stock
 * explain the effect before they run, and the reason field is required for
 * overrides and cancellations.
 */
export function OrderStatusActions({
  orderId,
  currentStatus,
  version,
  canOverride,
  canChangeStatus,
  canOverrideStock,
  isExchange = false,
}: {
  orderId: string;
  currentStatus: OrderInternalStatus;
  version: number;
  canOverride: boolean;
  canChangeStatus: boolean;
  canOverrideStock?: boolean;
  isExchange?: boolean;
}) {
  const router = useRouter();
  const [target, setTarget] = React.useState<OrderInternalStatus | null>(null);
  const [overrideMode, setOverrideMode] = React.useState(false);
  const [reason, setReason] = React.useState('');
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
  const allStatuses = Object.keys(INTERNAL_STATUS_LABELS) as OrderInternalStatus[];
  const rawAllowed = allowedInternalTransitions(currentStatus);
  // These moves have dedicated, audited workflows (booking, quantity-level
  // delivery, return receipt, exchange linking) and are not generic status edits.
  const derivedOnly = new Set<OrderInternalStatus>([
    'PARTIALLY_DELIVERED',
    'RETURN_PROCESSING',
    'RETURNED',
    'DAMAGED',
    'EXCHANGE_PROCESSING',
    'PARTIALLY_EXCHANGED',
    'EXCHANGED',
    'MIXED',
  ]);
  const workflowOnly = new Set<OrderInternalStatus>(['DELIVERED', ...derivedOnly]);
  const allowed = rawAllowed.filter((status) =>
    status !== 'READY_TO_DISPATCH' &&
    (!workflowOnly.has(status) || (status === 'DELIVERED' && currentStatus === 'DISPATCHED')) &&
    !(isExchange && status === 'CANCELLED'),
  );
  const unavailable = allStatuses.filter(
    (status) =>
      status !== currentStatus &&
      (status !== 'READY_TO_DISPATCH' || (canOverride && currentStatus === 'CONFIRMED')) &&
      !allowed.includes(status) &&
      !derivedOnly.has(status) &&
      (status !== 'DELIVERED' || currentStatus === 'DISPATCHED') &&
      !(currentStatus === 'DELIVERED' && status === 'EXCHANGE_PROCESSING') &&
      !(isExchange && status === 'CANCELLED'),
  );
  // Only an override needs a written reason. Moving an order through its normal
  // workflow (confirm, dispatch, deliver) is routine warehouse work and must not
  // make staff invent a sentence for it; a cancellation keeps its reason because
  // it is the one step that promises the customer something is off.
  const requiresReason = overrideMode || target === 'CANCELLED';
  const reasonOptional = !requiresReason;
  void reasonOptional;

  const submit = () => {
    if (!target) return;
    if (requiresReason && reason.trim().length < 5) {
      toast.error('Please provide a reason of at least 5 characters.');
      return;
    }
    // A short pre-order cannot advance even for administrators; stock arrival
    // makes it eligible, but a staff member must still change its status.
    if (currentStatus === 'PRE_ORDER' && target !== 'CANCELLED' && shortages && shortages.length > 0) {
      toast.error('Restock every listed line before advancing this pre-order.');
      return;
    }
    // Normal Pending -> Confirmed keeps its existing explicit stock override.
    if (!overrideMode && target === 'CONFIRMED' && shortages && shortages.length > 0 && !canOverrideStock) {
      toast.error('Resolve the stock shortage or move the order to Pre-order first.');
      return;
    }
    const nextTarget = target;
    startTransition(async () => {
      const result = await changeOrderStatusAction({ orderId, status: nextTarget, reason: reason.trim() || null, override: overrideMode });
      if (result.ok) {
        toast.success(`Order moved to ${INTERNAL_STATUS_LABELS[nextTarget]}.`);
        setTarget(null);
        setReason('');
        setOverrideMode(false);
        router.refresh();
      } else {
        toast.error(result.error);
      }
    });
    void version;
  };

  if (!canChangeStatus) return null;

  const stockEffect = (status: OrderInternalStatus) => {
    if (status === 'DISPATCHED') return 'This consumes the reservation, reduces on-hand stock and records a SALE movement.';
    if (status === 'CANCELLED') return 'Any held reservation is released; on-hand stock is unchanged.';
    if (['PENDING', 'PRE_ORDER', 'ON_HOLD', 'CONFIRMED', 'READY_TO_DISPATCH'].includes(status)) return 'Stock stays reserved for this order.';
    return 'Stock is not affected; status and history are updated.';
  };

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
                setReason('');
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
              {INTERNAL_STATUS_LABELS[status]}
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
                  Force {INTERNAL_STATUS_LABELS[status]}
                </DropdownMenuItem>
              ))}
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog open={Boolean(target)} onOpenChange={(open) => { if (!open) { setTarget(null); setOverrideMode(false); } }}>
        {/* @mobile-ok short dialog: a handful of controls, readable at phone width */}
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              {overrideMode ? 'Override: ' : 'Move order to '}
              {target ? INTERNAL_STATUS_LABELS[target] : ''}
            </DialogTitle>
            <DialogDescription>
              {overrideMode
                ? target === 'READY_TO_DISPATCH'
                  ? 'Administrative status override only. It does not create or verify a courier booking; use the Courier workflow for normal dispatch readiness.'
                  : 'This changes only the internal status. Stock, courier, settlement, line quantities, receipts and timestamps stay unchanged.'
                : target
                  ? stockEffect(target)
                  : ''}
            </DialogDescription>
          </DialogHeader>
          {overrideMode ? (
            <p className="rounded-md border border-destructive/40 bg-destructive/5 p-2 text-xs text-destructive">
              This bypasses the normal transition matrix. The old status, new status, reason, actor and time are recorded in status history; no other business event is created.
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
                        <span className="block truncate">{entry.productTitle}</span>
                        <span className="block font-mono text-[10px] text-muted-foreground">{entry.sku}</span>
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
                  : canOverrideStock
                    ? 'You may confirm anyway by overriding stock, or move this order to Pre-order.'
                    : 'Move this order to Pre-order, or restock before confirming.'}
              </p>
            </div>
          ) : null}
          <div className="space-y-1.5">
            <Label htmlFor="status-reason">
              Reason {requiresReason ? <span className="text-destructive">*</span> : <span className="text-muted-foreground">(optional)</span>}
            </Label>
            <Textarea id="status-reason" value={reason} onChange={(event) => setReason(event.target.value)} rows={3} maxLength={500} placeholder={requiresReason ? 'Required — explain why (5+ characters)' : 'Optional note for the status history'} />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setTarget(null)} disabled={pending}>
              {reasonOptional ? 'Close' : 'Cancel'}
            </Button>
            <Button
              onClick={submit}
              loading={pending}
              disabled={checking || (currentStatus === 'PRE_ORDER' && target !== 'CANCELLED' && Boolean(shortages?.length))}
              variant={target === 'CANCELLED' ? 'destructive' : shortages && shortages.length > 0 ? 'destructive' : 'default'}
            >
              {currentStatus === 'PRE_ORDER' && target !== 'CANCELLED' && shortages?.length
                ? 'Restock before advancing'
                : shortages && shortages.length > 0
                  ? 'Confirm with override'
                  : 'Confirm'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
