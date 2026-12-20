'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { CopyButton } from '@/components/shared/copy-button';
import { AlertTriangle, Ban, BookOpen, Link2, PackageCheck, Play, RefreshCw, Send, Truck, ExternalLink } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { StatusBadge } from '@/components/shared/status-badge';
import { markOrderDispatchedAction } from '@/features/orders/actions';
import {
  bookConsignmentAction,
  cancelConsignmentAction,
  resumeBookedOrderAction,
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
  status,
  consignment,
  defaults,
  providerOptions,
  demoAllowed,
  canBook,
  canDispatch,
  canSync,
}: {
  orderId: string;
  orderCode: string;
  orderConfirmed: boolean;
  courierStatus: string;
  status: string;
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
    trackingMessage: string | null;
    webhookUpdatedAt: string | null;
    codAmount: string;
  } | null;
  defaults: { recipientName: string; recipientPhone: string; recipientAddress: string; codAmount: string };
  providerOptions: Option[];
  demoAllowed: boolean;
  canBook: boolean;
  /** May record the physical handover (`orders.mark_dispatched`). */
  canDispatch: boolean;
  canSync: boolean;
}) {
  const router = useRouter();
  const [dialog, setDialog] = React.useState<'book' | 'manual' | 'cancel' | 'dispatch' | null>(null);
  const [dispatchRackOutConfirmed, setDispatchRackOutConfirmed] = React.useState(false);
  const [pending, startTransition] = React.useTransition();
  const [provider, setProvider] = React.useState(providerOptions[0]?.id ?? 'manual');
  const [recipientName, setRecipientName] = React.useState(defaults.recipientName);
  const [recipientPhone, setRecipientPhone] = React.useState(defaults.recipientPhone);
  const [recipientAddress, setRecipientAddress] = React.useState(defaults.recipientAddress);
  const [codAmount] = React.useState(defaults.codAmount);
  const [note, setNote] = React.useState('');
  const [trackingCode, setTrackingCode] = React.useState('');
  const [consignmentId, setConsignmentId] = React.useState('');
  const [manualReason, setManualReason] = React.useState('');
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
        setDialog(null);
      } else {
        toast.error(result.fieldErrors ? (Object.values(result.fieldErrors).flat()[0] ?? result.error) : result.error);
      }
    });
  };

  const recordManual = (event: React.FormEvent) => {
    event.preventDefault();
    act(async () => {
      const result = await recordManualConsignmentAction({ orderId, trackingCode, consignmentId, note, reason: manualReason.trim() });
      if (result.ok) {
        toast.success('Tracking code recorded.');
        setDialog(null);
        setManualReason('');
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
  const finished = ['DELIVERED', 'RETURNED', 'PARTIAL_DELIVERED', 'CANCELLED'].includes(courierStatus);
  const canBookNow = canBook && !consignment && orderConfirmed && courierStatus === 'NOT_BOOKED';
  /** The order has physically gone to a courier, with or without a consignment row. */
  const sentToCourier =
    Boolean(consignment) ||
    ['BOOKED', 'PICKED_UP', 'IN_TRANSIT', 'OUT_FOR_DELIVERY', 'PARTIALLY_DELIVERED', 'DELIVERED'].includes(courierStatus);
  // Dispatch needs a live booking and cannot be repeated. Packaged orders have
  // already been physically removed from racks, but their ledger movement is
  // posted at this courier handoff without queuing a second rack-out.
  const showDispatch = canDispatch && (status === 'READY_TO_DISPATCH' || status === 'PACKAGED') && Boolean(consignment) && !consignment?.cancelledAt && courierStatus !== 'CANCELLED';
  /*
   * §3.2: a booked order that was paused (On hold) or short-shipped (Pre-order)
   * goes back to Ready to dispatch from here, once its stock is available again.
   */
  const showResume = canBook && (status === 'ON_HOLD' || status === 'PRE_ORDER') && Boolean(consignment) && !consignment?.cancelledAt;

  const resumeOrder = () => {
    startTransition(async () => {
      const result = await resumeBookedOrderAction({ orderId });
      if (result.ok) {
        toast.success('Order resumed to Ready to dispatch.');
        router.refresh();
      } else {
        toast.error(result.error);
      }
    });
  };

  const dispatchOrder = () => {
    if (status === 'READY_TO_DISPATCH' && !dispatchRackOutConfirmed) {
      toast.error('Acknowledge the pending rack-out warning before dispatching this order.');
      return;
    }
    startTransition(async () => {
      const result = await markOrderDispatchedAction({
        orderId,
        note: null,
        confirmRackOutWarning: status === 'READY_TO_DISPATCH' && dispatchRackOutConfirmed,
      });
      if (result.ok) {
        toast.success(status === 'PACKAGED'
          ? 'Courier handoff recorded. Ready Parcel already removed the units from racks; Booked stock now moves to Outgoing transit.'
          : 'Parcel dispatched. Booked stock moved to Outgoing transit; pending rack-out work remains to be completed.');
        setDialog(null);
        setDispatchRackOutConfirmed(false);
        router.refresh();
      } else {
        toast.error(result.error);
      }
    });
  };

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
                <p className="text-xs text-muted-foreground">COD due</p>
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
            {consignment.note ? <p className="text-xs">Booking note: {consignment.note}</p> : null}
            {consignment.trackingMessage ? <p className="text-xs">Tracking message: {consignment.trackingMessage}</p> : null}
            {consignment.webhookUpdatedAt ? <p className="text-[10px] text-muted-foreground">Courier update {formatDateTime(consignment.webhookUpdatedAt)}</p> : null}
          </div>
        ) : null}

        <div className="flex flex-wrap gap-2">
          {canBookNow ? (
            <Button size="sm" onClick={() => setDialog('book')} disabled={pending}>
              <Send className="size-3.5" /> Send to Courier
            </Button>
          ) : null}

          {/*
            Dispatch is the physical handover and an order-level fact: the parcel
            leaves once. Ready-to-dispatch requires acknowledgement that rack-out
            is still pending; Packaged has already been physically racked out.
          */}
          {showDispatch ? (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                setDispatchRackOutConfirmed(false);
                setDialog('dispatch');
              }}
              disabled={pending}
            >
              <PackageCheck className="size-3.5" /> Mark dispatched
            </Button>
          ) : null}

          {/* A paused, already-booked order goes straight back to Ready to dispatch. */}
          {showResume ? (
            <Button size="sm" variant="secondary" onClick={resumeOrder} disabled={pending}>
              <PackageCheck className="size-3.5" /> Resume to ready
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

          {consignment && canBook && status !== 'PACKAGED' && !consignment.cancelledAt && !finished && courierStatus !== 'NOT_BOOKED' ? (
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
          {status === 'PACKAGED'
            ? ' Ready Parcel physically removed the units from racks; dispatch will now move Booked stock to Outgoing transit.'
            : showDispatch
              ? ' Booking is done — mark the order dispatched when the goods physically leave.'
              : ''}
        </p>
      </CardContent>

      {/* Book with a provider */}
      <ResponsiveDialog mobileDefaultHeight={0.70}
        open={dialog === 'book'}
        onOpenChange={(open) => {
          if (!open) setDialog(null);
        }}
        title={`Book ${orderCode} with a courier`}
        description="Check the recipient details — the courier prints them on the parcel."
        maxWidth="sm:max-w-lg"
        contentClassName="py-0"
        footer={
          <>
            <Button type="button" variant="outline" onClick={() => setDialog(null)} disabled={pending}>
              Cancel
            </Button>
            <Button type="submit" form="courier-book-form" loading={pending} disabled={pending || (provider === 'demo' && !consignmentId.trim())}>
              <Send className="size-4" /> Book parcel
            </Button>
          </>
        }
      >
        <form id="courier-book-form" onSubmit={book} className="grid gap-3 py-4 sm:grid-cols-2">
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
        </form>
      </ResponsiveDialog>

      {/* Physical courier handoff */}
      <ResponsiveDialog mobileDefaultHeight={0.55}
        open={dialog === 'dispatch'}
        onOpenChange={(open) => {
          if (!open) {
            setDialog(null);
            setDispatchRackOutConfirmed(false);
          }
        }}
        title={`Mark ${orderCode} dispatched?`}
        description={status === 'PACKAGED'
          ? 'Ready Parcel has already removed these units from their racks. This handoff posts Booked → Outgoing transit without a second rack deduction.'
          : 'This handoff posts Booked → Outgoing transit. The physical rack quantities will stay unchanged until pending rack-out work is completed.'}
        maxWidth="sm:max-w-md"
        footer={
          <>
            <Button type="button" variant="outline" onClick={() => setDialog(null)} disabled={pending}>Cancel</Button>
            <Button
              type="button"
              onClick={dispatchOrder}
              loading={pending}
              disabled={pending || (status === 'READY_TO_DISPATCH' && !dispatchRackOutConfirmed)}
            >
              Confirm dispatch
            </Button>
          </>
        }
      >
        <div className="space-y-3 text-sm">
          {status === 'READY_TO_DISPATCH' ? (
            <div role="alert" className="space-y-2 rounded-lg border border-warning/40 bg-warning/10 p-3">
              <p className="flex items-center gap-2 font-semibold"><AlertTriangle className="size-4 shrink-0" /> Ready-to-dispatch creates pending rack-out work.</p>
              <p className="text-xs text-muted-foreground">This does not deduct rack quantities. Remove the units later from Pending Rack Assign → Rack out.</p>
              <label className="flex min-h-10 cursor-pointer items-center gap-2 text-xs font-medium">
                <input
                  type="checkbox"
                  checked={dispatchRackOutConfirmed}
                  onChange={(event) => setDispatchRackOutConfirmed(event.target.checked)}
                  className="size-4 accent-primary"
                />
                I acknowledge the pending rack-out work and want to dispatch this order.
              </label>
            </div>
          ) : (
            <p className="rounded-lg border bg-muted/30 p-3 text-xs text-muted-foreground">
              Rack quantities were already reduced when this parcel was packaged. This action posts the inventory ledger movement and will not create duplicate rack-out work.
            </p>
          )}
          <p className="text-xs text-muted-foreground">Courier delivery outcomes still need to be recorded after the handoff.</p>
        </div>
      </ResponsiveDialog>

      {/* Manual tracking code */}
      <ResponsiveDialog mobileDefaultHeight={0.68}
        open={dialog === 'manual'}
        onOpenChange={(open) => {
          if (!open) setDialog(null);
        }}
        title="Add the courier's tracking code"
        description="The parcel is booked — this fills in the code the courier issued so the order can be tracked here."
        maxWidth="sm:max-w-md"
        contentClassName="py-0"
        footer={
          <>
            <Button type="button" variant="outline" onClick={() => setDialog(null)} disabled={pending}>
              Cancel
            </Button>
            <Button type="submit" form="courier-manual-form" loading={pending} disabled={manualReason.trim().length < 5}>
              Save tracking
            </Button>
          </>
        }
      >
        <form id="courier-manual-form" onSubmit={recordManual} className="space-y-3 py-4">
          <div className="space-y-1.5">
            <Label htmlFor="tracking-code">Tracking code</Label>
            <Input id="tracking-code" value={trackingCode} onChange={(event) => setTrackingCode(event.target.value)} required maxLength={80} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="consignment-id">Courier consignment id (optional)</Label>
            <Input id="consignment-id" value={consignmentId} onChange={(event) => setConsignmentId(event.target.value)} maxLength={80} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="manual-note">Courier note (optional)</Label>
            <Input id="manual-note" value={note} onChange={(event) => setNote(event.target.value)} maxLength={500} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="manual-reason">Reason for recording this booking</Label>
            <Textarea id="manual-reason" value={manualReason} onChange={(event) => setManualReason(event.target.value)} rows={3} maxLength={500} required />
          </div>
        </form>
      </ResponsiveDialog>

      {/* Cancel */}
      <ResponsiveDialog mobileDefaultHeight={0.55}
        open={dialog === 'cancel'}
        onOpenChange={(open) => {
          if (!open) setDialog(null);
        }}
        title="Cancel the parcel?"
        description="This calls the courier and moves the courier dimension to cancelled. The order itself is unchanged — cancel the order separately if it should not ship."
        maxWidth="sm:max-w-md"
        contentClassName="py-0"
        footer={
          <>
            <Button type="button" variant="outline" onClick={() => setDialog(null)} disabled={pending}>
              Keep parcel
            </Button>
            <Button type="submit" form="courier-cancel-form" variant="destructive" loading={pending}>
              Cancel parcel
            </Button>
          </>
        }
      >
        <form id="courier-cancel-form" onSubmit={cancel} className="space-y-1.5 py-4">
          <Label htmlFor="cancel-reason">
            Reason <span className="text-destructive">*</span>
          </Label>
          <Textarea id="cancel-reason" value={reason} onChange={(event) => setReason(event.target.value)} rows={3} maxLength={500} required />
        </form>
      </ResponsiveDialog>
    </Card>
  );
}
