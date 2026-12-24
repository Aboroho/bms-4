import type { OrderDetailTabProps } from './order-detail-tab-props';
import { BadgeCheck, Ban, Clock, PackageCheck, ShoppingBag, Truck } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { TabsContent } from '@/components/ui/tabs';
import { formatDateTime } from '@/lib/dates';
import type { OrderStatus } from '@prisma/client';

export function OrderDetailActivityTab({
  order,
  relatedActivity,
}: OrderDetailTabProps) {
  return (
        <TabsContent value="related-activity" className="space-y-4">
          {/* Timeline moved here from above the tabs (order header now shows Created/Dispatched). */}
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">Order timeline</CardTitle>
            </CardHeader>
            <CardContent>
              <dl className="flex flex-wrap items-start gap-x-6 gap-y-3 text-sm">
                {[
                  { label: 'Placed', value: order.orderDate, icon: ShoppingBag },
                  { label: 'Created', value: order.createdAt, icon: Clock },
                  { label: 'Confirmed', value: order.confirmedAt, icon: BadgeCheck },
                  { label: 'Packaged', value: order.packagedAt, icon: PackageCheck },
                  { label: 'Dispatched', value: order.dispatchedAt, icon: Truck },
                  { label: 'Delivered', value: order.deliveredAt, icon: PackageCheck },
                  { label: 'Cancelled', value: order.cancelledAt, icon: Ban },
                ]
                  .filter((entry) => entry.value)
                  .map((entry) => {
                    const Icon = entry.icon;
                    const isLatest = entry.label === LATEST_STAGE[order.status];
                    return (
                      <div key={entry.label} className="flex min-w-0 items-start gap-1.5">
                        <Icon className={isLatest ? 'mt-0.5 size-3.5 shrink-0 text-primary' : 'mt-0.5 size-3.5 shrink-0 text-muted-foreground'} aria-hidden />
                        <div className="min-w-0">
                          <dt className={isLatest ? 'text-xs font-semibold uppercase tracking-wide text-primary' : 'text-xs uppercase tracking-wide text-muted-foreground'}>
                            {entry.label}
                          </dt>
                          <dd className={isLatest ? 'break-words font-semibold text-foreground' : 'break-words text-foreground/80'}>
                            {formatDateTime(entry.value)}
                          </dd>
                        </div>
                      </div>
                    );
                  })}
              </dl>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">Activity history</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              {relatedActivity.length === 0 ? (
                <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">No audited activity is recorded for this order yet.</p>
              ) : relatedActivity.map((event) => (
                <div key={event.id} className="rounded-md border bg-card px-3 py-3 text-sm">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-medium text-foreground">{event.title}</p>
                      <p className="mt-0.5 text-xs text-muted-foreground">{event.actorName ?? 'System'} · {formatDateTime(event.createdAt)}</p>
                    </div>
                    <Badge variant="outline" className="shrink-0 text-xs">{event.sources.join(' + ')}{event.isSystem ? ' · System' : ''}</Badge>
                  </div>
                  {event.reference ? <p className="mt-2 text-xs text-muted-foreground"><span className="font-medium text-foreground/80">Reference:</span> {event.reference}</p> : null}
                  {event.detail ? <p className="mt-2 break-words text-xs text-muted-foreground">{event.detail}</p> : null}
                  {/* The full Activity History keeps every reason — user and system
                      alike. A merged cross-source event may carry more than one. */}
                  {event.reasons.map((entry, index) => (
                    <p key={index} className="mt-2 break-words text-xs">
                      <span className="font-medium text-foreground/80">{index === 0 ? 'Reason:' : 'Also:'}</span>{' '}
                      <span className="text-muted-foreground">{entry.reason}{entry.isSystem ? ' (system)' : ''}</span>
                    </p>
                  ))}
                  {event.beforeData ? <div className="mt-2 rounded-md bg-muted/40 p-2"><AuditDetails label="Before" value={event.beforeData} /></div> : null}
                  {event.afterData ? <div className="mt-2 rounded-md bg-muted/40 p-2"><AuditDetails label="After" value={event.afterData} /></div> : null}
                </div>
              ))}
            </CardContent>
          </Card>
        </TabsContent>

  );
}

/**
 * Which milestone the order's status says is the current one. Used only to pick
 * a single date to highlight in the timeline band — a list where every entry is
 * emphasised is the same as a list where none is.
 */
const LATEST_STAGE: Partial<Record<OrderStatus, string>> = {
  PENDING: 'Placed',
  PRE_ORDER: 'Placed',
  ON_HOLD: 'Placed',
  CONFIRMED: 'Confirmed',
  READY_TO_DISPATCH: 'Confirmed',
  PACKAGED: 'Packaged',
  DISPATCHED: 'Dispatched',
  DELIVERED: 'Delivered',
  PARTIALLY_DELIVERED: 'Delivered',
  RETURN_PROCESSING: 'Delivered',
  RETURNED: 'Dispatched',
  DAMAGED: 'Dispatched',
  EXCHANGED: 'Delivered',
  PARTIALLY_EXCHANGED: 'Delivered',
  EXCHANGE_PROCESSING: 'Delivered',
  CANCELLED: 'Cancelled',
};

function humanizeKey(key: string) {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replaceAll('_', ' ')
    .toLowerCase()
    .replace(/(^|\s)\S/g, (char) => char.toUpperCase());
}

function formatAuditValue(value: unknown): string {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '—';
  if (typeof value === 'string') {
    if (/^\d{4}-\d{2}-\d{2}T/.test(value)) {
      const date = new Date(value);
      if (!Number.isNaN(date.getTime())) return formatDateTime(date);
    }
    if (value.length > 160) return `${value.slice(0, 157)}…`;
    return value;
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return 'None';
    return value.map((item) => formatAuditValue(item)).join(', ');
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined && v !== null);
    if (entries.length === 0) return '—';
    return entries.map(([k, v]) => `${humanizeKey(k)}: ${formatAuditValue(v)}`).join(' · ');
  }
  return String(value);
}

function AuditDetails({ label, value }: { label: string; value: unknown }) {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'object' || Array.isArray(value)) {
    const text = formatAuditValue(value);
    if (text === '—') return null;
    return <p className="text-xs text-muted-foreground"><span className="font-medium text-foreground/80">{label}:</span> {text}</p>;
  }
  const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined);
  if (entries.length === 0) return null;
  return (
    <div className="space-y-1">
      <p className="text-xs font-medium text-foreground/80">{label}</p>
      <dl className="grid gap-x-4 gap-y-1 text-xs sm:grid-cols-2">
        {entries.map(([key, val]) => (
          <div key={key} className="flex min-w-0 gap-1.5">
            <dt className="shrink-0 text-muted-foreground">{humanizeKey(key)}</dt>
            <dd className="min-w-0 break-words text-foreground/80">{formatAuditValue(val)}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

