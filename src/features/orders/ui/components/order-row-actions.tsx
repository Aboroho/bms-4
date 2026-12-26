'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { AlertTriangle, ArrowRight, Check, ChevronDown, ExternalLink } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { changeOrderStatusAction } from '@/features/orders/server/actions';
import { ORDER_ACTION_LABELS, ORDER_STATUS_LABELS, STATUS_TONE_CLASSES, statusTone, type StatusTone } from '@/features/orders/domain/policies/order-status.policy';
import { formatMoney } from '@/lib/money';
import { cn } from '@/lib/utils';
import type { OrderStatus } from '@prisma/client';

export type RowActionTarget = {
  status: OrderStatus;
  /** Why this target is offered, shown in the dialog so the action is understood. */
  effect: string;
  /** Things that will stop or flag the move (stock short, courier already booked). */
  warnings?: string[];
};

/**
 * Row actions on the orders list.
 *
 * A one-click "Confirm" button is fast but opaque: nothing on the row says what
 * confirming does to stock or the courier, and an accidental click has real
 * consequences. Every action now opens a small dialog that states what will
 * happen, lists anything that will block or flag it, and only then performs the
 * move. The Open link is kept separate because reading an order is not an
 * action.
 */
export function OrderRowActions({
  orderId,
  code,
  status,
  total,
  targets,
  warnings,
  compact = false,
  align = 'end',
}: {
  orderId: string;
  code: string;
  status: OrderStatus;
  /** Customer collectable, restated in the dialog so the value at stake is visible. */
  total: string;
  targets: RowActionTarget[];
  /** Row-level alarms already computed for the list (courier conflict, etc.). */
  warnings: string[];
  /** Allow labels to wrap when actions live in a narrow order-card column. */
  compact?: boolean;
  /** `between` spreads the primary action and View across a card footer. */
  align?: 'end' | 'between';
}) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [target, setTarget] = React.useState<OrderStatus | null>(null);
  const [reason, setReason] = React.useState('');
  const [rackOutConfirmed, setRackOutConfirmed] = React.useState(false);
  const [pending, setPending] = React.useState(false);

  const chosen = targets.find((entry) => entry.status === target) ?? null;
  // A cancellation always needs a reason; other moves accept an optional note.
  const needsReason = target === 'CANCELLED';
  const currentTone = STATUS_TONE_CLASSES[statusTone(status)] as string;

  const openFor = (next: OrderStatus) => {
    setTarget(next);
    setReason('');
    setRackOutConfirmed(false);
    setOpen(true);
  };

  const confirm = async () => {
    if (!target) return;
    if (needsReason && reason.trim().length < 5) {
      toast.error('Add a cancellation reason of at least 5 characters.');
      return;
    }
    if (target === 'DISPATCHED' && status === 'READY_TO_DISPATCH' && !rackOutConfirmed) {
      toast.error('Acknowledge the pending rack-out warning before dispatching this order.');
      return;
    }
    setPending(true);
    try {
      const result = await changeOrderStatusAction({
        orderId,
        status: target,
        reason: reason.trim() || null,
        confirmRackOutWarning: rackOutConfirmed,
      });
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      toast.success(`${code} is now ${ORDER_STATUS_LABELS[target].toLowerCase()}.`);
      setOpen(false);
      router.refresh();
    } finally {
      setPending(false);
    }
  };

  return (
    <div className={cn('flex min-w-0 flex-wrap items-center gap-1', align === 'between' ? 'justify-between' : 'justify-end')}>
      <div className="flex min-w-0 flex-wrap items-center gap-1">
      {targets.length > 0 ? (
        <Button
          type="button"
          size="sm"
          variant="success"
          className={cn('h-8 gap-1 px-2.5 text-xs leading-none', compact && 'max-w-full whitespace-normal break-words')}
          onClick={() => openFor(targets[0]!.status)}
        >
          <Check className="size-3 sm:size-3.5" /> {ORDER_ACTION_LABELS[targets[0]!.status]}
        </Button>
      ) : null}
      {targets.length > 1 ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" size="sm" variant="outline" className="h-8 px-1.5" aria-label={`More actions for ${code}`}>
              <ChevronDown className="size-3 sm:size-3.5" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {targets.slice(1).map((entry) => (
              <DropdownMenuItem key={entry.status} onSelect={() => openFor(entry.status)}>
                {ORDER_ACTION_LABELS[entry.status]}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
      </div>
      <Button
        asChild
        size="sm"
        variant="outline"
        className={cn('h-8 gap-1 px-2.5 text-xs leading-none', compact && 'max-w-full whitespace-normal break-words')}
      >
        <Link href={`/orders/${orderId}`}>
          <ExternalLink className="size-3 sm:size-3.5" /> View
        </Link>
      </Button>

      <ResponsiveDialog mobileDefaultHeight={0.60}
        open={open}
        onOpenChange={(nextOpen) => {
          setOpen(nextOpen);
          if (!nextOpen) setRackOutConfirmed(false);
        }}
        mobilePresentation="dialog"
        title={chosen ? `Move ${code} to ${ORDER_STATUS_LABELS[chosen.status]}` : code}
        description="Review what this does before it is applied."
        footer={
          <>
            <Button type="button" variant="outline" className="h-9" onClick={() => setOpen(false)} disabled={pending}>
              Cancel
            </Button>
            <Button
              type="button"
              className="h-9"
              onClick={() => void confirm()}
              loading={pending}
              disabled={pending || (target === 'DISPATCHED' && status === 'READY_TO_DISPATCH' && !rackOutConfirmed)}
            >
              {chosen ? `Yes, ${ORDER_ACTION_LABELS[chosen.status].toLowerCase()}` : 'Confirm'}
            </Button>
          </>
        }
      >
        <div className="space-y-3 text-sm">
          <div className="flex flex-wrap items-center gap-2 rounded-lg border p-3">
            <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium ${currentTone}`}>
              {ORDER_STATUS_LABELS[status]}
            </span>
            <ArrowRight className="size-3.5 text-muted-foreground" aria-hidden />
            <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium ${chosen ? STATUS_TONE_CLASSES[statusTone(chosen.status) as StatusTone] : ''}`}>
              {chosen ? ORDER_STATUS_LABELS[chosen.status] : '—'}
            </span>
            <span className="ml-auto text-xs text-muted-foreground">
              Customer pays <span className="font-semibold tabular-nums text-foreground">{formatMoney(total)}</span>
            </span>
          </div>

          {chosen ? <p className="text-sm text-muted-foreground">{chosen.effect}</p> : null}

          {chosen?.warnings?.length ? (
            <div className="space-y-1.5 rounded-lg border border-warning/40 bg-warning/10 p-3 text-xs">
              {chosen.warnings.map((warning) => (
                <p key={warning} className="flex items-start gap-1.5">
                  <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-warning" aria-hidden />
                  {warning}
                </p>
              ))}
            </div>
          ) : null}

          {target === 'DISPATCHED' && status === 'READY_TO_DISPATCH' ? (
            <div role="alert" className="space-y-2 rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm">
              <p className="font-semibold">This bypasses the Ready Parcel packaging step.</p>
              <p className="text-xs text-muted-foreground">
                Dispatching a Ready-to-dispatch order creates pending rack-out work: Booked stock moves to
                Outgoing transit, but rack quantities are not deducted — complete the physical rack-out later
                from Pending Rack Assign → Rack out. (Dispatching a Packaged order creates no such work.)
              </p>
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

          {warnings.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
              <span className="font-medium text-foreground">Open issues on this order:</span>
              {warnings.map((warning) => (
                <Badge key={warning} variant="warning" className="text-xs">
                  {warning}
                </Badge>
              ))}
            </div>
          ) : null}

          <label className="block space-y-1">
            <span className="text-xs font-medium">
              Reason {needsReason ? <span className="text-destructive">*</span> : <span className="text-muted-foreground">(optional)</span>}
            </span>
            <Input
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder={needsReason ? 'Why is this order being cancelled?' : 'Optional note for the activity log'}
              maxLength={500}
            />
          </label>

          <p className="text-xs text-muted-foreground">
            Confirm on its own only moves the order — it does not book a courier or take payment.
          </p>
        </div>
      </ResponsiveDialog>
    </div>
  );
}
