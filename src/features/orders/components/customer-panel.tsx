'use client';

import * as React from 'react';
import { Loader2, Search, UserCheck, UserPlus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { FormField } from '@/components/shared/form-field';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { lookupCustomersAction } from '@/features/customers/actions';
import type { CustomerMatch } from '@/features/customers/service';
import { formatPhone } from '@/lib/validation/phone';
import { formatRelative } from '@/lib/dates';

/**
 * Customer resolution during order entry.
 *
 * Staff type the phone; then a modal shows every existing profile on that
 * number with its order history so the right person is chosen by hand. The
 * dialog is a decision gate, not an auto-link: phones are not unique, so
 * silently attaching the newest match would put one customer's orders under
 * another's name (spec 6.2). "Create new customer" is always one click away.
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
  onClearCustomer,
  saveCustomer,
  onSaveCustomerChange,
}: {
  name: string;
  phone: string;
  altPhone: string;
  address: string;
  district: string;
  upazila: string;
  note: string;
  errors: { customerName?: string; customerPhone?: string; customerAltPhone?: string; deliveryAddress?: string; deliveryDistrict?: string };
  onChange: (field: 'customerName' | 'customerPhone' | 'customerAltPhone' | 'deliveryAddress' | 'deliveryDistrict' | 'deliveryUpazila' | 'deliveryNote', value: string) => void;
  onPick: (customer: CustomerMatch) => void;
  customerId: string | null;
  onClearCustomer: () => void;
  saveCustomer: boolean;
  onSaveCustomerChange: (value: boolean) => void;
}) {
  const [matches, setMatches] = React.useState<CustomerMatch[] | null>(null);
  const [matchOpen, setMatchOpen] = React.useState(false);
  const [loading, setLoading] = React.useState(false);

  const search = async () => {
    if (phone.trim().length < 3) return;
    setLoading(true);
    const result = await lookupCustomersAction({ phone: phone.trim() });
    setLoading(false);
    if (!result.ok) return;
    setMatches(result.data);
    // Only interrupt with the modal when there is a real choice to make and
    // nobody has been linked yet.
    setMatchOpen(result.data.length > 0 && !customerId);
  };

  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-[1fr_auto]">
        <FormField id="customerPhone" label="Customer phone" required error={errors.customerPhone} hint="Typing a phone and searching finds existing customers.">
          <Input id="customerPhone" inputMode="tel" value={phone} onChange={(event) => onChange('customerPhone', event.target.value)} onBlur={search} />
        </FormField>
        <div className="flex items-end">
          <Button type="button" variant="outline" onClick={search} loading={loading} aria-label="Find customer by phone">
            {!loading ? <Search className="size-4" /> : null} Find
          </Button>
        </div>
      </div>

      <Dialog open={matchOpen} onOpenChange={setMatchOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Is this an existing customer?</DialogTitle>
            <DialogDescription>
              {matches?.length ?? 0} {(matches?.length ?? 0) === 1 ? 'profile uses' : 'profiles use'} {formatPhone(phone)}. Choose the right one, or
              continue as a new customer — profiles are never merged automatically.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            {matches?.map((match) => (
              <button
                key={match.id}
                type="button"
                onClick={() => {
                  onPick(match);
                  setMatchOpen(false);
                }}
                className="flex w-full flex-wrap items-center justify-between gap-2 rounded-md border px-2.5 py-2 text-left text-sm hover:bg-accent"
              >
                <span className="min-w-0">
                  <span className="block truncate font-medium">
                    {match.name} <span className="font-mono text-xs text-muted-foreground">{match.code}</span>
                  </span>
                  <span className="block text-xs text-muted-foreground">
                    {formatPhone(match.primaryPhone)}
                    {match.altPhone ? ` / ${formatPhone(match.altPhone)}` : ''} · {match.orderCount} orders ·{' '}
                    {match.lastOrderAt ? formatRelative(match.lastOrderAt) : 'no orders'}
                    {match.status !== 'ACTIVE' ? ` · ${match.status.toLowerCase()}` : ''}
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
                setMatches(null);
                onClearCustomer();
              }}
            >
              <UserPlus className="size-4" /> Create new customer
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {matches && matches.length > 0 && !matchOpen ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-warning/40 bg-warning/5 px-2 py-1.5 text-xs">
          <span className="flex items-center gap-1.5">
            <UserCheck className="size-3.5 text-warning" />
            {customerId ? 'Linked to an existing profile.' : `${matches.length} existing ${matches.length === 1 ? 'profile' : 'profiles'} on this number.`}
          </span>
          <Button type="button" variant="ghost" size="sm" className="h-6 px-2 text-xs" onClick={() => setMatchOpen(true)}>
            Review matches
          </Button>
        </div>
      ) : null}

      {matches && matches.length === 0 ? (
        <p className="rounded-md bg-muted/40 p-2 text-xs text-muted-foreground">
          <UserPlus className="mr-1 inline size-3.5" /> No existing customer for this phone. A new profile will be created when you save (unless you
          untick the box below).
        </p>
      ) : null}

      {customerId ? (
        <div className="flex items-center justify-between rounded-md border bg-success/5 px-2 py-1.5 text-xs">
          <span className="flex items-center gap-1.5 text-success">
            <UserCheck className="size-3.5" /> Linked to an existing customer profile
          </span>
          <Button type="button" variant="ghost" size="sm" className="h-6 px-2 text-xs" onClick={onClearCustomer}>
            Unlink
          </Button>
        </div>
      ) : null}

      <div className="grid gap-3 sm:grid-cols-2">
        <FormField id="customerName" label="Customer name" required error={errors.customerName}>
          <Input id="customerName" value={name} onChange={(event) => onChange('customerName', event.target.value)} />
        </FormField>
        <FormField id="customerAltPhone" label="Alternate phone" error={errors.customerAltPhone}>
          <Input id="customerAltPhone" inputMode="tel" value={altPhone} onChange={(event) => onChange('customerAltPhone', event.target.value)} />
        </FormField>
        <FormField id="deliveryAddress" label="Delivery address" required className="sm:col-span-2" error={errors.deliveryAddress}>
          <Input id="deliveryAddress" value={address} onChange={(event) => onChange('deliveryAddress', event.target.value)} placeholder="House, road, area" />
        </FormField>
        <FormField id="deliveryDistrict" label="District" required error={errors.deliveryDistrict}>
          <Input id="deliveryDistrict" value={district} onChange={(event) => onChange('deliveryDistrict', event.target.value)} />
        </FormField>
        <FormField id="deliveryUpazila" label="Upazila / Thana">
          <Input id="deliveryUpazila" value={upazila} onChange={(event) => onChange('deliveryUpazila', event.target.value)} />
        </FormField>
        <FormField id="deliveryNote" label="Delivery note" className="sm:col-span-2">
          <Input id="deliveryNote" value={note} onChange={(event) => onChange('deliveryNote', event.target.value)} placeholder="Call before delivery, landmark, etc." />
        </FormField>
      </div>

      {!customerId ? (
        <label className="flex items-center gap-2 text-xs text-muted-foreground">
          <input type="checkbox" checked={saveCustomer} onChange={(event) => onSaveCustomerChange(event.target.checked)} className="size-3.5 accent-primary" />
          Save a new customer profile for these details
        </label>
      ) : (
        <p className="flex items-center gap-1 text-xs text-muted-foreground">
          {loading ? <Loader2 className="size-3 animate-spin" /> : null}
          The order keeps its own address snapshot; the customer profile is not changed by editing this form.
        </p>
      )}
    </div>
  );
}
