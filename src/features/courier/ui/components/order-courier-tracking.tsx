'use client';

import * as React from 'react';
import { toast } from 'sonner';
import { History, Truck } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { formatDateTime } from '@/lib/dates';
import { loadOrderCourierTrackingAction } from '@/features/courier/server/actions';
import { can } from '@/lib/auth/authorize';

type TrackingEntry = {
  kind: 'provider-event' | 'delivery-log';
  reference: string;
  occurredAt: string;
  provider: string | null;
  eventType: string;
  rawStatus: string | null;
  normalizedStatus: string | null;
  message: string | null;
  processingResult: string | null;
  actorName: string | null;
  isSystem: boolean;
};

/**
 * Courier tracking history for one order, loaded on demand.
 *
 * This is intentionally not part of the initial order-detail payload: the page
 * is used on phones, and the history can be long. Opening the section fetches
 * one page at a time, newest first, with no raw request body or provider
 * payload. Provider events and the delivery-log rows they produced are merged
 * server-side, so one provider event is never listed twice.
 */
export function OrderCourierTracking({ orderId }: { orderId: string }) {
  const [entries, setEntries] = React.useState<TrackingEntry[]>([]);
  const [cursor, setCursor] = React.useState<string | null>(null);
  const [loaded, setLoaded] = React.useState(false);
  const [loading, setLoading] = React.useState(false);

  const load = React.useCallback(async (nextCursor: string | null) => {
    setLoading(true);
    try {
      const result = await loadOrderCourierTrackingAction({ orderId, cursor: nextCursor });
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      const page = result.data;
      setEntries((current) => (nextCursor === null ? page.entries : [...current, ...page.entries]));
      setCursor(page.nextCursor);
      setLoaded(true);
    } finally {
      setLoading(false);
    }
  }, [orderId]);

  return (
    <div className="space-y-2 rounded-lg border bg-card p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="flex items-center gap-1.5 text-sm font-medium">
          <Truck className="size-4 shrink-0" aria-hidden />
          Courier tracking history
        </p>
        {!loaded && !loading ? (
          <Button type="button" size="sm" variant="outline" onClick={() => void load(null)}>
            <History className="size-3.5" /> Show tracking history
          </Button>
        ) : null}
      </div>

      {!loaded && !loading ? (
        <p className="text-xs text-muted-foreground">
          Provider status changes and tracking messages load on demand so this page stays quick on a phone.
        </p>
      ) : null}

      {loading && entries.length === 0 ? <p className="py-2 text-xs text-muted-foreground">Loading tracking history…</p> : null}

      {loaded && entries.length === 0 ? (
        <p className="py-2 text-xs text-muted-foreground">No courier tracking has been recorded for this order yet.</p>
      ) : null}

      {entries.length > 0 ? (
        <ol className="space-y-1.5">
          {entries.map((entry) => (
            <li key={entry.reference} className="rounded-md border px-2 py-1.5 text-xs">
              <div className="flex flex-wrap items-center gap-1.5">
                <time className="tabular-nums text-muted-foreground" dateTime={entry.occurredAt}>
                  {formatDateTime(new Date(entry.occurredAt))}
                </time>
                {entry.provider ? <Badge variant="outline">{entry.provider}</Badge> : null}
                <span className="font-medium">{entry.eventType.replaceAll('_', ' ')}</span>
                {entry.rawStatus ? <Badge variant="muted">reported {entry.rawStatus}</Badge> : null}
                {entry.normalizedStatus ? <Badge variant="info">{entry.normalizedStatus.replaceAll('_', ' ').toLowerCase()}</Badge> : null}
              </div>
              {entry.message ? <p className="mt-1 break-words text-muted-foreground">{entry.message}</p> : null}
              <p className="mt-1 text-[11px] text-muted-foreground">
                {entry.kind === 'provider-event'
                  ? (entry.processingResult ?? 'Recorded from the provider webhook.')
                  : `Recorded by ${entry.actorName ?? (entry.isSystem ? 'the system' : 'staff')}.`}
              </p>
              {entry.kind === 'provider-event' ? (
                <details className="mt-1">
                  <summary className="cursor-pointer text-[11px] text-muted-foreground">Details</summary>
                  <dl className="mt-1 space-y-0.5 text-[11px]">
                    <div className="flex gap-1"><dt className="font-medium">Reference</dt><dd className="break-all font-mono">{entry.reference}</dd></div>
                    <div className="flex gap-1"><dt className="font-medium">Handled by</dt><dd>System (courier webhook)</dd></div>
                    {entry.normalizedStatus ? <div className="flex gap-1"><dt className="font-medium">Normalised status</dt><dd className="font-mono">{entry.normalizedStatus}</dd></div> : null}
                  </dl>
                </details>
              ) : null}
            </li>
          ))}
        </ol>
      ) : null}

      {loaded && cursor ? (
        <Button type="button" size="sm" variant="ghost" onClick={() => void load(cursor)} loading={loading}>
          Load older tracking
        </Button>
      ) : null}
      {loaded && !cursor && entries.length > 0 ? (
        <p className="text-[11px] text-muted-foreground">All tracking for this order is shown.</p>
      ) : null}
    </div>
  );
}
