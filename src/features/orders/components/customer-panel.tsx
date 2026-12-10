'use client';

import * as React from 'react';
import { CheckCircle2, Loader2, Search, UserCheck, UserPlus, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { FormField } from '@/components/shared/form-field';
import { DistrictSelect, UpazilaSelect } from '@/components/shared/location-selects';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { lookupCustomersAction, searchCustomersAction } from '@/features/customers/actions';
import type { CustomerMatch } from '@/features/customers/service';
import { formatPhone } from '@/lib/validation/phone';
import { formatRelative } from '@/lib/dates';
import { findDistrict } from '@/lib/geo/bd-locations';
import { cn } from '@/lib/utils';

type CustomerErrors = {
  customerName?: string;
  customerPhone?: string;
  customerAltPhone?: string;
  deliveryAddress?: string;
  deliveryDistrict?: string;
  deliveryUpazila?: string;
};

/**
 * Customer resolution during order entry.
 *
 * Two ways in, because staff get customer details two ways: a phone number
 * arrives from Messenger, or a returning customer walks in and is recognised by
 * name. Searching shows the candidates inline; picking one refills the name,
 * phone and the saved district/upazila and marks the card as selected. The
 * dialog is still there for the ambiguous case — two profiles on one number —
 * because phones are not unique and silently attaching the newest match would
 * put one customer's orders under another's name (spec 6.2).
 */
export function CustomerPanel({
  name,
  phone,
  altPhone,
  address,
  district,
  upazila,
  note,
  errors,
  onChange,
  onPick,
  customerId,
  selectedCustomer,
  onClearCustomer,
  saveCustomer,
  onSaveCustomerChange,
  canSearch = true,
}: {
  name: string;
  phone: string;
  altPhone: string;
  address: string;
  district: string;
  upazila: string;
  note: string;
  errors: CustomerErrors;
  onChange: (field: 'customerName' | 'customerPhone' | 'customerAltPhone' | 'deliveryAddress' | 'deliveryDistrict' | 'deliveryUpazila' | 'deliveryNote', value: string) => void;
  onPick: (customer: CustomerMatch) => void;
  customerId: string | null;
  /** The linked profile, so the panel can prove *which* customer is selected. */
  selectedCustomer: CustomerMatch | null;
  onClearCustomer: () => void;
  saveCustomer: boolean;
  onSaveCustomerChange: (value: boolean) => void;
  canSearch?: boolean;
}) {
  const [query, setQuery] = React.useState('');
  const [matches, setMatches] = React.useState<CustomerMatch[] | null>(null);
  const [searching, setSearching] = React.useState(false);
  const [searchError, setSearchError] = React.useState<string | null>(null);
  const [matchOpen, setMatchOpen] = React.useState(false);
  const [phoneLoading, setPhoneLoading] = React.useState(false);
  const [duplicates, setDuplicates] = React.useState<CustomerMatch[]>([]);

  /** Search by name, code or any phone fragment. */
  const runSearch = async (text: string) => {
    const trimmed = text.trim();
    if (trimmed.length < 2) {
      setMatches(null);
      setSearchError(null);
      return;
    }
    setSearching(true);
    setSearchError(null);
    try {
      const result = await searchCustomersAction({ query: trimmed });
      if (result.ok) {
        setMatches(result.data);
        setSearchError(null);
      } else {
        setMatches([]);
        setSearchError(result.error);
      }
    } catch {
      setMatches([]);
      setSearchError('Could not search customers. Check the connection and try again.');
    } finally {
      setSearching(false);
    }
  };

  // Debounced so typing a name does not fire a request per keystroke.
  React.useEffect(() => {
    if (!canSearch || query.trim().length < 2) return;
    const timer = setTimeout(() => void runSearch(query), 260);
    return () => clearTimeout(timer);
  }, [query, canSearch]);

  /**
   * Checking the typed phone for an existing profile. This is what catches a
   * returning customer who gives only a number, and it never auto-links: when
   * several profiles share the number the dialog makes the user choose.
   */
  const checkPhone = async () => {
    if (phone.trim().length < 3) return;
    setPhoneLoading(true);
    try {
      const result = await lookupCustomersAction({ phone: phone.trim() });
      if (result.ok) {
        setDuplicates(result.data);
        if (result.data.length > 0 && !customerId) setMatchOpen(true);
      }
    } finally {
      setPhoneLoading(false);
    }
  };

  const districtMissing = !district && errors.deliveryDistrict;
  const upazilaOptions = findDistrict(district)?.upazilas.length ?? 0;

  return (
    <div className="space-y-4">
      {/* ---------- Selected customer -------------------------------------- */}
      {customerId ? (
        <div
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-success/50 bg-success/5 px-3 py-2"
          role="status"
          aria-live="polite"
        >
          <div className="flex min-w-0 items-center gap-2">
            <CheckCircle2 className="size-4 shrink-0 text-success" aria-hidden />
            <div className="min-w-0">
              <p className="truncate text-sm font-medium">
                {selectedCustomer?.name ?? name}
                {selectedCustomer ? <span className="ml-1.5 font-mono text-xs font-normal text-muted-foreground">{selectedCustomer.code}</span> : null}
              </p>
              <p className="truncate text-xs text-muted-foreground">
                Existing customer selected
                {selectedCustomer ? ` · ${selectedCustomer.orderCount} order${selectedCustomer.orderCount === 1 ? '' : 's'} · ${formatPhone(selectedCustomer.primaryPhone)}` : ''}
              </p>
            </div>
          </div>
          <Button type="button" variant="ghost" size="sm" className="h-7 gap-1 px-2 text-xs" onClick={onClearCustomer}>
            <X className="size-3.5" /> Use a new customer
          </Button>
        </div>
      ) : null}

      {/* ---------- Search an existing customer ---------------------------- */}
      {canSearch ? (
        <div className="space-y-2 rounded-lg border bg-muted/20 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm font-medium">Existing customer?</p>
            <span className="text-xs text-muted-foreground">Search by phone, name or code</span>
          </div>
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <Input
              id="customerSearch"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="e.g. 01712345678, Rahim, or CUS-000123"
              className="pl-8 pr-9"
              aria-label="Search existing customers"
              aria-describedby="customer-search-hint"
              autoComplete="off"
            />
            {query ? (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="absolute right-1 top-1/2 -translate-y-1/2 text-muted-foreground"
                onClick={() => {
                  setQuery('');
                  setMatches(null);
                }}
                aria-label="Clear customer search"
              >
                <X className="size-4" />
              </Button>
            ) : null}
          </div>
          <p id="customer-search-hint" className="text-xs text-muted-foreground">
            Picking someone fills in their saved name, phone and delivery address.
          </p>

          {searching ? (
            <p className="flex items-center gap-2 px-1 py-2 text-xs text-muted-foreground">
              <Loader2 className="size-3.5 animate-spin" /> Searching customers…
            </p>
          ) : null}

          {!searching && searchError ? (
            <p className="rounded-md border border-destructive/30 bg-destructive/5 px-2 py-1.5 text-xs text-destructive" role="alert">
              {searchError}
            </p>
          ) : null}

          {!searching && matches && matches.length === 0 && !searchError ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-background px-2 py-2 text-xs text-muted-foreground">
              <span>
                <UserPlus className="mr-1 inline size-3.5" /> No customer matches “{query.trim()}”.
              </span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 text-xs"
                onClick={() => {
                  onClearCustomer();
                  setQuery('');
                  setMatches(null);
                  if (!name && query.trim().length > 1 && !/\d/.test(query)) onChange('customerName', query.trim());
                }}
              >
                Use as a new customer
              </Button>
            </div>
          ) : null}

          {!searching && matches && matches.length > 0 ? (
            <ul className="space-y-1" role="list">
              {matches.map((match) => {
                const selected = match.id === customerId;
                return (
                  <li key={match.id}>
                    <button
                      type="button"
                      onClick={() => {
                        onPick(match);
                        setQuery('');
                        setMatches(null);
                        setDuplicates([]);
                      }}
                      aria-pressed={selected}
                      className={cn(
                        'flex w-full items-start justify-between gap-3 rounded-md border px-2.5 py-2 text-left text-sm transition-colors',
                        selected ? 'border-success/60 bg-success/10' : 'bg-background hover:bg-accent',
                      )}
                    >
                      <span className="min-w-0">
                        <span className="flex items-center gap-1.5">
                          <span className="truncate font-medium">{match.name}</span>
                          <span className="shrink-0 font-mono text-[11px] text-muted-foreground">{match.code}</span>
                        </span>
                        <span className="block truncate text-xs text-muted-foreground">
                          {formatPhone(match.primaryPhone)}
                          {match.altPhone ? ` / ${formatPhone(match.altPhone)}` : ''} · {match.orderCount} order
                          {match.orderCount === 1 ? '' : 's'} · {match.lastOrderAt ? formatRelative(match.lastOrderAt) : 'no orders'}
                          {match.status !== 'ACTIVE' ? ` · ${match.status.toLowerCase()}` : ''}
                        </span>
                        {match.defaultAddress ? (
                          <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                            {match.defaultAddress.addressLine}, {match.defaultAddress.district}
                            {match.defaultAddress.upazila ? `, ${match.defaultAddress.upazila}` : ''}
                          </span>
                        ) : (
                          <span className="mt-0.5 block text-xs text-warning-foreground">No saved address</span>
                        )}
                      </span>
                      <span className="flex shrink-0 items-center gap-1.5 pt-0.5">
                        {match.status !== 'ACTIVE' ? <Badge variant="outline">{match.status.toLowerCase()}</Badge> : null}
                        {selected ? (
                          <span className="flex items-center gap-1 text-xs font-medium text-success">
                            <CheckCircle2 className="size-3.5" /> Selected
                          </span>
                        ) : (
                          <span className="text-xs text-muted-foreground">Select</span>
                        )}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : null}
        </div>
      ) : null}

      {/* ---------- Duplicate-phone decision gate -------------------------- */}
      <Dialog open={matchOpen} onOpenChange={setMatchOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Is this an existing customer?</DialogTitle>
            <DialogDescription>
              {duplicates.length} {duplicates.length === 1 ? 'profile uses' : 'profiles use'} {formatPhone(phone)}. Choose the right one, or continue as a new
              customer — profiles are never merged automatically.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            {duplicates.map((match) => (
              <button
                key={match.id}
                type="button"
                onClick={() => {
                  onPick(match);
                  setMatchOpen(false);
                  setQuery('');
                  setMatches(null);
                }}
                className={cn(
                  'flex w-full flex-wrap items-center justify-between gap-2 rounded-md border px-2.5 py-2 text-left text-sm transition-colors',
                  match.id === customerId ? 'border-success/60 bg-success/10' : 'hover:bg-accent',
                )}
              >
                <span className="min-w-0">
                  <span className="block truncate font-medium">
                    {match.name} <span className="font-mono text-xs text-muted-foreground">{match.code}</span>
                  </span>
                  <span className="block text-xs text-muted-foreground">
                    {formatPhone(match.primaryPhone)}
                    {match.altPhone ? ` / ${formatPhone(match.altPhone)}` : ''} · {match.orderCount} orders ·{' '}
                    {match.lastOrderAt ? formatRelative(match.lastOrderAt) : 'no orders'}
                  </span>
                </span>
                <span className="flex items-center gap-1.5">
                  {match.defaultAddress ? <Badge variant="secondary">{match.defaultAddress.district}</Badge> : null}
                  <UserCheck className="size-4 text-primary" />
                </span>
              </button>
            ))}
          </div>
          <div className="flex items-center justify-between gap-2 border-t pt-2">
            <p className="text-xs text-muted-foreground">Nothing matches? The details stay as typed.</p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setMatchOpen(false);
                setDuplicates([]);
                onClearCustomer();
              }}
            >
              <UserPlus className="size-4" /> Create new customer
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* ---------- The address itself ------------------------------------- */}
      <div className="grid gap-3 sm:grid-cols-2">
        <FormField
          id="customerPhone"
          label="Customer phone"
          required
          error={errors.customerPhone}
          hint="Typing a full number and moving on checks for an existing profile."
        >
          <Input
            id="customerPhone"
            inputMode="tel"
            autoComplete="tel"
            value={phone}
            onChange={(event) => onChange('customerPhone', event.target.value)}
            onBlur={checkPhone}
            aria-describedby={errors.customerPhone ? 'customerPhone-error' : undefined}
          />
        </FormField>
        <FormField id="customerName" label="Customer name" required error={errors.customerName}>
          <Input id="customerName" autoComplete="name" value={name} onChange={(event) => onChange('customerName', event.target.value)} />
        </FormField>
        <FormField id="customerAltPhone" label="Alternate phone" error={errors.customerAltPhone}>
          <Input id="customerAltPhone" inputMode="tel" value={altPhone} onChange={(event) => onChange('customerAltPhone', event.target.value)} />
        </FormField>
        <FormField id="deliveryAddress" label="Delivery address" required error={errors.deliveryAddress}>
          <Input
            id="deliveryAddress"
            autoComplete="street-address"
            value={address}
            onChange={(event) => onChange('deliveryAddress', event.target.value)}
            placeholder="House, road, area"
          />
        </FormField>
        <FormField
          id="deliveryDistrict"
          label="District"
          required
          error={errors.deliveryDistrict}
          hint={districtMissing ? undefined : district ? `${upazilaOptions} upazilas in ${findDistrict(district)?.division ?? ''}`.trim() : 'Searchable — type to narrow the 64 districts.'}
        >
          <DistrictSelect
            id="deliveryDistrict"
            value={district}
            invalid={Boolean(errors.deliveryDistrict)}
            onChange={(value) => {
              onChange('deliveryDistrict', value);
              // A thana from the old district is never valid under the new one.
              if (value !== district) onChange('deliveryUpazila', '');
            }}
          />
        </FormField>
        <FormField
          id="deliveryUpazila"
          label="Upazila / Thana"
          optionalLabel="(optional)"
          error={errors.deliveryUpazila}
          hint={district ? undefined : 'Pick a district first.'}
        >
          <UpazilaSelect id="deliveryUpazila" district={district} value={upazila} onChange={(value) => onChange('deliveryUpazila', value)} />
        </FormField>
        <FormField id="deliveryNote" label="Delivery note" optionalLabel="(optional)" className="sm:col-span-2">
          <Input id="deliveryNote" value={note} onChange={(event) => onChange('deliveryNote', event.target.value)} placeholder="Call before delivery, landmark, etc." />
        </FormField>
      </div>

      {duplicates.length > 0 && !matchOpen && !customerId ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-warning/40 bg-warning/5 px-2 py-1.5 text-xs">
          <span className="flex items-center gap-1.5">
            <UserCheck className="size-3.5 text-warning" />
            {duplicates.length} existing {duplicates.length === 1 ? 'profile is' : 'profiles are'} on this number.
          </span>
          <Button type="button" variant="ghost" size="sm" className="h-6 px-2 text-xs" onClick={() => setMatchOpen(true)}>
            Review matches
          </Button>
        </div>
      ) : null}

      {!customerId ? (
        <label className="flex items-center gap-2 text-xs text-muted-foreground">
          <input type="checkbox" checked={saveCustomer} onChange={(event) => onSaveCustomerChange(event.target.checked)} className="size-3.5 accent-primary" />
          Save a new customer profile for these details
        </label>
      ) : (
        <p className="flex items-center gap-1 text-xs text-muted-foreground">
          {phoneLoading ? <Loader2 className="size-3 animate-spin" /> : null}
          The order keeps its own address snapshot. A new or changed address here is saved to the customer profile so the next order starts with it.
        </p>
      )}
    </div>
  );
}
