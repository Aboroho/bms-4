import { ArrowRight } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { StatusBadge } from '@/components/shared/status-badge';
import { formatDateTime } from '@/lib/dates';

/** One persisted row of the combined order/courier timeline. */
export type ActivityTimelineEntry = {
  id: string;
  kind: 'order' | 'courier';
  fromStatus: string | null;
  toStatus: string;
  fromLabel: string | null;
  toLabel: string;
  reason: string | null;
  actorName: string | null;
  source: string;
  isSystem: boolean;
  createdAt: Date;
};

/**
 * The single newest-first activity timeline on the Overview and Items tab.
 *
 * Every row comes from persisted status history: `ORDER` rows are internal
 * status moves, `COURIER` rows are the courier's own status updates. Nothing is
 * synthesised — a row with no previous status simply shows the new one, and the
 * current status of the order is never restated as an event.
 */
export function OrderActivityTimeline({ entries }: { entries: ActivityTimelineEntry[] }) {
  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base">Activity timeline</CardTitle>
        <p className="text-xs text-muted-foreground">
          Order status changes and courier updates, newest first. Quantity outcomes stay in Return &amp; delivery.
        </p>
      </CardHeader>
      <CardContent>
        {entries.length === 0 ? (
          <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
            No status change has been recorded for this order yet.
          </p>
        ) : (
          <ol className="space-y-2">
            {entries.map((entry) => (
              <li
                key={entry.id}
                data-activity-kind={entry.kind}
                className="flex min-w-0 flex-col gap-1 rounded-md bg-muted/30 px-2.5 py-2 text-xs sm:flex-row sm:items-start sm:justify-between sm:gap-3"
              >
                <div className="min-w-0 space-y-1">
                  <p className="flex flex-wrap items-center gap-1.5">
                    <Badge variant="outline" className="rounded-full px-2 py-0.5 text-[10px] uppercase tracking-wide">
                      {entry.kind === 'courier' ? 'Courier' : 'Order'}
                    </Badge>
                    {entry.fromStatus ? <StatusBadge status={entry.fromStatus} label={entry.fromLabel ?? entry.fromStatus} /> : null}
                    {entry.fromStatus ? <ArrowRight className="size-3 shrink-0 text-muted-foreground" aria-hidden /> : null}
                    <StatusBadge status={entry.toStatus} label={entry.toLabel} />
                  </p>
                  {entry.reason ? <p className="break-words text-muted-foreground">Reason: {entry.reason}</p> : null}
                </div>
                <p className="shrink-0 text-left text-muted-foreground sm:text-right">{entry.source} · {formatDateTime(entry.createdAt)}</p>
              </li>
            ))}
          </ol>
        )}
      </CardContent>
    </Card>
  );
}
