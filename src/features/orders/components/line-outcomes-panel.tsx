'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { ArrowRight, RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { StatusBadge } from '@/components/shared/status-badge';
import { transitionLinesAction } from '@/features/orders/actions';
import {
  LINE_STATUS_LABELS,
  LINE_TRANSITIONS,
  EXCEPTIONAL_TRANSITIONS,
  LINE_TARGET_PERMISSION,
  type LineStatus,
} from '@/features/orders/line-policy';
import { formatDateTime } from '@/lib/dates';

export type ReturnLine = {
  id: string;
  sku: string;
  productTitle: string;
  variantLabel: string | null;
  quantity: number;
  status: LineStatus;
  /** How much of this line is still with the courier / being returned. */
  history: Array<{ id: string; fromStatus: string | null; toStatus: string; quantity: number | null; reason: string | null; actorName: string | null; createdAt: string }>;
};

/**
 * Return & Delivery.
 *
 * Policy §9: there is no return-request document. A return is a line moving to
 * Return processing, and every later step is another line transition. This panel
 * is therefore a list of lines and the moves each one can legally make — the
 * matrix lives in `line-policy.ts`, shared with the service that enforces it, so
 * the buttons can never offer something the server will refuse.
 *
 * Moving part of a line splits it: the service keeps the remainder on the
 * original line and creates a new one, which is why quantity is editable here.
 */
