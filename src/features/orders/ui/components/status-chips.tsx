import Link from 'next/link';
import type { OrderStatus } from '@prisma/client';
import { cn } from '@/lib/utils';
import { STATUS_ORDER, STATUS_TONE_CLASSES, statusTone } from '@/features/orders/domain/policies/order-status.policy';
import { can } from '@/lib/auth/authorize';

/**
 * Status filter as small coloured chips.
 *
 * The previous version was a grid of two-line cards with a big count — sixteen
 * of them above the table, competing with the filters for attention. Staff
 * mostly want "pending" or "in transit", so each status is a compact pill whose
 * colour matches its meaning, with its count inline only when it is non-zero.
 */
/*
 * Chips reuse the shared tone families so a status can never be red on one
 * screen and grey on another. The hover shade is the only local addition.
 */
const STATUS_TONE: Record<OrderStatus, string> = Object.fromEntries(
  STATUS_ORDER.map((status) => [status, cn(STATUS_TONE_CLASSES[statusTone(status)], 'hover:brightness-95')]),
) as Record<OrderStatus, string>;


export function StatusChips({
  statuses,
  counts,
  total,
  hrefFor,
  labels,
  className,
}: {
  statuses: OrderStatus[];
  counts: Record<string, number>;
  total: number;
  hrefFor: (status: OrderStatus | null) => string;
  labels: Record<OrderStatus, string>;
  className?: string;
}) {
  return (
    /*
     * On a phone the chips stay one row that scrolls sideways inside its own
     * container — never wrapping into a block, never widening the page. From
     * the tablet breakpoint up the row wraps exactly as before.
     */
    <div className={cn('scrollbar-thin flex min-w-0 items-center gap-1.5 overflow-x-auto pb-2 md:flex-wrap md:overflow-x-visible md:pb-0.5', className)}>
      <Link
        href={hrefFor(null)}
        aria-current={statuses.length === 0 ? 'true' : undefined}
        className={cn(
          // min-h-10 keeps the phone tap target at 40px; md restores the compact desktop pill.
          'inline-flex min-h-10 shrink-0 items-center justify-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors md:min-h-0',
          statuses.length === 0 ? 'border-primary bg-primary text-primary-foreground' : 'bg-card hover:bg-accent',
        )}
      >
        All orders <span className="tabular-nums opacity-80">{total}</span>
      </Link>
      {/*
        Always offer Cancelled, even at zero. Reinstate and delete both start from
        a cancelled order, and a filter that only appears once something is in it
        is a filter nobody can find.
      */}
      {(Object.keys(labels) as OrderStatus[])
        .filter((status) => counts[status] > 0 || statuses.includes(status) || status === 'CANCELLED')
        .map((status) => {
          const active = statuses.includes(status);
          return (
            <Link
              key={status}
              href={hrefFor(status)}
              aria-pressed={active}
              className={cn(
                'inline-flex min-h-10 shrink-0 items-center justify-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors md:min-h-0',
                STATUS_TONE[status],
                active && 'ring-2 ring-ring/40',
              )}
            >
              {labels[status]} <span className="tabular-nums opacity-80">{counts[status] ?? 0}</span>
            </Link>
          );
        })}
    </div>
  );
}
