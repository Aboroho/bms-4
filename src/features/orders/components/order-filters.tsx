'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Filter, Loader2, Search, SlidersHorizontal, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet';
import { Drawer, DrawerContent, DrawerDescription, DrawerFooter, DrawerHeader, DrawerTitle, DrawerTrigger } from '@/components/ui/drawer';
import { DateRangeFilter } from '@/components/shared/date-range-filter';
import { useIsMobile } from '@/components/shared/responsive-dialog';


/**
 * Order list filters.
 *
 * Search stays visible for fast lookup (order no, phone, name, consignment).
 * The date window stays visible. Operational filters live in a dedicated
 * full-screen-on-mobile / side-drawer-on-desktop sheet so the list is not
 * buried under a wall of controls.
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
  const formId = 'orders-filter-form';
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

  React.useEffect(() => {
    setTerm(q);
    setSearching(false);
  }, [q]);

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

  React.useEffect(() => {
    setApplying(false);
  }, [channel, settlement, paymentStatus, district, product, isExchange, preorderAvailability, courier, from, to, flag, lineStatus]);

  const isMobile = useIsMobile();
  const hasAnyFilter = activeCount > 0 || Boolean(q || from || to || flag);
  const snapPoints: (number | string)[] = [0.55, 0.92];
  const [snap, setSnap] = React.useState<number | string | null>(snapPoints[1]);

  const filterFields = (
    <>
      <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Operations</p>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <FilterField label="Channel">
          <Select name="channel" defaultValue={channel || 'any'}>
            <SelectTrigger className="w-full" aria-label="Channel">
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
            <SelectTrigger className="w-full" aria-label="Courier">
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
            <SelectTrigger className="w-full" aria-label="Settlement">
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
            <SelectTrigger className="w-full" aria-label="Courier payment">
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

      <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Order details</p>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <FilterField label="District">
          <Input name="district" defaultValue={district} className="w-full" aria-label="District" />
        </FilterField>
        <FilterField label="Exchange order">
          <Select name="exchange" defaultValue={isExchange || 'any'}>
            <SelectTrigger className="w-full" aria-label="Exchange order">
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
            <SelectTrigger className="w-full" aria-label="Pre-order availability">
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
            <SelectTrigger className="w-full" aria-label="Line-item outcome">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="any">Any outcome</SelectItem>
              {/* Dispatch is an order-level status, so it is not a line outcome. */}
              {['DELIVERED', 'RETURN_PROCESSING', 'RETURNED', 'DAMAGED', 'EXCHANGE_PROCESSING', 'EXCHANGED'].map((status) => (
                <SelectItem key={status} value={status}>
                  {status.replaceAll('_', ' ').toLowerCase().replace(/^./, (letter) => letter.toUpperCase())}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </FilterField>
      </div>
      <FilterField label="Product or variant">
        <Input name="product" defaultValue={product} placeholder="Name or SKU" className="w-full" aria-label="Product or variant" />
      </FilterField>
    </>
  );

  const filterTrigger = (
    <Button
      type="button"
      size="sm"
      variant={hasAdvanced ? 'default' : 'outline'}
      className="h-8 min-h-9 gap-1 px-2 text-[11px] sm:h-8 sm:min-h-0 sm:gap-1.5 sm:px-3 sm:text-xs"
    >
      <SlidersHorizontal className="size-4" />
      <span>Filters</span>
      {hasAdvanced ? (
        <Badge variant="secondary" className="ml-0.5 min-w-5 justify-center px-1.5 py-0 text-[10px]">
          {activeCount}
        </Badge>
      ) : null}
    </Button>
  );

  const footerActions = (
    <div className="flex w-full flex-col-reverse gap-2 sm:flex-row sm:justify-end">
      <Button type="button" variant="outline" size="sm" className="min-h-9 w-full sm:min-h-0 sm:w-auto" asChild>
        <Link href={clearHref}>Reset filters</Link>
      </Button>
      <Button type="submit" size="sm" className="min-h-9 w-full gap-1.5 sm:min-h-0 sm:w-auto" disabled={applying} onClick={() => setOpen(false)}>
        {applying ? <Loader2 className="size-4 animate-spin" /> : <Filter className="size-4" />}
        {applying ? 'Applying…' : 'Apply filters'}
      </Button>
    </div>
  );

  return (
    <div className="space-y-2">
      {/* Standalone search — its own action. */}
      <form onSubmit={runSearch} role="search" className="flex w-full items-center gap-1.5 rounded-xl border bg-card p-1.5 sm:gap-2 sm:p-2">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input
            id="q"
            name="q"
            value={term}
            onChange={(event) => setTerm(event.target.value)}
            placeholder="Order no, phone, name, or consignment"
            className="h-9 border-0 bg-transparent pl-8 pr-8 shadow-none focus-visible:ring-0 sm:h-10"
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
        <Button
          type="submit"
          size="sm"
          className="h-9 min-h-9 w-9 shrink-0 p-0 sm:h-9 sm:w-auto sm:min-h-0 sm:gap-1.5 sm:px-3"
          aria-label="Run order search"
          disabled={searching || (term.trim() === q.trim() && Boolean(q))}
        >
          {searching ? <Loader2 className="size-4 animate-spin" /> : <Search className="size-4" />}
          <span className="hidden sm:inline">{searching ? 'Searching…' : 'Search'}</span>
        </Button>
      </form>

      {/* Date range (visible) + filter drawer trigger. Kept in one row on mobile. */}
      <div className="flex flex-wrap items-center gap-2 rounded-xl border bg-card p-2 sm:flex-nowrap sm:p-3">
        <div className="min-w-0 flex-1">
          <DateRangeFilter from={from} to={to} label="Order date" formId={formId} className="w-full sm:w-auto" />
        </div>
        <div className="flex shrink-0 items-center gap-1.5 sm:ml-auto sm:gap-2">
          {hasAnyFilter ? (
            <Button type="button" size="sm" variant="ghost" asChild className="h-8 min-h-9 gap-1 px-2 text-muted-foreground sm:h-8 sm:min-h-0 sm:px-3">
              <Link href={clearHref} aria-label="Clear filters">
                <X className="size-4" />
                <span className="hidden sm:inline">Clear</span>
              </Link>
            </Button>
          ) : null}

          {isMobile ? (
            <Drawer
              open={open}
              onOpenChange={(next) => {
                setOpen(next);
                if (next) setSnap(snapPoints[1]);
              }}
              snapPoints={snapPoints}
              activeSnapPoint={snap}
              setActiveSnapPoint={setSnap}
              fadeFromIndex={1}
            >
              <DrawerTrigger asChild>{filterTrigger}</DrawerTrigger>
              <DrawerContent className="max-h-[96dvh]">
                <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                  <DrawerHeader className="shrink-0 border-b pr-4 pb-3">
                    <DrawerTitle>Filter orders</DrawerTitle>
                    <DrawerDescription>Narrow the list by channel, courier, settlement, location, and more.</DrawerDescription>
                  </DrawerHeader>
                  <form id={formId} method="get" action="/orders" onSubmit={() => setApplying(true)} className="flex min-h-0 flex-1 flex-col overflow-hidden">
                    {q ? <input type="hidden" name="q" value={q} /> : null}
                    {statuses.map((status) => <input key={status} type="hidden" name="status" value={status} />)}
                    {flag ? <input type="hidden" name="flag" value={flag} /> : null}
                    <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain p-4">{filterFields}</div>
                    <DrawerFooter className="shrink-0 border-t bg-background p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
                      {footerActions}
                    </DrawerFooter>
                  </form>
                </div>
              </DrawerContent>
            </Drawer>
          ) : (
            <Sheet open={open} onOpenChange={setOpen}>
              <SheetTrigger asChild>{filterTrigger}</SheetTrigger>
              <SheetContent side="right" className="w-full max-w-full gap-0 p-0 sm:max-w-md">
                <SheetHeader className="shrink-0 border-b pr-12 text-left">
                  <SheetTitle>Filter orders</SheetTitle>
                  <SheetDescription>Narrow the list by channel, courier, settlement, location, and more.</SheetDescription>
                </SheetHeader>
                <form id={formId} method="get" action="/orders" onSubmit={() => setApplying(true)} className="flex min-h-0 flex-1 flex-col">
                  {q ? <input type="hidden" name="q" value={q} /> : null}
                  {statuses.map((status) => <input key={status} type="hidden" name="status" value={status} />)}
                  {flag ? <input type="hidden" name="flag" value={flag} /> : null}
                  <div className="flex-1 space-y-4 overflow-y-auto p-4">{filterFields}</div>
                  <SheetFooter className="shrink-0 border-t bg-background p-4">{footerActions}</SheetFooter>
                </form>
              </SheetContent>
            </Sheet>
          )}

          <Button
            type="button"
            size="sm"
            variant="secondary"
            className="h-8 min-h-9 gap-1 px-2 text-[11px] sm:h-8 sm:min-h-0 sm:gap-1.5 sm:px-3 sm:text-xs"
            disabled={applying}
            onClick={() => {
              setApplying(true);
              const params = new URLSearchParams(currentQuery.toString());
              const fromInput = document.querySelector<HTMLInputElement>(`input[name="from"][form="${formId}"]`);
              const toInput = document.querySelector<HTMLInputElement>(`input[name="to"][form="${formId}"]`);
              const nextFrom = fromInput?.value ?? from;
              const nextTo = toInput?.value ?? to;
              if (nextFrom) params.set('from', nextFrom);
              else params.delete('from');
              if (nextTo) params.set('to', nextTo);
              else params.delete('to');
              params.delete('page');
              router.push(params.toString() ? `/orders?${params.toString()}` : '/orders');
            }}
          >
            {applying ? <Loader2 className="size-4 animate-spin" /> : <Filter className="size-4" />}
            {applying ? 'Applying…' : 'Apply'}
          </Button>
        </div>
      </div>
    </div>
  );
}

function FilterField({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="space-y-1.5 text-sm">
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
      {children}
    </label>
  );
}
