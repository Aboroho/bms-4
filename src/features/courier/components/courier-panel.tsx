'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { CopyButton } from '@/components/shared/copy-button';
import { Ban, BookOpen, Link2, Play, RefreshCw, Send, Truck, ExternalLink } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { StatusBadge } from '@/components/shared/status-badge';
import {
  bookConsignmentAction,
  cancelConsignmentAction,
  recordManualConsignmentAction,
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
      const result = await bookConsignmentAction({ orderId, note });
      if (result.ok) {
        toast.success(
          result.data.trackingCode
            ? `Booked · ${result.data.trackingCode}`
            : 'Booked. The courier will return a tracking code.',
        );
        setDialog(null);
      } else {
        toast.error(result.fieldErrors ? (Object.values(result.fieldErrors).flat()[0] ?? result.error) : result.error);
      }
    });
  };

  const recordManual = (event: React.FormEvent) => {
    event.preventDefault();
    act(async () => {
      const result = await recordManualConsignmentAction({
        orderId,
        trackingCode,
        consignmentId: consignmentId || undefined,
        note,
        reason: manualReason.trim(),
      });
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
        toast.success(`Courier status: ${result.data.courierStatus.replaceAll('_', ' ')}`);
      } else {
        toast.error(result.error);
      }
    });
  };

  const isDemo = consignment?.provider === 'demo';
  const finished = ['DELIVERED', 'RETURNED', 'PARTIAL_DELIVERED'].includes(courierStatus);
  const canBookNow = canBook && !consignment && orderConfirmed && courierStatus === 'NOT_BOOKED';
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
              <Send className="size-3.5" /> Send to Courier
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
      <ResponsiveDialog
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
            <Button type="submit" form="courier-book-form" loading={pending}>
              <Send className="size-4" /> Book parcel
            </Button>
          </>
        }
      >
        <form id="courier-book-form" onSubmit={book} className="space-y-3 py-4">
          {/*
            The parcel is described from the order itself. Letting staff retype
            the recipient here is how a parcel gets handed to a courier with a
            different phone number than the customer gave, so every field below
            is a statement of what will be sent, not an input.
          */}
          <dl className="grid gap-3 rounded-lg border bg-muted/20 p-3 text-sm sm:grid-cols-2">
            <div>
              <dt className="text-xs text-muted-foreground">Recipient</dt>
              <dd className="font-medium">{defaults.recipientName || '—'}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Phone</dt>
              <dd className="font-medium tabular-nums">{defaults.recipientPhone || '—'}</dd>
            </div>
            <div className="sm:col-span-2">
              <dt className="text-xs text-muted-foreground">Delivery address</dt>
              <dd className="whitespace-pre-line">{defaults.recipientAddress || '—'}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Cash on delivery</dt>
              <dd className="font-medium tabular-nums">{formatMoney(defaults.codAmount)}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Courier</dt>
              <dd className="font-medium">
                {providerOptions.map((option) => option.name).join(' / ') || 'Steadfast'}
              </dd>
            </div>
          </dl>
          <div className="space-y-1.5">
            <Label htmlFor="courier-note">Note for the courier</Label>
            <Textarea id="courier-note" value={note} onChange={(event) => setNote(event.target.value)} rows={2} />
          </div>
          <p className="text-xs text-muted-foreground">
            Booking moves the order&apos;s lines to <strong>Ready to dispatch</strong>. It is the only way they get there.
          </p>
        </form>
      </ResponsiveDialog>

      {/* Manual tracking code */}
      <ResponsiveDialog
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
      <ResponsiveDialog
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