export function LineOutcomesPanel({
  orderId,
  lines,
  permissions,
  booked,
}: {
  orderId: string;
  lines: ReturnLine[];
  permissions: string[];
  /** A courier booking exists, which is what unlocks READY_TO_DISPATCH. */
  booked: boolean;
}) {
  const router = useRouter();
  const [target, setTarget] = React.useState<{ line: ReturnLine; to: LineStatus } | null>(null);
  const [quantity, setQuantity] = React.useState('1');
  const [reason, setReason] = React.useState('');
  const [pending, startTransition] = React.useTransition();

  const can = (to: LineStatus) => permissions.includes(LINE_TARGET_PERMISSION[to]) || permissions.includes('*');

  const optionsFor = (line: ReturnLine) => {
    const normal = LINE_TRANSITIONS[line.status] ?? [];
    const exceptional = EXCEPTIONAL_TRANSITIONS[line.status] ?? [];
    return [
      ...normal.map((to) => ({ to, override: false })),
      ...exceptional.map((to) => ({ to, override: true })),
    ].filter((option) => {
      // READY_TO_DISPATCH is only ever set by booking a courier.
      if (option.to === 'READY_TO_DISPATCH') return false;
      if (option.override) return permissions.includes('orders.status.override') || permissions.includes('*');
      return can(option.to);
    });
  };

  const open = (line: ReturnLine, to: LineStatus) => {
    setTarget({ line, to });
    setQuantity(String(line.quantity));
    setReason('');
  };

  const submit = () => {
    if (!target) return;
    const qty = Number(quantity);
    if (!Number.isInteger(qty) || qty < 1 || qty > target.line.quantity) {
      toast.error(`Quantity must be between 1 and ${target.line.quantity}.`);
      return;
    }
    const override = (EXCEPTIONAL_TRANSITIONS[target.line.status] ?? []).includes(target.to);
    startTransition(async () => {
      const result = await transitionLinesAction({
        orderId,
        transitions: [{ orderLineId: target.line.id, to: target.to, quantity: qty, reason: reason.trim() || undefined, override }],
      });
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      toast.success(
        `${LINE_STATUS_LABELS[target.to]} · ${qty} unit${qty === 1 ? '' : 's'} moved · order is now ${result.data.orderStatus.replaceAll('_', ' ').toLowerCase()}`,
      );
      setTarget(null);
      router.refresh();
    });
  };

  const relevant = lines.filter((line) => line.status !== 'CANCELLED');
  if (relevant.length === 0) return null;

  const overrideTarget = target ? (EXCEPTIONAL_TRANSITIONS[target.line.status] ?? []).includes(target.to) : false;

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base">
          <RotateCcw className="size-4" /> Return &amp; Delivery
        </CardTitle>
        <CardDescription>
          Every line moves on its own. Returns, exchanges and failed deliveries are recorded here as line statuses — there is no separate
          return request to file.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-2">
        {relevant.map((line) => {
          const options = optionsFor(line);
          return (
            <div key={line.id} className="rounded-lg border bg-card p-2.5">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">{line.productTitle}</p>
                  <p className="truncate font-mono text-[11px] text-muted-foreground">
                    {line.sku}
                    {line.variantLabel ? ` · ${line.variantLabel}` : ''} · ×{line.quantity}
                  </p>
                </div>
                <StatusBadge status={line.status} label={LINE_STATUS_LABELS[line.status]} />
              </div>

              {line.history.length > 0 ? (
                <ul className="mt-1.5 space-y-0.5 border-t pt-1.5">
                  {line.history.slice(0, 3).map((event) => (
                    <li key={event.id} className="text-[11px] text-muted-foreground">
                      {event.fromStatus ? `${event.fromStatus.replaceAll('_', ' ')} → ` : ''}
                      {event.toStatus.replaceAll('_', ' ')}
                      {event.quantity ? ` (${event.quantity})` : ''} · {formatDateTime(event.createdAt)}
                      {event.actorName ? ` · ${event.actorName}` : ''}
                    </li>
                  ))}
                </ul>
              ) : null}

              {options.length > 0 ? (
                <div className="mt-1.5 flex flex-wrap gap-1.5 border-t pt-1.5">
                  {options.map((option) => (
                    <Button
                      key={`${option.to}-${option.override}`}
                      type="button"
                      size="sm"
                      variant={option.override ? 'destructive-outline' : 'outline'}
                      className="h-7 px-2 text-[11px]"
                      onClick={() => open(line, option.to)}
                    >
                      <ArrowRight className="size-3" /> {LINE_STATUS_LABELS[option.to]}
                      {option.override ? ' (override)' : ''}
                    </Button>
                  ))}
                </div>
              ) : (
                <p className="mt-1.5 border-t pt-1.5 text-[11px] text-muted-foreground">
                  {line.status === 'READY_TO_DISPATCH' && !booked
                    ? 'Booking the parcel with a courier is what moves this line to Ready to dispatch.'
                    : 'No further transition is available for this line.'}
                </p>
              )}
            </div>
          );
        })}
      </CardContent>

      {target ? (
        <ResponsiveDialog
          open={Boolean(target)}
          onOpenChange={(next) => {
            if (!next) setTarget(null);
          }}
          title={`${target.line.sku} → ${LINE_STATUS_LABELS[target.to]}`}
          description={
            overrideTarget
              ? 'This is an exceptional transition. It needs the override permission and a written reason, and it still executes the matching stock movement.'
              : 'The line (or part of it) moves to the new status, and stock moves with it as the policy requires.'
          }
          footer={
            <>
              <Button type="button" variant="outline" onClick={() => setTarget(null)} disabled={pending}>
                Cancel
              </Button>
              <Button type="button" onClick={submit} disabled={pending}>
                {pending ? 'Moving…' : `Move to ${LINE_STATUS_LABELS[target.to]}`}
              </Button>
            </>
          }
        >
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="line-qty">Quantity (of {target.line.quantity})</Label>
              <Input
                id="line-qty"
                type="number"
                min={1}
                max={target.line.quantity}
                value={quantity}
                onChange={(event) => setQuantity(event.target.value)}
                className="tabular-nums"
              />
              <p className="text-xs text-muted-foreground">
                A partial quantity splits the line: the rest stays where it is on its own line.
              </p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="line-reason">{overrideTarget ? 'Reason (required)' : 'Reason'}</Label>
              <Textarea
                id="line-reason"
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                rows={2}
                placeholder={overrideTarget ? 'Why is this exceptional move needed?' : 'Optional note for the history'}
              />
            </div>
          </div>
        </ResponsiveDialog>
      ) : null}
    </Card>
  );
}
