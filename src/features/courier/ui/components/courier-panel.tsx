'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { CopyButton } from '@/components/shared/copy-button';
import { Ban, BookOpen, Link2, PackageCheck, Play, RefreshCw, Truck, ExternalLink } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { StatusBadge } from '@/components/shared/status-badge';
import {
  cancelConsignmentAction,
  resumeBookedOrderAction,
  recordManualConsignmentAction,
  simulateDemoTickAction,
  syncCourierStatusAction,
} from '@/features/courier/server/actions';
import { formatMoney } from '@/lib/money';
import { formatDateTime } from '@/lib/dates';
import { can } from '@/lib/auth/authorize';
import { ServiceAlertNote } from './service-alert-note';

/**
 * Courier card on the order detail page.
 *
 * Booking happens from the order action bar above; cancelling the parcel,
 * resuming a paused booked order, filling a missing tracking code and syncing
 * the courier's own status live here, and each one states what it will do to
 * the order. The courier dimension is separate from the internal one, so
 * nothing on this card dispatches the order — the physical handover lives in
 * the order action bar above the tabs.
 */
export function CourierPanel({
  orderId,
  orderCode,
  orderConfirmed,
  courierStatus,
  status,
  consignment,
  demoAllowed,
  canBook,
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
    codAmount: string;
    /** Provider service alert captured at booking (e.g. Steadfast), if any. */
    serviceAlert?: unknown;
  } | null;
  demoAllowed: boolean;
  canBook: boolean;
  canSync: boolean;
}) {
  const router = useRouter();
  const [dialog, setDialog] = React.useState<'manual' | 'cancel' | null>(null);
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
  /** The order has physically gone to a courier, with or without a consignment row. */
  const sentToCourier =
    Boolean(consignment) ||
    ['BOOKED', 'PICKED_UP', 'IN_TRANSIT', 'OUT_FOR_DELIVERY', 'PARTIALLY_DELIVERED', 'DELIVERED'].includes(courierStatus);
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
            {consignment.serviceAlert ? <ServiceAlertNote alert={consignment.serviceAlert} /> : null}
          </div>
        ) : null}

        <div className="flex flex-wrap gap-2">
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

        <p className="text-xs text-muted-foreground">
          The courier status is its own dimension. Booking a parcel does not dispatch the order, and a courier “delivered” event never
          settles payment.
          {status === 'PACKAGED'
            ? ' Ready Parcel physically removed the units from racks. Mark the order dispatched from the order actions to move Booked stock to Outgoing transit.'
            : ''}
        </p>
      </CardContent>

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
