import Link from 'next/link';
import type { OrderInternalStatus } from '@prisma/client';
import { cn } from '@/lib/utils';

/**
 * Status filter as small coloured chips.
 *
 * The previous version was a grid of two-line cards with a big count — sixteen
 * of them above the table, competing with the filters for attention. Staff
 * mostly want "pending" or "in transit", so each status is a compact pill whose
 * colour matches its meaning, with its count inline only when it is non-zero.
 */
const STATUS_TONE: Record<OrderInternalStatus, string> = {
  PENDING: 'border-warning/50 bg-warning/10 text-warning-foreground hover:bg-warning/20',
  PRE_ORDER: 'border-info/50 bg-info/10 text-info hover:bg-info/20',
  ON_HOLD: 'border-muted-foreground/40 bg-muted text-muted-foreground hover:bg-accent',
  CONFIRMED: 'border-primary/40 bg-primary/10 text-primary hover:bg-primary/15',
  READY_TO_DISPATCH: 'border-primary/50 bg-primary/15 text-primary hover:bg-primary/20',
  DISPATCHED: 'border-info/50 bg-info/10 text-info hover:bg-info/20',
  DELIVERED: 'border-success/50 bg-success/10 text-success hover:bg-success/20',
  PARTIALLY_DELIVERED: 'border-success/40 bg-success/5 text-success hover:bg-success/15',
  RETURN_PROCESSING: 'border-warning/50 bg-warning/10 text-warning-foreground hover:bg-warning/20',
  RETURNED: 'border-destructive/40 bg-destructive/10 text-destructive hover:bg-destructive/15',
  DAMAGED: 'border-destructive/50 bg-destructive/10 text-destructive hover:bg-destructive/15',
  EXCHANGE_PROCESSING: 'border-info/50 bg-info/10 text-info hover:bg-info/20',
  PARTIALLY_EXCHANGED: 'border-info/40 bg-info/5 text-info hover:bg-info/15',
  EXCHANGED: 'border-success/40 bg-success/5 text-success hover:bg-success/15',
  CANCELLED: 'border-muted-foreground/40 bg-muted text-muted-foreground hover:bg-accent',
};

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
    <div className={cn('scrollbar-thin flex items-center gap-1.5 overflow-x-auto pb-0.5', className)}>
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
      {(Object.keys(labels) as OrderInternalStatus[])
        .filter((status) => counts[status] > 0 || statuses.includes(status))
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
