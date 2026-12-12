'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { ChevronDown } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { changeOrderStatusAction, overridePreviewAction, stockShortagesAction } from '@/features/orders/actions';
import { allowedInternalTransitions, INTERNAL_STATUS_LABELS } from '@/features/orders/status-rules';
import type { OrderInternalStatus } from '@prisma/client';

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
  const allowed = rawAllowed.filter((status) =>
    status !== 'READY_TO_DISPATCH' &&
    !derivedOnly.has(status) &&
    !(isExchange && status === 'CANCELLED'),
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
        toast.success(`Order moved to ${INTERNAL_STATUS_LABELS[nextTarget]}.`);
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

  const stockEffect = (status: OrderInternalStatus) => {
    if (status === 'DISPATCHED') return 'This consumes the reservation, reduces on-hand stock, and records a SALE movement.';
    if (status === 'CANCELLED') return 'Any held reservation is released. On-hand stock is unchanged.';
    if (['PENDING', 'PRE_ORDER', 'ON_HOLD', 'CONFIRMED', 'READY_TO_DISPATCH'].includes(status)) return 'Stock stays reserved for this order.';
    return 'Stock is not affected. Status and history are updated.';
  };

  const effectiveTarget = target && shortages && shortages.length > 0 && target === 'CONFIRMED' && !overrideMode ? 'ON_HOLD' : target;
  const actionSummary = target
    ? overrideMode
      ? `Force the order from ${INTERNAL_STATUS_LABELS[currentStatus]} to ${INTERNAL_STATUS_LABELS[target]}.`
      : effectiveTarget && effectiveTarget !== target
        ? `Move the order from ${INTERNAL_STATUS_LABELS[currentStatus]} to ${INTERNAL_STATUS_LABELS[effectiveTarget]} (stock shortage prevents confirmation).`
        : `Move the order from ${INTERNAL_STATUS_LABELS[currentStatus]} to ${INTERNAL_STATUS_LABELS[target]}.`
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

      <ResponsiveDialog
        open={Boolean(target)}
        onOpenChange={(open) => { if (!open) { setTarget(null); setOverrideMode(false); } }}
        title={(effectiveTarget ?? target) ? `${overrideMode ? 'Override status' : 'Change status'} to ${INTERNAL_STATUS_LABELS[(effectiveTarget ?? target) as OrderInternalStatus]}` : 'Change status'}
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
                  ? 'Confirm with override'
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
                  : 'This changes only the internal status. Stock, courier, settlement, line quantities, receipts, and timestamps stay unchanged.'
                : (effectiveTarget ?? target)
                  ? stockEffect((effectiveTarget ?? target) as OrderInternalStatus)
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
                  : canOverrideStock
                    ? 'You may confirm anyway by overriding stock, or move this order to Pre-order.'
                    : 'Move this order to Pre-order, or restock before confirming.'}
              </p>
            </div>
          ) : null}
        </div>
      </ResponsiveDialog>
    </>
  );
}
