import Link from 'next/link';
import { cn } from '@/lib/utils';
import { badgeToneClass, statusTone } from '@/components/shared/status-badge';
import { ORDER_STATUS_LABELS, ORDER_STATUS_ORDER, type DerivedOrderStatus } from '@/features/orders/order-derivation';

/**
 * Status filter as small coloured pills.
 *
 * Counts come from the service (one grouped query), not from the rows on screen,
 * so a chip always tells the truth about the whole filtered set. Tone is taken
 * from the shared badge map, so a status can never be red here and grey on a
 * detail page.
 */
export function StatusChips({
  activeStatuses,
  counts,
  total,
  hrefFor,
  className,
}: {
  activeStatuses: DerivedOrderStatus[];
  counts: Record<string, number>;
  total: number;
  hrefFor: (status: DerivedOrderStatus | null) => string;
  className?: string;
}) {
  const visible = ORDER_STATUS_ORDER.filter(
    (status) => (counts[status] ?? 0) > 0 || activeStatuses.includes(status) || status === 'CANCELLED',
  );

  return (
    <div className={cn('scrollbar-thin flex items-center gap-1.5 overflow-x-auto pb-2 md:pb-0.5', className)}>
      <Link
        href={hrefFor(null)}
        aria-current={activeStatuses.length === 0 ? 'true' : undefined}
        className={cn(
          'shrink-0 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors',
          activeStatuses.length === 0 ? 'border-primary bg-primary text-primary-foreground' : 'bg-card hover:bg-accent',
        )}
      >
        All orders <span className="tabular-nums opacity-80">{total}</span>
      </Link>
      {visible.map((status) => {
        const active = activeStatuses.includes(status);
        return (
          <Link
            key={status}
            href={hrefFor(status)}
            aria-pressed={active}
            className={cn(
              'shrink-0 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors hover:brightness-95',
              badgeToneClass(statusTone(status)),
              active && 'ring-2 ring-ring/40',
            )}
          >
            {ORDER_STATUS_LABELS[status]} <span className="tabular-nums opacity-80">{counts[status] ?? 0}</span>
          </Link>
        );
      })}
    </div>
  );
}
