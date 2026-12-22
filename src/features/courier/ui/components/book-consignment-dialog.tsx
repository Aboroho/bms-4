'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { AlertTriangle, Send } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { bookConsignmentAction } from '@/features/courier/server/actions';
import { can } from '@/lib/auth/authorize';

export type CourierBookingOption = { id: string; name: string };

/** Recipient details the form starts from; the courier prints them on the parcel. */
export type CourierBookingDefaults = {
  recipientName: string;
  recipientPhone: string;
  recipientAddress: string;
  codAmount: string;
};

/**
 * The one courier booking form.
 *
 * The order page offers booking from two places — the prominent next step for a
 * confirmed order and the courier card in the Customer & courier tab — and both
 * open this dialog. Keeping a single form means the same fields, the same COD
 * rule (computed from the order, never editable) and the same
 * `bookConsignmentAction` validation behind every entry point.
 *
 * The demo provider needs the consignment ID the simulator issued before a
 * parcel can be booked, because the demo courier matches parcels by it.
 */
export function BookConsignmentDialog({
  orderId,
  orderCode,
  open,
  onOpenChange,
  defaults,
  providerOptions,
}: {
  orderId: string;
  orderCode: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  defaults: CourierBookingDefaults;
  providerOptions: CourierBookingOption[];
}) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  const [provider, setProvider] = React.useState(providerOptions[0]?.id ?? 'manual');
  const [recipientName, setRecipientName] = React.useState(defaults.recipientName);
  const [recipientPhone, setRecipientPhone] = React.useState(defaults.recipientPhone);
  const [recipientAddress, setRecipientAddress] = React.useState(defaults.recipientAddress);
  const [codAmount] = React.useState(defaults.codAmount);
  const [note, setNote] = React.useState('');
  const [consignmentId, setConsignmentId] = React.useState('');

  // No configured provider means there is nothing to call; say so instead of
  // letting the submit fail after the operator has typed the whole address.
  const hasProvider = providerOptions.length > 0;
  const demoNeedsConsignmentId = provider === 'demo' && !consignmentId.trim();

  const book = (event: React.FormEvent) => {
    event.preventDefault();
    startTransition(async () => {
      const result = await bookConsignmentAction({
        orderId,
        provider,
        recipientName,
        recipientPhone,
        recipientAddress,
        codAmount,
        note,
        ...(provider === 'demo' ? { consignmentId: consignmentId.trim() } : {}),
      });
      if (result.ok) {
        toast.success(`Booked with ${result.data.provider} · ${result.data.trackingCode}`);
        onOpenChange(false);
      } else {
        toast.error(result.fieldErrors ? (Object.values(result.fieldErrors).flat()[0] ?? result.error) : result.error);
      }
      router.refresh();
    });
  };

  return (
    <ResponsiveDialog
      mobileDefaultHeight={0.70}
      open={open}
      onOpenChange={onOpenChange}
      title={`Book ${orderCode} with a courier`}
      description="Check the recipient details — the courier prints them on the parcel."
      maxWidth="sm:max-w-lg"
      contentClassName="py-0"
      footer={
        <>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>
            Cancel
          </Button>
          <Button
            type="submit"
            form="courier-book-form"
            loading={pending}
            disabled={pending || !hasProvider || demoNeedsConsignmentId}
          >
            <Send className="size-4" /> Book parcel
          </Button>
        </>
      }
    >
      <form id="courier-book-form" onSubmit={book} className="grid gap-3 py-4 sm:grid-cols-2">
        <div className="space-y-1.5 sm:col-span-2">
          <Label>Courier</Label>
          {hasProvider ? (
            <div className="flex flex-wrap gap-2">
              {providerOptions.map((option) => (
                <Button
                  key={option.id}
                  type="button"
                  size="sm"
                  variant={provider === option.id ? 'default' : 'outline'}
                  onClick={() => setProvider(option.id)}
                >
                  {option.name}
                </Button>
              ))}
            </div>
          ) : (
            <p role="alert" className="flex items-start gap-2 rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-xs">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-warning" aria-hidden />
              <span>No courier account is configured for booking. An administrator must enable a provider in Courier settings first.</span>
            </p>
          )}
        </div>
        {provider === 'demo' ? (
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="demo-consignment-id">Courier consignment ID</Label>
            <Input
              id="demo-consignment-id"
              value={consignmentId}
              onChange={(event) => setConsignmentId(event.target.value)}
              placeholder="Enter the ID provided by the courier"
              maxLength={80}
              autoComplete="off"
              required
            />
          </div>
        ) : null}
        <div className="space-y-1.5">
          <Label htmlFor="recipient-name">Recipient</Label>
          <Input id="recipient-name" value={recipientName} onChange={(event) => setRecipientName(event.target.value)} required />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="recipient-phone">Phone</Label>
          <Input id="recipient-phone" value={recipientPhone} onChange={(event) => setRecipientPhone(event.target.value)} required />
        </div>
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor="recipient-address">Delivery address</Label>
          <Textarea
            id="recipient-address"
            value={recipientAddress}
            onChange={(event) => setRecipientAddress(event.target.value)}
            rows={2}
            required
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="cod">Cash on delivery</Label>
          {/*
            Read-only on purpose. The courier is instructed to collect a figure
            the business computed from the order — an editable box here is just a
            way to hand over a parcel with the wrong amount printed on it. Any
            advance already taken is excluded.
          */}
          <Input id="cod" value={codAmount} readOnly disabled className="tabular-nums" />
          <p className="text-xs text-muted-foreground">Calculated from the order, less any advance already paid.</p>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="courier-note">Courier note (optional)</Label>
          <Input id="courier-note" value={note} onChange={(event) => setNote(event.target.value)} maxLength={500} />
        </div>
      </form>
    </ResponsiveDialog>
  );
}
