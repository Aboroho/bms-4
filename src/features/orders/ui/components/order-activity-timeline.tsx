import { ArrowRight, Package, Truck } from 'lucide-react';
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
 * The presentation is one vertical stepper: a connected rail on the left with
 * a distinct marker per event kind (order vs courier), and for each transition
 * the event label, the status transition, the user-entered reason when present,
 * and the initiator with the timestamp at the bottom. Long labels and reasons
 * wrap naturally — nothing is clipped and nothing scrolls the page sideways.
 * System-generated reasons are hidden here (the `isSystem` flag travels in the
 * read model); only reasons a person typed are shown.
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
          <ol className="min-w-0" data-activity-stepper>
            {entries.map((entry, index) => {
              const isCourier = entry.kind === 'courier';
              const isLast = index === entries.length - 1;
              // Only a reason a person typed is shown; system reasons stay in
              // the full Activity History, not in this transition view.
              const userReason = !entry.isSystem && entry.reason ? entry.reason : null;
              const MarkerIcon = isCourier ? Truck : Package;
              return (
                <li
                  key={entry.id}
                  data-activity-kind={entry.kind}
                  data-activity-transition={`${entry.fromLabel ?? entry.fromStatus ?? ''} → ${entry.toLabel}`}
                  className="relative flex min-w-0 gap-3 pb-4 last:pb-0"
                >
                  {/* Connected vertical rail + distinct marker per event kind. */}
                  <div className="flex shrink-0 flex-col items-center" aria-hidden="true">
                    <span
                      data-activity-marker={entry.kind}
                      className={
                        isCourier
                          ? 'flex size-7 items-center justify-center rounded-full border border-info/40 bg-info/10 text-info'
                          : 'flex size-7 items-center justify-center rounded-full border border-primary/40 bg-primary/10 text-primary'
                      }
                    >
                      <MarkerIcon className="size-3.5" />
                    </span>
                    {!isLast ? <span className="mt-1 w-px flex-1 bg-border" /> : null}
                  </div>

                  <div className="min-w-0 flex-1 space-y-1.5 pb-0.5">
                    {/* (1) The order/courier event label. */}
                    <Badge variant="outline" className="rounded-full px-2 py-0.5 text-[10px] uppercase tracking-wide">
                      {isCourier ? 'Courier update' : 'Order status change'}
                    </Badge>
                    {/* (2) The status transition — wraps naturally, never clipped. */}
                    <p data-activity-transition-row className="flex min-w-0 flex-wrap items-center gap-1.5">
                      {entry.fromStatus ? (
                        <>
                          <StatusBadge status={entry.fromStatus} label={entry.fromLabel ?? entry.fromStatus} className="max-w-full whitespace-normal break-words" />
                          <ArrowRight className="size-3 shrink-0 text-muted-foreground" aria-hidden />
                        </>
                      ) : null}
                      <StatusBadge status={entry.toStatus} label={entry.toLabel} className="max-w-full whitespace-normal break-words" />
                    </p>
                    {/* (3) The user's reason, when one was typed. */}
                    {userReason ? (
                      <p className="min-w-0 break-words text-sm leading-snug text-muted-foreground">
                        Reason: <span className="text-foreground">{userReason}</span>
                      </p>
                    ) : null}
                    {/* (4) Initiator and timestamp at the bottom — the source keeps
                        the courier webhook/API distinction and the actor name. */}
                    <p className="min-w-0 break-words text-xs text-muted-foreground">
                      {entry.source || entry.actorName || 'System'} · {formatDateTime(entry.createdAt)}
                    </p>
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </CardContent>
    </Card>
  );
}
