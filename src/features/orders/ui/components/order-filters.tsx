'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowRight, Filter, Loader2, Search, SlidersHorizontal, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { DateRangeFilter } from '@/components/shared/date-range-filter';
import { FilterField } from '@/components/shared/responsive-filters';
import { cn } from '@/lib/utils';
import { DraggableBottomSheet } from '@/components/shared/draggable-bottom-sheet';
import { useIsMobile } from '@/components/shared/responsive-dialog';
import { filterInputClass } from '@/components/shared/filters-bar';
import { LINE_STATUS_FILTERS, LINE_STATUS_LABELS, STATUS_ORDER } from '@/features/orders/domain/policies/order-status.policy';
import { INTERNAL_STATUS_LABELS } from '@/features/orders/domain/status';

const FILTER_TITLE = 'Filter orders';
const FILTER_DESCRIPTION = 'Narrow orders by date, status, courier, location, and other operational details.';

/**
 * Order search stays visible beside the shared icon-only mobile filter trigger.
 * Date, status, alert, and advanced filters all live inside the drawer so the
 * list keeps a short, predictable control row on phones.
 */
export function OrderFilters({
  q,
  from,
  to,
  holdByDate,
  holdEnd,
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
  statusCounts,
  totalOrders,
  flags,
  lineStatus,
  couriers,
  activeCount,
}: {
  q: string;
  from: string;
  to: string;
  holdByDate: string;
  holdEnd: boolean;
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
  statusCounts: Record<string, number>;
  totalOrders: number;
  flags: Array<{ key: string; label: string }>;
  lineStatus: string;
  couriers: Array<{ provider: { id: string; name: string } }>;
  activeCount: number;
}) {
  const router = useRouter();
  const formId = 'orders-filter-form';
  const [open, setOpen] = React.useState(false);
  const [term, setTerm] = React.useState(q);
  const [searching, setSearching] = React.useState(false);
  const [applying, setApplying] = React.useState(false);
  const isMobile = useIsMobile();
  const currentStatus = statuses[0] ?? '';
  const hasAdvanced = activeCount > 0;

  const currentQuery = React.useMemo(() => {
    const params = new URLSearchParams();
    if (q) params.set('q', q);
    if (from) params.set('from', from);
    if (to) params.set('to', to);
    if (holdByDate) params.set('holdByDate', holdByDate);
    if (holdEnd) params.set('holdEnd', '1');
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
  }, [q, from, to, holdByDate, holdEnd, channel, courier, settlement, paymentStatus, district, product, isExchange, preorderAvailability, flag, statuses, lineStatus]);

  React.useEffect(() => {
    setTerm(q);
    setSearching(false);
  }, [q]);

  React.useEffect(() => {
    setApplying(false);
  }, [channel, settlement, paymentStatus, district, product, isExchange, preorderAvailability, courier, from, to, holdByDate, holdEnd, flag, lineStatus, currentStatus]);

  const runSearch = (event: React.FormEvent) => {
    event.preventDefault();
    setSearching(true);
    const params = new URLSearchParams(currentQuery.toString());
    const trimmed = term.trim();
    if (trimmed) params.set('q', trimmed);
    else params.delete('q');
    params.delete('page');
    router.push(params.toString() ? `/orders?${params.toString()}` : '/orders');
  };

  const filterFields = (
    <div className="space-y-4">
      <FilterField label="Order date">
        <DateRangeFilter from={from} to={to} label="Order date" formId={formId} className="w-full" />
      </FilterField>

      <div className="grid gap-4 sm:grid-cols-2">
        <FilterField label="Hold by date">
          <Input id="holdByDate" name="holdByDate" type="date" defaultValue={holdByDate} className="w-full" />
        </FilterField>
        <FilterField label="Hold-end">
          <div className="flex min-h-10 items-center gap-2 rounded-md border px-3">
            <input id="holdEnd" name="holdEnd" type="checkbox" value="1" defaultChecked={holdEnd} className="size-4 accent-primary" />
            <label htmlFor="holdEnd" className="text-sm">Dates today or earlier</label>
          </div>
        </FilterField>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <FilterField label="Order status">
          <select name="status" defaultValue={currentStatus} aria-label="Order status" className={`${filterInputClass()} w-full`}>
            <option value="">All orders ({totalOrders})</option>
            {STATUS_ORDER.filter((status) => (statusCounts[status] ?? 0) > 0 || statuses.includes(status) || status === 'CANCELLED').map((status) => (
              <option key={status} value={status}>
                {INTERNAL_STATUS_LABELS[status]} ({statusCounts[status] ?? 0})
              </option>
            ))}
          </select>
        </FilterField>
      {flags.length > 0 ? (
        <FilterField label="Needs attention">
          <select name="flag" defaultValue={flag} aria-label="Needs attention" className={`${filterInputClass()} w-full`}>
            <option value="">Any order</option>
            {flags.map((entry) => <option key={entry.key} value={entry.key}>{entry.label}</option>)}
          </select>
        </FilterField>
      ) : null}
        <FilterField label="Channel">
          <select name="channel" defaultValue={channel === 'any' ? '' : channel} aria-label="Channel" className={`${filterInputClass()} w-full`}>
            <option value="">Any channel</option>
            <option value="FACEBOOK">Facebook</option>
            <option value="IN_STORE">In-store</option>
            <option value="OTHER">Other</option>
            <option value="WEBSITE">Website</option>
          </select>
        </FilterField>
        <FilterField label="Courier">
          <select name="courier" defaultValue={courier === 'any' ? '' : courier} aria-label="Courier" className={`${filterInputClass()} w-full`}>
            <option value="">Any courier</option>
            {couriers.map((entry) => <option key={entry.provider.id} value={entry.provider.id}>{entry.provider.name}</option>)}
          </select>
        </FilterField>
        <FilterField label="Settlement">
          <select name="settlement" defaultValue={settlement === 'any' ? '' : settlement} aria-label="Settlement" className={`${filterInputClass()} w-full`}>
            <option value="">Any settlement</option>
            <option value="UNSETTLED">Unsettled</option>
            <option value="IN_PAYMENT">In payment</option>
            <option value="SETTLED">Settled</option>
            <option value="NOT_APPLICABLE">Not applicable</option>
          </select>
        </FilterField>
        <FilterField label="Courier payment">
          <select name="payment" defaultValue={paymentStatus === 'any' ? '' : paymentStatus} aria-label="Courier payment" className={`${filterInputClass()} w-full`}>
            <option value="">Any payment</option>
            <option value="PENDING">Pending / unverified</option>
            <option value="UNPAID">Unpaid</option>
            <option value="PAID">Paid</option>
          </select>
        </FilterField>
      </div>

      <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Order details</p>
      <div className="grid gap-4 sm:grid-cols-2">
        <FilterField label="District">
          <Input name="district" defaultValue={district} className="w-full" aria-label="District" />
        </FilterField>
        <FilterField label="Exchange order">
          <select name="exchange" defaultValue={isExchange} aria-label="Exchange order" className={`${filterInputClass()} w-full`}>
            <option value="">Any</option>
            <option value="yes">Yes</option>
            <option value="no">No</option>
          </select>
        </FilterField>
        <FilterField label="Pre-order availability">
          <select name="preorderAvailability" defaultValue={preorderAvailability} aria-label="Pre-order availability" className={`${filterInputClass()} w-full`}>
            <option value="">Any</option>
            <option value="AVAILABLE">Available now</option>
            <option value="UNAVAILABLE">Still short</option>
          </select>
        </FilterField>
        <FilterField label="Line-item status">
          <select name="lineStatus" defaultValue={lineStatus} aria-label="Line-item status" className={`${filterInputClass()} w-full`}>
            <option value="">Any line status</option>
            {LINE_STATUS_FILTERS.map((status) => <option key={status} value={status}>{LINE_STATUS_LABELS[status]}</option>)}
          </select>
        </FilterField>
      </div>
      <FilterField label="Product or variant">
        <Input name="product" defaultValue={product} placeholder="Name or SKU" className="w-full" aria-label="Product or variant" />
      </FilterField>
    </div>
  );

  const filterTrigger = (
    <Button
      type="button"
      size="sm"
      variant={hasAdvanced ? 'default' : 'outline'}
      aria-label={`Open filters${activeCount > 0 ? `, ${activeCount} active` : ''}`}
      className="h-11 w-11 min-w-11 shrink-0 rounded-xl p-0 md:h-9 md:w-auto md:min-w-0 md:gap-2 md:px-3"
      onClick={() => setOpen(true)}
    >
      <SlidersHorizontal className="size-4" aria-hidden="true" />
      <span className="sr-only md:not-sr-only">Filters</span>
      {activeCount > 0 ? (
        <Badge variant="secondary" className="ml-0.5 hidden min-w-5 justify-center px-1.5 py-0 text-xs md:inline-flex">
          {activeCount}
        </Badge>
      ) : null}
    </Button>
  );

  const resetHref = '/orders';
  const filterActions = (
    <div className="flex w-full flex-col-reverse gap-2 md:flex-row md:justify-end">
      <Button asChild type="button" variant="outline" className="w-full md:w-auto">
        <Link href={resetHref} onClick={() => setOpen(false)}>Reset filters</Link>
      </Button>
      <Button type="submit" className="w-full md:w-auto gap-1.5" disabled={applying}>
        {applying ? <Loader2 className="size-4 animate-spin" /> : <Filter className="size-4" />}
        {applying ? 'Applying…' : 'Apply filters'}
      </Button>
    </div>
  );

  return (
    <div className="flex min-w-0 items-center gap-2">
      <form onSubmit={runSearch} role="search" className="flex min-w-0 flex-1 items-center rounded-xl border bg-card px-2 py-1.5 md:px-3 md:py-2">
        <Search className="mr-2 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <Input
          id="q"
          name="q"
          value={term}
          onChange={(event) => setTerm(event.target.value)}
          placeholder="Order no, phone or name"
          className="h-10 min-w-0 border-0 bg-transparent px-0 shadow-none focus-visible:ring-0"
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
            className="ml-1 inline-flex size-9 shrink-0 items-center justify-center rounded text-muted-foreground hover:text-foreground"
          >
            <X className="size-3.5" aria-hidden="true" />
          </button>
        ) : null}
        <Button
          type="submit"
          size="sm"
          variant="secondary"
          aria-label={searching ? 'Searching orders' : 'Run order search'}
          disabled={searching || (term.trim() === q.trim() && Boolean(q))}
          className="size-9 shrink-0 rounded-lg px-0 sm:w-auto sm:px-3 sm:text-xs"
        >
          {searching ? <Loader2 className="size-3.5 animate-spin" aria-hidden="true" /> : <ArrowRight className="size-4 sm:hidden" aria-hidden="true" />}
          <span className={cn('text-xs', searching ? 'sm:ml-1.5' : 'sr-only sm:not-sr-only')}>{searching ? 'Searching…' : 'Search'}</span>
        </Button>
      </form>

      {isMobile ? (
        <>
          {filterTrigger}
          <DraggableBottomSheet open={open} onOpenChange={setOpen} title={FILTER_TITLE} description={FILTER_DESCRIPTION} defaultHeight={0.64}>
            <form
              id={formId}
              method="get"
              action="/orders"
              onSubmit={() => {
                setApplying(true);
                setOpen(false);
              }}
              className="space-y-4"
            >
              {q ? <input type="hidden" name="q" value={q} /> : null}
              {filterFields}
              <div className="border-t border-border/80 pt-4">{filterActions}</div>
            </form>
          </DraggableBottomSheet>
        </>
      ) : (
        <Sheet open={open} onOpenChange={setOpen}>
          {filterTrigger}
          <SheetContent side="right" className="flex w-full max-w-full flex-col gap-0 overflow-hidden p-0 sm:max-w-md">
            <SheetHeader className="shrink-0 border-b pr-12 text-left">
              <SheetTitle>{FILTER_TITLE}</SheetTitle>
              <SheetDescription>{FILTER_DESCRIPTION}</SheetDescription>
            </SheetHeader>
            <form
              id={formId}
              method="get"
              action="/orders"
              onSubmit={() => {
                setApplying(true);
                setOpen(false);
              }}
              className="flex min-h-0 flex-1 flex-col"
            >
              {q ? <input type="hidden" name="q" value={q} /> : null}
              <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">{filterFields}</div>
              <SheetFooter className="shrink-0 border-t bg-background p-4">{filterActions}</SheetFooter>
            </form>
          </SheetContent>
        </Sheet>
      )}
    </div>
  );
}
