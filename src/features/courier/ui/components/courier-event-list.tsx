'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { retryCourierWebhookEventAction } from '@/features/courier/server/actions';

export type CourierEventListItem = {
  id: string;
  provider: string;
  providerEventId: string;
  eventType: string;
  normalizedStatus: string | null;
  processingResult: string | null;
  processed: boolean;
  signatureValid: boolean;
  receivedAt: string;
  processedAt: string | null;
  order: { id: string; code: string } | null;
  payload: unknown;
  rawBodyHash: string | null;
};

export function CourierEventList({ events }: { events: CourierEventListItem[] }) {
  const router = useRouter();
  const [pendingId, setPendingId] = React.useState<string | null>(null);

  const retry = async (eventId: string) => {
    setPendingId(eventId);
    try {
      const result = await retryCourierWebhookEventAction({ eventId });
      if (result.ok) {
        toast.success(result.data.orderId ? 'Courier event matched and applied.' : 'Courier event reviewed; no order was matched yet.');
        router.refresh();
      } else {
        toast.error(result.error);
      }
    } finally {
      setPendingId(null);
    }
  };

  if (events.length === 0) {
    return <p className="py-4 text-center text-sm text-muted-foreground">No courier events received yet.</p>;
  }

  return (
    <div className="space-y-2">
      {events.map((event) => (
        <details key={event.id} className="group rounded-md border px-3 py-2 text-xs">
          <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-2">
            <span className="flex flex-wrap items-center gap-1.5">
              <Badge variant="outline">{event.provider}</Badge>
              <span className="font-medium">{event.eventType}</span>
              {event.order ? (
                <Link href={`/orders/${event.order.id}`} onClick={(click) => click.stopPropagation()} className="font-mono underline-offset-2 hover:underline">
                  {event.order.code}
                </Link>
              ) : (
                <Badge variant="warning">unmatched parcel</Badge>
              )}
              {event.normalizedStatus ? <Badge variant="muted">{event.normalizedStatus}</Badge> : null}
              <Badge variant={event.signatureValid ? 'success' : 'destructive'}>{event.signatureValid ? 'authenticated' : 'untrusted'}</Badge>
              <Badge variant={event.processed ? 'muted' : 'warning'}>{event.processed ? 'processed' : 'needs review'}</Badge>
            </span>
            <time className="text-muted-foreground" dateTime={event.receivedAt}>{new Date(event.receivedAt).toLocaleString()}</time>
          </summary>
          <div className="mt-3 space-y-2 border-t pt-2">
            <p className="text-muted-foreground">{event.processingResult ?? 'Processing did not finish; the event is retained for review.'}</p>
            <p className="break-all font-mono text-[10px] text-muted-foreground">Provider event ID: {event.providerEventId}</p>
            {event.rawBodyHash ? <p className="break-all font-mono text-[10px] text-muted-foreground">Signed body SHA-256: {event.rawBodyHash}</p> : null}
            <pre className="max-h-72 overflow-auto rounded bg-muted/50 p-2 text-[10px] leading-relaxed">{JSON.stringify(event.payload, null, 2)}</pre>
            {!event.processed && event.signatureValid && (event.processingResult === null || event.processingResult.startsWith('Unmatched:')) ? (
              <Button type="button" size="sm" variant="outline" onClick={() => void retry(event.id)} loading={pendingId === event.id} disabled={pendingId !== null}>
                Retry matching after linking the consignment
              </Button>
            ) : null}
          </div>
        </details>
      ))}
    </div>
  );
}
