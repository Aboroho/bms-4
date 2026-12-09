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

  // `makeHref(1)` already carries every active filter; split it so the jump form
  // can post to the same path with the same filters and only change `page`.
  const firstHref = makeHref(1);
  const [jumpPath, jumpQuery = ''] = firstHref.split('?');
  const preserved = [...new URLSearchParams(jumpQuery).entries()].filter(([key]) => key !== 'page');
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
        {/* Direct page jump: 20 rows a page through 60 pages of orders is not a
            realistic way to reach a specific week. */}
        <form method="get" action={jumpPath || undefined} className="flex items-center gap-1">
          {preserved.map(([key, value]) => (
            <input key={`${key}:${value}`} type="hidden" name={key} value={value} />
          ))}
          <label htmlFor={`page-jump-${makeHref(1).length}`} className="sr-only">
            Jump to page
          </label>
          <input
            key={current}
            id={`page-jump-${makeHref(1).length}`}
            name="page"
            type="number"
            min={1}
            max={pages}
            defaultValue={current}
            className="h-8 w-14 rounded-md border bg-transparent px-2 text-center text-xs tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none"
            aria-label={`Jump to page, 1 to ${pages}`}
          />
          <span className="text-xs text-muted-foreground">of {pages}</span>
          <Button type="submit" variant="ghost" size="sm" className="h-8 px-2 text-xs">
            Go
          </Button>
        </form>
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
