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
 *
 * Each entry keeps its tag row and its status-transition row visually separate.
 * The transition (`Confirmed → Ready to dispatch`) is one atomic unit on one
 * visual line: it never wraps between its elements, and on narrow screens its
 * row contains its own overflow instead of scrolling the page sideways.
 */
export function OrderActivityTimeline({ entries }: { entries: ActivityTimelineEntry[] }) {
  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base">Activity timeline</CardTitle>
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
                data-activity-transition={`${entry.fromLabel ?? entry.fromStatus ?? ''} → ${entry.toLabel}`}
                className="min-w-0 space-y-1.5 rounded-md bg-muted/30 px-2.5 py-2 text-xs"
              >
                {/* Tag row: the event kind beside its supporting metadata. */}
                <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1">
                  <Badge variant="outline" className="rounded-full px-2 py-0.5 text-[10px] uppercase tracking-wide">
                    {entry.kind === 'courier' ? 'Courier' : 'Order'}
                  </Badge>
                  <p className="min-w-0 break-words text-muted-foreground">
                    {entry.source} · {formatDateTime(entry.createdAt)}
                  </p>
                </div>
                {/* Transition row: one atomic, never-interleaved unit. */}
                <div className="max-w-full overflow-x-auto">
                  <p data-activity-transition-row className="flex w-max items-center gap-1.5 whitespace-nowrap">
                    {entry.fromStatus ? (
                      <>
                        <StatusBadge status={entry.fromStatus} label={entry.fromLabel ?? entry.fromStatus} />
                        <ArrowRight className="size-3 shrink-0 text-muted-foreground" aria-hidden />
                      </>
                    ) : null}
                    <StatusBadge status={entry.toStatus} label={entry.toLabel} />
                  </p>
                </div>
                {entry.reason ? <p className="break-words text-muted-foreground">Reason: {entry.reason}</p> : null}
              </li>
            ))}
          </ol>
        )}
      </CardContent>
    </Card>
  );
}
