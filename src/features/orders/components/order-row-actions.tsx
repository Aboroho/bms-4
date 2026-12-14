'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { ChevronDown, ExternalLink } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { ConfirmDialog } from '@/components/shared/confirm-dialog';
import { orderActionAction } from '@/features/orders/actions';
import { ORDER_ACTIONS } from '@/features/orders/line-policy';

/**
 * Row actions on the orders list.
 *
 * The row menu offers the same order-level actions as the detail page, so a
 * clerk does not have to open an order to confirm it. Nothing here sets the
 * order's status: each action moves the eligible lines and the status follows.
 * Every action confirms first, because a mis-click on a row is expensive.
 */
export function OrderRowActions({
  orderId,
  code,
  permissions,
  hasActiveCourierBooking,
}: {
  orderId: string;
  code: string;
  permissions: string[];
  hasActiveCourierBooking: boolean;
}) {
  const router = useRouter();
  const [target, setTarget] = React.useState<(typeof ORDER_ACTIONS)[number] | null>(null);
  const [acknowledgeBooking, setAcknowledgeBooking] = React.useState(false);
  const [pending, startTransition] = React.useTransition();

  const available = ORDER_ACTIONS.filter((action) => permissions.includes(action.permission) || permissions.includes('*'));
  const needsAcknowledgement = target?.key === 'cancel' && hasActiveCourierBooking;

  const run = (reason: string) => {
    if (!target) return;
    startTransition(async () => {
      const result = await orderActionAction({
        orderId,
        action: target.key as 'confirm',
        reason: reason.trim() || undefined,
        acknowledgeCourierBooking: needsAcknowledgement ? acknowledgeBooking : undefined,
      });
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      toast.success(`${code}: ${result.data.movedQuantity} unit${result.data.movedQuantity === 1 ? '' : 's'} moved`);
      setTarget(null);
      setAcknowledgeBooking(false);
      router.refresh();
    });
  };

  return (
    <>
      <div className="flex items-center gap-1">
        <Button asChild variant="ghost" size="sm" className="h-8 px-2">
          <Link href={`/orders/${orderId}`} aria-label={`Open ${code}`}>
            <ExternalLink className="size-4" />
          </Link>
        </Button>
        {available.length > 0 ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="sm" className="h-8 px-2" aria-label={`Actions for ${code}`}>
                <ChevronDown className="size-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-52">
              <DropdownMenuLabel className="font-mono text-xs">{code}</DropdownMenuLabel>
              <DropdownMenuSeparator />
              {available.map((action) => (
                <DropdownMenuItem
                  key={action.key}
                  onSelect={() => {
                    setAcknowledgeBooking(false);
                    setTarget(action);
                  }}
                  className={action.destructive ? 'text-destructive focus:text-destructive' : undefined}
                >
                  {action.label}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>

      {target ? (
        <ConfirmDialog
          open={Boolean(target)}
          onOpenChange={(open) => {
            if (!open) {
              setTarget(null);
              setAcknowledgeBooking(false);
            }
          }}
          title={`${target.label} — ${code}?`}
          description={
            <>
              <p>
                {target.key === 'cancel'
                  ? 'Lines that have not left the store are cancelled and their reservation released.'
                  : target.key === 'reopen'
                    ? 'Cancelled lines return to Pending and their stock is reserved again.'
                    : `Eligible lines move to ${target.target.replaceAll('_', ' ').toLowerCase()}.`}
              </p>
              {needsAcknowledgement ? (
                <label className="mt-2 flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-2 text-xs">
                  <input
                    type="checkbox"
                    checked={acknowledgeBooking}
                    onChange={(event) => setAcknowledgeBooking(event.target.checked)}
                    className="mt-0.5"
                  />
                  <span>A parcel is already with the courier. I understand cancelling the order keeps that booking active.</span>
                </label>
              ) : null}
            </>
          }
          confirmLabel={target.label}
          onConfirm={run}
          loading={pending}
          requireReason={target.destructive}
          tone={target.destructive ? 'destructive' : 'default'}
        />
      ) : null}
    </>
  );
}
