'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Filter, Loader2, Search, SlidersHorizontal, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { DateRangeFilter } from '@/components/shared/date-range-filter';
import { cn } from '@/lib/utils';

/**
 * Order list filters.
 *
 * Thirteen always-visible inputs made the page look like a report builder. The
 * everyday controls are on one row — one search box that understands an order
 * number, a phone, a name or a courier consignment, and one date window — while
 * the operational filters (channel, courier, settlement, district, product…)
 * live behind a single "Filters" button that shows how many are on. The
 * status chips moved below this panel, where they read as a summary rather
 * than as a second row of filters.
 */
export function OrderFilters({
  q,
  from,
  to,
  channel,
  courier,
  settlement,
  paymentStatus,
  district,
  product,
  isExchange,
  preorderAvailability,
  flag,
  statuses,
  lineStatus,
  couriers,
  activeCount,
}: {
  q: string;
  from: string;
  to: string;
  channel: string;
  courier: string;
  settlement: string;
  paymentStatus: string;
  district: string;
  product: string;
  isExchange: string;
  preorderAvailability: string;
  flag: string;
  statuses: string[];
  lineStatus: string;
  couriers: Array<{ provider: { id: string; name: string } }>;
  activeCount: number;
}) {
  const router = useRouter();
  /*
   * The current query is rebuilt from the props the page already parsed rather
   * than from `useSearchParams`. That hook would force the entire orders page into
   * a Suspense boundary just to learn what it was already told.
   */
  const currentQuery = React.useMemo(() => {
    const params = new URLSearchParams();
    if (q) params.set('q', q);
    if (from) params.set('from', from);
    if (to) params.set('to', to);
    if (channel) params.set('channel', channel);
    if (courier) params.set('courier', courier);
    if (settlement) params.set('settlement', settlement);
    if (paymentStatus) params.set('payment', paymentStatus);
    if (district) params.set('district', district);
    if (product) params.set('product', product);
    if (isExchange) params.set('exchange', isExchange);
    if (preorderAvailability) params.set('preorderAvailability', preorderAvailability);
    if (flag) params.set('flag', flag);
    statuses.forEach((status) => params.append('status', status));
    if (lineStatus) params.set('lineStatus', lineStatus);
    return params;
  }, [q, from, to, channel, courier, settlement, paymentStatus, district, product, isExchange, preorderAvailability, flag, statuses, lineStatus]);
  const [open, setOpen] = React.useState(false);
  const [term, setTerm] = React.useState(q);
  const [searching, setSearching] = React.useState(false);
  const [applying, setApplying] = React.useState(false);
  const hasAdvanced = Boolean(channel || settlement || paymentStatus || district || product || isExchange || preorderAvailability || courier || lineStatus);
  const clearHref = flag ? `/orders?flag=${flag}` : '/orders';

  // The bar reflects the URL, so Back and a cleared filter do not leave stale text.
  React.useEffect(() => {
    setTerm(q);
    setSearching(false);
  }, [q]);

  /**
   * Searching is its own action, not part of the filter form.
   *
   * A search box that shares a form with eight selects means changing one filter
   * silently re-submits whatever was typed, and pressing Enter searches — but
   * changing a select also searches. Separating them makes each do one thing.
   */
  const runSearch = (event: React.FormEvent) => {
    event.preventDefault();
    setSearching(true);
    const params = new URLSearchParams(currentQuery.toString());
    const trimmed = term.trim();
    if (trimmed) params.set('q', trimmed);
    else params.delete('q');
    // A new search starts from page one; keeping the old page number is how a
    // search lands on an empty page 3.
    params.delete('page');
    router.push(params.toString() ? `/orders?${params.toString()}` : '/orders');
  };

  // Filters also show progress: they are a server round-trip like any other.
  React.useEffect(() => {
    setApplying(false);
  }, [channel, settlement, paymentStatus, district, product, isExchange, preorderAvailability, courier, from, to, flag, lineStatus]);

  return (
    <div className="space-y-2">
      {/* Standalone search — its own surface, its own button. */}
      <form onSubmit={runSearch} role="search" className="flex items-center gap-2 rounded-xl border bg-card p-2">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input
            id="q"
            name="q"
            value={term}
            onChange={(event) => setTerm(event.target.value)}
            placeholder="Order no, phone, name or courier consignment"
            className="border-0 bg-transparent pl-8 shadow-none focus-visible:ring-0"
            aria-label="Search orders"
          />
          {term ? (
            <button
              type="button"
              onClick={() => {
                setTerm('');
                const params = new URLSearchParams(currentQuery.toString());
                params.delete('q');
                params.delete('page');
                router.push(params.toString() ? `/orders?${params.toString()}` : '/orders');
              }}
              aria-label="Clear search"
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:text-foreground"
            >
              <X className="size-3.5" />
            </button>
          ) : null}
        </div>
        <Button type="submit" size="sm" className="shrink-0 gap-1.5" disabled={searching || (term.trim() === q.trim() && Boolean(q))}>
          {searching ? <Loader2 className="size-4 animate-spin" /> : <Search className="size-4" />}
          {searching ? 'Searching…' : 'Search'}
        </Button>
      </form>

      <form method="get" action="/orders" onSubmit={() => setApplying(true)} className="rounded-xl border bg-card">
        {q ? <input type="hidden" name="q" value={q} /> : null}
        {statuses.map((status) => <input key={status} type="hidden" name="status" value={status} />)}
        {flag ? <input type="hidden" name="flag" value={flag} /> : null}
        <div className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center">
          <div className="flex flex-wrap items-center gap-2">
            <DateRangeFilter from={from} to={to} label="Order date" />
            <Popover open={open} onOpenChange={setOpen}>
              <PopoverTrigger asChild>
                <Button type="button" variant={hasAdvanced ? 'default' : 'outline'} className="gap-2">
                  <SlidersHorizontal className="size-4" />
                  Filters
                  {hasAdvanced ? (
                    <Badge variant="secondary" className="ml-0.5 px-1.5 py-0 text-[10px]">
                      {activeCount}
                    </Badge>
                  ) : null}
                </Button>
              </PopoverTrigger>
              {/*
               * Fixed 340px is wider than a 320px phone, which pushed half the
               * panel off-screen with no way to reach it. On a narrow screen the
               * panel takes the viewport instead; the grids inside collapse to
               * one column so two selects never share 140px.
               */}
              <PopoverContent align="end" className="w-[min(340px,calc(100vw-1.5rem))] space-y-3 p-3">
                <p className="text-xs font-medium text-muted-foreground">Narrow the list</p>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <FilterField label="Channel">
                    <Select name="channel" defaultValue={channel || 'any'}>
                      <SelectTrigger className="h-8" aria-label="Channel">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="any">Any</SelectItem>
                        <SelectItem value="FACEBOOK">Facebook</SelectItem>
                        <SelectItem value="IN_STORE">In-store</SelectItem>
                        <SelectItem value="OTHER">Other</SelectItem>
                      </SelectContent>
                    </Select>
                  </FilterField>
                  <FilterField label="Courier">
                    <Select name="courier" defaultValue={courier || 'any'}>
                      <SelectTrigger className="h-8" aria-label="Courier">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="any">Any</SelectItem>
                        {couriers.map((entry) => (
                          <SelectItem key={entry.provider.id} value={entry.provider.id}>
                            {entry.provider.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </FilterField>
                  <FilterField label="Settlement">
                    <Select name="settlement" defaultValue={settlement || 'any'}>
                      <SelectTrigger className="h-8" aria-label="Settlement">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="any">Any</SelectItem>
                        <SelectItem value="UNSETTLED">Unsettled</SelectItem>
                        <SelectItem value="IN_PAYMENT">In payment</SelectItem>
                        <SelectItem value="SETTLED">Settled</SelectItem>
                        <SelectItem value="NOT_APPLICABLE">Not applicable</SelectItem>
                      </SelectContent>
                    </Select>
                  </FilterField>
                  <FilterField label="Courier payment">
                    <Select name="payment" defaultValue={paymentStatus || 'any'}>
                      <SelectTrigger className="h-8" aria-label="Courier payment">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="any">Any</SelectItem>
                        <SelectItem value="PENDING">Pending / unverified</SelectItem>
                        <SelectItem value="UNPAID">Unpaid</SelectItem>
                        <SelectItem value="PAID">Paid</SelectItem>
                      </SelectContent>
                    </Select>
                  </FilterField>
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <FilterField label="District">
                    <Input name="district" defaultValue={district} className="h-8" aria-label="District" />
                  </FilterField>
                  <FilterField label="Exchange order">
                    <Select name="exchange" defaultValue={isExchange || 'any'}>
                      <SelectTrigger className="h-8" aria-label="Exchange order">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="any">Any</SelectItem>
                        <SelectItem value="yes">Yes</SelectItem>
                        <SelectItem value="no">No</SelectItem>
                      </SelectContent>
                    </Select>
                  </FilterField>
                  <FilterField label="Pre-order availability">
                    <Select name="preorderAvailability" defaultValue={preorderAvailability || 'any'}>
                      <SelectTrigger className="h-8" aria-label="Pre-order availability">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="any">Any</SelectItem>
                        <SelectItem value="AVAILABLE">Available now</SelectItem>
                        <SelectItem value="UNAVAILABLE">Still short</SelectItem>
                      </SelectContent>
                    </Select>
                  </FilterField>
                  <FilterField label="Line-item outcome">
                    <Select name="lineStatus" defaultValue={lineStatus || 'any'}>
                      <SelectTrigger className="h-8" aria-label="Line-item outcome">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="any">Any outcome</SelectItem>
                        {['DISPATCHED', 'DELIVERED', 'RETURN_PROCESSING', 'RETURNED', 'DAMAGED', 'EXCHANGE_PROCESSING', 'EXCHANGED'].map((status) => (
                          <SelectItem key={status} value={status}>
                            {status.replaceAll('_', ' ').toLowerCase().replace(/^./, (letter) => letter.toUpperCase())}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </FilterField>
                </div>
                <FilterField label="Product or variant">
                  <Input name="product" defaultValue={product} placeholder="Name or SKU" className="h-8" aria-label="Product or variant" />
                </FilterField>
                <div className="flex items-center justify-between gap-2 border-t pt-2">
                  <Button type="button" size="sm" variant="ghost" className="h-7 text-xs" asChild>
                    <Link href={clearHref}>Reset</Link>
                  </Button>
                  <Button type="submit" size="sm" className="h-7 text-xs" onClick={() => setOpen(false)}>
                    Apply
                  </Button>
                </div>
              </PopoverContent>
            </Popover>
            <Button type="submit" className={cn('gap-1.5')} disabled={applying}>
              {applying ? <Loader2 className="size-4 animate-spin" /> : <Filter className="size-4" />}
              {applying ? 'Filtering…' : 'Apply'}
            </Button>
            {activeCount > 0 || q || from || to ? (
              <Button type="button" size="icon" variant="ghost" asChild aria-label="Clear all filters">
                <Link href={clearHref}>
                  <X className="size-4" />
                </Link>
              </Button>
            ) : null}
          </div>
        </div>
      </form>
    </div>
  );
}

function FilterField({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="space-y-1 text-[11px] font-medium text-muted-foreground">
      <span>{label}</span>
      {children}
    </label>
  );
}
