'use client';

import * as React from 'react';
import { Loader2, Search, UserCheck, UserPlus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { FormField } from '@/components/shared/form-field';
import { lookupCustomersAction } from '@/features/customers/actions';
import type { CustomerMatch } from '@/features/customers/service';
import { formatPhone } from '@/lib/validation/phone';
import { formatRelative } from '@/lib/dates';

/**
 * Customer resolution during order entry.
 *
 * Staff type the phone; matches are listed with order counts so the *right*
 * profile is chosen manually. Picking a match fills the snapshot fields. When
 * there is no match the fields stay editable and a new customer is created on
 * save (if the user keeps "save customer" enabled).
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
  const [loading, setLoading] = React.useState(false);

  const search = async () => {
    if (phone.trim().length < 3) return;
    setLoading(true);
    const result = await lookupCustomersAction({ phone: phone.trim() });
    setLoading(false);
    if (result.ok) setMatches(result.data);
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

      {matches && matches.length > 0 ? (
        <div className="space-y-1.5 rounded-lg border bg-muted/30 p-2">
          <p className="px-1 text-xs font-medium text-muted-foreground">Possible matches — choose the right profile (records are never merged)</p>
          {matches.map((match) => (
            <button
              key={match.id}
              type="button"
              onClick={() => onPick(match)}
              className="flex w-full flex-wrap items-center justify-between gap-2 rounded-md bg-background px-2 py-1.5 text-left text-sm hover:bg-accent"
            >
              <span className="min-w-0">
                <span className="block truncate font-medium">
                  {match.name} <span className="font-mono text-xs text-muted-foreground">{match.code}</span>
                </span>
                <span className="block text-xs text-muted-foreground">
                  {formatPhone(match.primaryPhone)} · {match.orderCount} orders · {match.lastOrderAt ? formatRelative(match.lastOrderAt) : 'no orders'}
                </span>
              </span>
              <span className="flex items-center gap-1.5">
                {match.defaultAddress ? <Badge variant="secondary">{match.defaultAddress.district}</Badge> : null}
                <UserCheck className="size-4 text-primary" />
              </span>
            </button>
          ))}
          <Button type="button" variant="ghost" size="sm" onClick={() => setMatches(null)}>
            Not listed — use these details
          </Button>
        </div>
      ) : matches && matches.length === 0 ? (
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
