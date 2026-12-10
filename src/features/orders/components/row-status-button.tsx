'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Check, ChevronDown, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { changeOrderStatusAction } from '@/features/orders/actions';
import { INTERNAL_STATUS_LABELS } from '@/features/orders/status-rules';
import type { OrderInternalStatus } from '@prisma/client';

/**
 * One-click workflow action on a list row.
 *
 * "Confirm" on the orders list used to be a link to the detail page, so the
 * order was not actually confirmed — staff had to arrive and click again. The
 * row action now performs the transition, and any alternative next step is a
 * menu item on the same button. Nothing here skips a rule: the service still
 * validates stock and the transition matrix, and a refusal becomes a toast.
 */
export function OrderRowAction({
  orderId,
  code,
  targets,
}: {
  orderId: string;
  code: string;
  targets: OrderInternalStatus[];
}) {
  const router = useRouter();
  const [pending, setPending] = React.useState<OrderInternalStatus | null>(null);

  const run = async (status: OrderInternalStatus) => {
    setPending(status);
    try {
      const result = await changeOrderStatusAction({ orderId, status, reason: null });
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      toast.success(`${code} is now ${INTERNAL_STATUS_LABELS[status].toLowerCase()}.`);
      router.refresh();
    } finally {
      setPending(null);
    }
  };

  if (targets.length === 0) return null;
  const [primary, ...others] = targets;

  return (
    <div className="flex items-center justify-end">
      <Button
        type="button"
        size="sm"
        variant={primary === 'CANCELLED' ? 'outline' : 'success'}
        className="rounded-r-none"
        disabled={Boolean(pending)}
        onClick={() => void run(primary)}
      >
        {pending === primary ? <Loader2 className="size-3.5 animate-spin" /> : <Check className="size-3.5" />}
        {INTERNAL_STATUS_LABELS[primary]}
      </Button>
      {others.length > 0 ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              size="sm"
              variant={primary === 'CANCELLED' ? 'outline' : 'success'}
              className="rounded-l-none border-l border-primary-foreground/25 px-1.5"
              disabled={Boolean(pending)}
              aria-label={`More actions for ${code}`}
            >
              <ChevronDown className="size-3.5" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {others.map((status) => (
              <DropdownMenuItem key={status} disabled={Boolean(pending)} onSelect={() => void run(status)}>
                {pending === status ? <Loader2 className="size-3.5 animate-spin" /> : null}
                {INTERNAL_STATUS_LABELS[status]}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </div>
  );
}
