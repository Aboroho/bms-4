import Link from 'next/link';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

/**
 * Server-friendly pagination. `makeHref` rebuilds the current URL with a new
 * page number while preserving filters.
 */
export function Pagination({
  page,
  pageSize,
  total,
  makeHref,
  className,
}: {
  page: number;
  pageSize: number;
  total: number;
  makeHref: (page: number) => string;
  className?: string;
}) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const current = Math.min(Math.max(1, page), pages);
  const from = total === 0 ? 0 : (current - 1) * pageSize + 1;
  const to = Math.min(current * pageSize, total);
  return (
    <div className={cn('flex flex-col items-center justify-between gap-2 sm:flex-row', className)}>
      <p className="text-xs text-muted-foreground">
        Showing <span className="font-medium text-foreground">{from}</span>–<span className="font-medium text-foreground">{to}</span> of{' '}
        <span className="font-medium text-foreground">{total}</span>
      </p>
      <div className="flex items-center gap-1.5">
        <Button variant="outline" size="sm" asChild={current > 1} disabled={current <= 1} aria-disabled={current <= 1}>
          {current > 1 ? (
            <Link href={makeHref(current - 1)} rel="prev">
              <ChevronLeft className="size-4" /> Previous
            </Link>
          ) : (
            <span>
              <ChevronLeft className="size-4" /> Previous
            </span>
          )}
        </Button>
        <span className="px-1 text-xs text-muted-foreground">
          Page {current} of {pages}
        </span>
        <Button variant="outline" size="sm" asChild={current < pages} disabled={current >= pages} aria-disabled={current >= pages}>
          {current < pages ? (
            <Link href={makeHref(current + 1)} rel="next">
              Next <ChevronRight className="size-4" />
            </Link>
          ) : (
            <span>
              Next <ChevronRight className="size-4" />
            </span>
          )}
        </Button>
      </div>
    </div>
  );
}
