'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import Link from 'next/link';
import { Play, RefreshCw, Truck } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { simulateDemoTickAction, syncCourierStatusAction } from '@/features/courier/server/actions';
import { formatDateTime } from '@/lib/dates';

export type DemoParcel = { orderId: string; code: string; trackingCode: string; submittedAt: string; status: string; courierStatus: string };

/**
 * Demo courier control room (development builds only).
 *
 * Two ways to move a parcel:
 *   - "Advance journey" replays the scripted timeline and posts a signed webhook
 *     through the real processing path, or
 *   - "Poll courier" reads the scripted status the way a scheduled sync would.
 * Both are the production code paths, so what is tested here is what will run.
 */
export function DemoSimulator({ parcels }: { parcels: DemoParcel[] }) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  // Track *which* button is working, so the other one does not spin for the
  // same parcel — two independent operations on two independent buttons.
  const [busy, setBusy] = React.useState<{ orderId: string; action: 'tick' | 'poll' } | null>(null);

  const run = (orderId: string, action: 'tick' | 'poll') => {
    setBusy({ orderId, action });
    startTransition(async () => {
      if (action === 'tick') {
        const result = await simulateDemoTickAction({ orderId });
        if (result.ok) toast.success(result.data.applied ?? `Demo parcel is at ${result.data.status}.`);
        else toast.error(result.error);
      } else {
        const result = await syncCourierStatusAction({ orderId });
        if (!result.ok) toast.error(result.error);
        else if (result.data.needsSync) toast.warning(result.data.note ?? 'The courier reported a status that needs review.');
        else toast.success(result.data.changed ? `Courier status is now ${result.data.status}.` : `No change — still ${result.data.status}.`);
      }
      setBusy(null);
      router.refresh();
    });
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Truck className="size-4" /> Demo courier simulator
        </CardTitle>
        <CardDescription>
          Parcels booked with the demo provider follow a scripted journey (about 60% delivered, with returns and stuck parcels mixed in). Advance the journey to fire a signed
          webhook through the normal processing path — the same code a live courier would hit.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-2">
        {parcels.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">
            No demo parcels in flight. Book an order with the demo courier and it will show up here.
          </p>
        ) : (
          parcels.map((parcel) => (
            <div key={parcel.orderId} className="flex flex-wrap items-center gap-2 rounded-lg border p-2.5">
              <div className="min-w-0 flex-1">
                <p className="flex items-center gap-2 text-sm">
                  <Link href={`/orders/${parcel.orderId}`} className="font-mono underline-offset-2 hover:underline">
                    {parcel.code}
                  </Link>
                  <Badge variant="outline">{parcel.courierStatus}</Badge>
                </p>
                <p className="text-[11px] text-muted-foreground">
                  <span className="font-mono">{parcel.trackingCode}</span> · booked {formatDateTime(parcel.submittedAt)}
                </p>
              </div>
              <div className="flex gap-1.5">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => run(parcel.orderId, 'poll')}
                  loading={pending && busy?.orderId === parcel.orderId && busy.action === 'poll'}
                  disabled={pending && busy?.orderId === parcel.orderId && busy.action === 'poll'}
                >
                  {pending && busy?.orderId === parcel.orderId && busy.action === 'poll' ? null : <RefreshCw className="size-3.5" />} Poll
                </Button>
                <Button
                  size="sm"
                  onClick={() => run(parcel.orderId, 'tick')}
                  loading={pending && busy?.orderId === parcel.orderId && busy.action === 'tick'}
                  disabled={pending && busy?.orderId === parcel.orderId && busy.action === 'tick'}
                >
                  {pending && busy?.orderId === parcel.orderId && busy.action === 'tick' ? null : <Play className="size-3.5" />} Advance journey
                </Button>
              </div>
            </div>
          ))
        )}
      </CardContent>
    </Card>
  );
}
