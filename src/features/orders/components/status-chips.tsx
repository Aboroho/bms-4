import Link from 'next/link';
import type { OrderInternalStatus } from '@prisma/client';
import { cn } from '@/lib/utils';
import { STATUS_ORDER, STATUS_TONE_CLASSES, statusTone } from '@/features/orders/status-rules';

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
const STATUS_TONE: Record<OrderInternalStatus, string> = Object.fromEntries(
  STATUS_ORDER.map((status) => [status, cn(STATUS_TONE_CLASSES[statusTone(status)], 'hover:brightness-95')]),
) as Record<OrderInternalStatus, string>;


export function StatusChips({
  statuses,
  counts,
  total,
  hrefFor,
  labels,
  className,
}: {
  statuses: OrderInternalStatus[];
  counts: Record<string, number>;
  total: number;
  hrefFor: (status: OrderInternalStatus | null) => string;
  labels: Record<OrderInternalStatus, string>;
  className?: string;
}) {
  return (
    <div className={cn('scrollbar-thin flex items-center gap-1.5 overflow-x-auto pb-2 md:pb-0.5', className)}>
      <Link
        href={hrefFor(null)}
        aria-current={statuses.length === 0 ? 'true' : undefined}
        className={cn(
          'shrink-0 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors',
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
      {(Object.keys(labels) as OrderInternalStatus[])
        .filter((status) => counts[status] > 0 || statuses.includes(status) || status === 'CANCELLED')
        .map((status) => {
          const active = statuses.includes(status);
          return (
            <Link
              key={status}
              href={hrefFor(status)}
              aria-pressed={active}
              className={cn(
                'shrink-0 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors',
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
