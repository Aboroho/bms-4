import Link from 'next/link';
import { ChevronLeft, ChevronRight, MoreHorizontal } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { pageWindow } from '@/lib/pagination-pages';
import { can } from '@/lib/auth/authorize';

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
  const numbers = pageWindow(current, pages);

  return (
    <div className={cn('flex flex-col items-center justify-between gap-3 sm:flex-row', className)}>
      <p className="text-xs text-muted-foreground">
        Showing <span className="font-medium text-foreground">{from}</span>–<span className="font-medium text-foreground">{to}</span> of{' '}
        <span className="font-medium text-foreground">{total}</span>
      </p>
      {/*
        On a phone the numbered buttons plus the jump box were 434 px wide and
        pushed the whole page sideways. Phones get previous / "Page 2 of 4" /
        next, with jump-to-page below; wider screens keep the full strip.
      */}
      <nav aria-label="Pagination" className="flex w-full flex-wrap items-center justify-center gap-1 sm:w-auto sm:flex-nowrap">
        <Button variant="outline" size="icon-sm" asChild={current > 1} disabled={current <= 1} aria-disabled={current <= 1}>
          {current > 1 ? (
            <Link href={makeHref(current - 1)} rel="prev" aria-label="Previous page">
              <ChevronLeft className="size-4" />
            </Link>
          ) : (
            <span aria-label="Previous page">
              <ChevronLeft className="size-4" />
            </span>
          )}
        </Button>

        <span className="px-1 text-xs font-medium tabular-nums text-muted-foreground sm:hidden">
          Page {current} of {pages}
        </span>

        <div className="hidden items-center gap-1 sm:flex">
        {numbers.map((entry, index) =>
          entry === 'gap' ? (
            <span key={`gap-${index}`} className="flex size-8 items-center justify-center text-muted-foreground" aria-hidden>
              <MoreHorizontal className="size-4" />
            </span>
          ) : (
            <Button
              key={entry}
              variant={entry === current ? 'default' : 'outline'}
              size="icon-sm"
              asChild={entry !== current}
              aria-current={entry === current ? 'page' : undefined}
            >
              {entry === current ? <span className="tabular-nums">{entry}</span> : <Link href={makeHref(entry)} className="tabular-nums">{entry}</Link>}
            </Button>
          ),
        )}
        </div>

        <Button variant="outline" size="icon-sm" asChild={current < pages} disabled={current >= pages} aria-disabled={current >= pages}>
          {current < pages ? (
            <Link href={makeHref(current + 1)} rel="next" aria-label="Next page">
              <ChevronRight className="size-4" />
            </Link>
          ) : (
            <span aria-label="Next page">
              <ChevronRight className="size-4" />
            </span>
          )}
        </Button>

        {/* Direct jump: 20 rows a page through 60 pages of orders is not a
            realistic way to reach a specific week even with numbers. */}
        <form method="get" action={jumpPath || undefined} className="mt-1 flex w-full items-center justify-center gap-1 sm:mt-0 sm:ml-1 sm:w-auto">
          {preserved.map(([key, value]) => (
            <input key={`${key}:${value}`} type="hidden" name={key} value={value} />
          ))}
          <label htmlFor="page-jump" className="sr-only">
            Jump to page
          </label>
          <input
            key={current}
            id="page-jump"
            name="page"
            type="number"
            min={1}
            max={pages}
            defaultValue={current}
            className="h-8 w-14 rounded-md border bg-transparent px-2 text-center text-xs tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none"
            aria-label={`Jump to page, 1 to ${pages}`}
          />
          <Button type="submit" variant="secondary" size="sm" className="min-h-11 px-3 text-xs sm:h-8 sm:min-h-0 sm:px-2">
            Go
          </Button>
        </form>
      </nav>
    </div>
  );
}
