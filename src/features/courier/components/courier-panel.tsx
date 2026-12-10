'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { CopyButton } from '@/components/shared/copy-button';
import { Ban, BookOpen, Link2, Play, RefreshCw, Send, Truck, ExternalLink } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { StatusBadge } from '@/components/shared/status-badge';
import {
  bookConsignmentAction,
  cancelConsignmentAction,
  recordManualConsignmentAction,
  simulateDemoTickAction,
  syncCourierStatusAction,
} from '@/features/courier/actions';
import { formatMoney } from '@/lib/money';
import { formatDateTime } from '@/lib/dates';

type Option = { id: string; name: string };

/**
 * Courier card on the order detail page.
 *
 * Booking, cancelling and syncing all live here, and each one states what it will
 * do to the order. The courier dimension is separate from the internal one, so
 * nothing on this card moves the order through dispatch or delivery.
 */
export function CourierPanel({
  orderId,
  orderCode,
  orderConfirmed,
  courierStatus,
  internalStatus,
  consignment,
  defaults,
  providerOptions,
  demoAllowed,
  canBook,
  canSync,
}: {
  orderId: string;
  orderCode: string;
  orderConfirmed: boolean;
  courierStatus: string;
  internalStatus: string;
  consignment: {
    provider: string;
    providerName: string;
    trackingCode: string | null;
    consignmentId: string | null;
    trackingUrl: string | null;
    status: string;
    cancelledAt: string | null;
    submittedAt: string;
    note: string | null;
    codAmount: string;
  } | null;
  defaults: { recipientName: string; recipientPhone: string; recipientAddress: string; codAmount: string };
  providerOptions: Option[];
  demoAllowed: boolean;
  canBook: boolean;
  canSync: boolean;
}) {
  const router = useRouter();
  const [dialog, setDialog] = React.useState<'book' | 'manual' | 'cancel' | null>(null);
  const [pending, startTransition] = React.useTransition();
  const [provider, setProvider] = React.useState(providerOptions[0]?.id ?? 'manual');
  const [recipientName, setRecipientName] = React.useState(defaults.recipientName);
  const [recipientPhone, setRecipientPhone] = React.useState(defaults.recipientPhone);
  const [recipientAddress, setRecipientAddress] = React.useState(defaults.recipientAddress);
  const [codAmount] = React.useState(defaults.codAmount);
  const [note, setNote] = React.useState('');
  const [trackingCode, setTrackingCode] = React.useState('');
  const [consignmentId, setConsignmentId] = React.useState('');
  const [reason, setReason] = React.useState('');

  const act = (task: () => Promise<void>) => {
    startTransition(async () => {
      await task();
      router.refresh();
    });
  };

  const book = (event: React.FormEvent) => {
    event.preventDefault();
    act(async () => {
      const result = await bookConsignmentAction({ orderId, provider, recipientName, recipientPhone, recipientAddress, codAmount, note });
      if (result.ok) {
        toast.success(`Booked with ${result.data.provider} · ${result.data.trackingCode}`);
        setDialog(null);
      } else {
        toast.error(result.fieldErrors ? (Object.values(result.fieldErrors).flat()[0] ?? result.error) : result.error);
      }
    });
  };

  const recordManual = (event: React.FormEvent) => {
    event.preventDefault();
    act(async () => {
      const result = await recordManualConsignmentAction({ orderId, trackingCode, consignmentId, note });
      if (result.ok) {
        toast.success('Tracking code recorded.');
        setDialog(null);
      } else {
        toast.error(result.fieldErrors ? (Object.values(result.fieldErrors).flat()[0] ?? result.error) : result.error);
      }
    });
  };

  const cancel = (event: React.FormEvent) => {
    event.preventDefault();
    if (reason.trim().length < 5) {
      toast.error('Give a reason of at least 5 characters.');
      return;
    }
    act(async () => {
      const result = await cancelConsignmentAction({ orderId, reason });
      if (result.ok) {
        toast.success('Consignment cancelled.');
        setDialog(null);
        setReason('');
      } else {
        toast.error(result.error);
      }
    });
  };

  const sync = () => {
    act(async () => {
      const result = await syncCourierStatusAction({ orderId });
      if (result.ok) {
        toast.success(
          result.data.needsSync ? (result.data.note ?? 'Courier reports a conflicting status.') : `Courier status: ${result.data.status}`,
        );
      } else {
        toast.error(result.error);
      }
    });
  };

  const demoTick = () => {
    act(async () => {
      const result = await simulateDemoTickAction({ orderId });
      if (result.ok) toast.success(result.data.applied ?? `Demo status: ${result.data.status}`);
      else toast.error(result.error);
    });
  };

  const isDemo = consignment?.provider === 'demo';
  const finished = ['DELIVERED', 'RETURNED', 'PARTIAL_DELIVERED'].includes(courierStatus);
  const canBookNow = canBook && !consignment && orderConfirmed;
  /** The order has physically gone to a courier, with or without a consignment row. */
  const sentToCourier =
    Boolean(consignment) ||
    ['BOOKED', 'PICKED_UP', 'IN_TRANSIT', 'OUT_FOR_DELIVERY', 'PARTIALLY_DELIVERED', 'DELIVERED'].includes(courierStatus);

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base">
          <Truck className="size-4" /> Courier
          <StatusBadge status={courierStatus} />
        </CardTitle>
        <CardDescription>
          {consignment
            ? `${consignment.providerName} · booked ${formatDateTime(consignment.submittedAt)}`
            : orderConfirmed
              ? 'No parcel booked yet. The order keeps its stock reservation until it is dispatched.'
              : 'Confirm the order first — a courier will not accept an unconfirmed order.'}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {consignment ? (
          <div className="space-y-1.5 rounded-lg border bg-muted/20 p-2.5 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-xs text-muted-foreground">Tracking code</p>
                <p className="flex items-center gap-1 font-mono text-sm font-medium">
                  {consignment.trackingCode ?? 'Awaiting the courier'}
                  <CopyButton value={consignment.trackingCode} label="Tracking code" />
                </p>
              </div>
              <div className="text-right">
                <p className="text-xs text-muted-foreground">COD</p>
                <p className="tabular-nums">{formatMoney(consignment.codAmount)}</p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <Badge variant={isDemo ? 'info' : 'outline'}>{consignment.providerName}</Badge>
              <span>courier status: {consignment.status.replaceAll('_', ' ')}</span>
              {consignment.cancelledAt ? <Badge variant="destructive">cancelled {formatDateTime(consignment.cancelledAt)}</Badge> : null}
              {consignment.trackingUrl ? (
                <a href={consignment.trackingUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 underline">
                  tracking <ExternalLink className="size-3" />
                </a>
              ) : null}
            </div>
            {consignment.note ? <p className="text-xs">{consignment.note}</p> : null}
          </div>
        ) : null}

        <div className="flex flex-wrap gap-2">
          {canBookNow ? (
            <Button size="sm" onClick={() => setDialog('book')} disabled={pending}>
              <Send className="size-3.5" /> Book with courier
            </Button>
          ) : null}

          {/*
            The tracking code is the courier's to give, not ours to invent. This is
            only for the case where a parcel was booked outside the system (a walk-in
            counter drop, a phone booking): the order has a consignment, the courier
            has since issued the code, so there is one gap to fill.
          */}
          {/*
            Only offered when there is a gap to fill: something is already with a
            courier but this order has no code for it. That is either a courier the
            app cannot call, or a booking made elsewhere.
          */}
          {canBook && !consignment && sentToCourier ? (
            <Button size="sm" variant="outline" onClick={() => setDialog('manual')} disabled={pending}>
              <Link2 className="size-3.5" /> Add tracking code
            </Button>
          ) : null}
          {canBook && consignment && !consignment.trackingCode && !consignment.cancelledAt ? (
            <Button size="sm" variant="outline" onClick={() => setDialog('manual')} disabled={pending}>
              <Link2 className="size-3.5" /> Add missing tracking code
            </Button>
          ) : null}

          {consignment && canSync && !consignment.cancelledAt && consignment.provider !== 'manual' && !finished ? (
            <Button size="sm" variant="outline" onClick={sync} disabled={pending}>
              <RefreshCw className="size-3.5" /> Sync status
            </Button>
          ) : null}

          {isDemo && demoAllowed && !finished && !consignment?.cancelledAt ? (
            <Button size="sm" variant="secondary" onClick={demoTick} disabled={pending}>
              <Play className="size-3.5" /> Simulate next event
            </Button>
          ) : null}

          {consignment && canBook && !consignment.cancelledAt && !finished && courierStatus !== 'NOT_BOOKED' ? (
            <Button size="sm" variant="destructive-outline" onClick={() => setDialog('cancel')} disabled={pending}>
              <Ban className="size-3.5" /> Cancel parcel
            </Button>
          ) : null}

          {!consignment && canBook && !orderConfirmed ? (
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <BookOpen className="size-3.5" /> Move the order to Confirmed in the status menu above.
            </p>
          ) : null}
        </div>

        <p className="text-[11px] text-muted-foreground">
          The courier status is its own dimension. Booking a parcel does not dispatch the order, and a courier “delivered” event never
          settles payment.
          {internalStatus !== 'DISPATCHED' && consignment ? ' Remember to dispatch it when the goods physically leave.' : ''}
        </p>
      </CardContent>

      {/* Book with a provider */}
      <Dialog
        open={dialog === 'book'}
        onOpenChange={(open) => {
          if (!open) setDialog(null);
        }}
      >
        <DialogContent className="sm:max-w-lg">
          <form onSubmit={book}>
            <DialogHeader>
              <DialogTitle>Book {orderCode} with a courier</DialogTitle>
              <DialogDescription>Check the recipient details — the courier prints them on the parcel.</DialogDescription>
            </DialogHeader>
            <div className="grid gap-3 py-4 sm:grid-cols-2">
              <div className="space-y-1.5 sm:col-span-2">
                <Label>Courier</Label>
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
              </div>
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
                  Read-only on purpose. The courier is instructed to collect a
                  figure the business computed from the order — an editable box
                  here is just a way to hand over a parcel with the wrong amount
                  printed on it. Any advance already taken is excluded.
                */}
                <Input id="cod" value={codAmount} readOnly disabled className="tabular-nums" />
                <p className="text-[11px] text-muted-foreground">Calculated from the order, less any advance already paid.</p>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="courier-note">Courier note (optional)</Label>
                <Input id="courier-note" value={note} onChange={(event) => setNote(event.target.value)} maxLength={500} />
              </div>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setDialog(null)} disabled={pending}>
                Cancel
              </Button>
              <Button type="submit" loading={pending}>
                <Send className="size-4" /> Book parcel
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Manual tracking code */}
      <Dialog
        open={dialog === 'manual'}
        onOpenChange={(open) => {
          if (!open) setDialog(null);
        }}
      >
        <DialogContent className="sm:max-w-md">
          <form onSubmit={recordManual}>
            <DialogHeader>
              <DialogTitle>Add the courier&apos;s tracking code</DialogTitle>
              <DialogDescription>
                The parcel is booked — this fills in the code the courier issued so the order can be tracked here.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-3 py-4">
              <div className="space-y-1.5">
                <Label htmlFor="tracking-code">Tracking code</Label>
                <Input
                  id="tracking-code"
                  value={trackingCode}
                  onChange={(event) => setTrackingCode(event.target.value)}
                  required
                  maxLength={80}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="consignment-id">Courier consignment id (optional)</Label>
                <Input
                  id="consignment-id"
                  value={consignmentId}
                  onChange={(event) => setConsignmentId(event.target.value)}
                  maxLength={80}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="manual-note">Note (optional)</Label>
                <Input id="manual-note" value={note} onChange={(event) => setNote(event.target.value)} maxLength={500} />
              </div>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setDialog(null)} disabled={pending}>
                Cancel
              </Button>
              <Button type="submit" loading={pending}>
                Save tracking
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Cancel */}
      <Dialog
        open={dialog === 'cancel'}
        onOpenChange={(open) => {
          if (!open) setDialog(null);
        }}
      >
        <DialogContent className="sm:max-w-md">
          <form onSubmit={cancel}>
            <DialogHeader>
              <DialogTitle>Cancel the parcel?</DialogTitle>
              <DialogDescription>
                This calls the courier and moves the courier dimension to cancelled. The order itself is unchanged — cancel the order
                separately if it should not ship.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-1.5 py-4">
              <Label htmlFor="cancel-reason">
                Reason <span className="text-destructive">*</span>
              </Label>
              <Textarea
                id="cancel-reason"
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                rows={3}
                maxLength={500}
                required
              />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setDialog(null)} disabled={pending}>
                Keep parcel
              </Button>
              <Button type="submit" variant="destructive" loading={pending}>
                Cancel parcel
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
