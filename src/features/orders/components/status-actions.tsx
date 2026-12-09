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
import { changeOrderStatusAction } from '@/features/orders/actions';
import { allowedInternalTransitions, INTERNAL_STATUS_LABELS } from '@/features/orders/status';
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
}: {
  orderId: string;
  currentStatus: OrderInternalStatus;
  version: number;
  canOverride: boolean;
  canChangeStatus: boolean;
}) {
  const router = useRouter();
  const [target, setTarget] = React.useState<OrderInternalStatus | null>(null);
  const [overrideMode, setOverrideMode] = React.useState(false);
  const [reason, setReason] = React.useState('');
  const [pending, startTransition] = React.useTransition();
  const allowed = allowedInternalTransitions(currentStatus);
  const allStatuses = Object.keys(INTERNAL_STATUS_LABELS) as OrderInternalStatus[];
  const unavailable = allStatuses.filter((status) => status !== currentStatus && !allowed.includes(status));
  const requiresReason = overrideMode || target === 'CANCELLED' || target === 'ON_HOLD';

  const submit = () => {
    if (!target) return;
    if (requiresReason && reason.trim().length < 5) {
      toast.error('Please provide a reason of at least 5 characters.');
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
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              {overrideMode ? 'Override: ' : 'Move order to '}
              {target ? INTERNAL_STATUS_LABELS[target] : ''}
            </DialogTitle>
            <DialogDescription>{target ? stockEffect(target) : ''}</DialogDescription>
          </DialogHeader>
          {overrideMode ? (
            <p className="rounded-md border border-destructive/40 bg-destructive/5 p-2 text-xs text-destructive">
              This bypasses the normal transition matrix. The override is recorded in the activity log with your name.
            </p>
          ) : null}
          <div className="space-y-1.5">
            <Label htmlFor="status-reason">
              Reason {requiresReason ? <span className="text-destructive">*</span> : <span className="text-muted-foreground">(optional)</span>}
            </Label>
            <Textarea id="status-reason" value={reason} onChange={(event) => setReason(event.target.value)} rows={3} maxLength={500} placeholder={requiresReason ? 'Required — explain why (5+ characters)' : 'Optional note for the status history'} />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setTarget(null)} disabled={pending}>
              Cancel
            </Button>
            <Button onClick={submit} loading={pending} variant={target === 'CANCELLED' ? 'destructive' : 'default'}>
              Confirm
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
