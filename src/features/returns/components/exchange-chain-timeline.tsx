import Link from 'next/link';
import { ArrowRight, CheckCircle2, Clock3, PackageCheck, XCircle } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { StatusBadge } from '@/components/shared/status-badge';
import { formatDateTime } from '@/lib/dates';
import type { ExchangeChainTimeline as Timeline } from '@/features/returns/exchange-chain';

const EVENT_LABEL: Record<Timeline['events'][number]['kind'], string> = {
  ORDER_CREATED: 'Order created',
  EXCHANGE_LINKED: 'Replacement order linked',
  GOODS_RECEIVED: 'Original goods received',
  EXCHANGE_CANCELLED: 'Exchange relationship cancelled',
  LEGACY_SELECTION: 'Legacy selection',
};

export function ExchangeChainTimeline({ timeline }: { timeline: Timeline }) {
  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base">Exchange chain timeline</CardTitle>
        <CardDescription>Shared chronological history from persisted exchange relationships. Branches remain separate, and the current order is highlighted.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap gap-2" aria-label="Orders in this exchange chain">
          {timeline.orders.map((order) => {
            const current = order.id === timeline.currentOrderId;
            return (
              <Link
                key={order.id}
                href={`/orders/${order.id}`}
                aria-current={current ? 'page' : undefined}
                className={`flex items-center gap-2 rounded-md border px-2.5 py-2 text-xs transition-colors ${current ? 'border-primary bg-primary/10 ring-1 ring-primary/30' : 'bg-card hover:bg-accent'}`}
              >
                <span className="font-mono font-semibold">{order.code}</span>
                {current ? <Badge variant="info">Viewing</Badge> : null}
                {order.isExchange ? <Badge variant="outline">Replacement</Badge> : null}
                <StatusBadge status={order.internalStatus} />
              </Link>
            );
          })}
        </div>

        {timeline.events.length === 0 ? (
          <p className="rounded-md border p-4 text-center text-xs text-muted-foreground">No exchange-chain events are recorded yet.</p>
        ) : (
          <ol className="space-y-2" aria-label="Chronological exchange activity">
            {timeline.events.map((event) => {
              const involvesCurrent = event.replacementOrder?.id === timeline.currentOrderId || event.originalOrder?.id === timeline.currentOrderId;
              const Icon = event.kind === 'GOODS_RECEIVED' ? PackageCheck : event.kind === 'EXCHANGE_CANCELLED' ? XCircle : event.kind === 'ORDER_CREATED' ? CheckCircle2 : Clock3;
              return (
                <li key={event.id} className={`rounded-md border px-3 py-2.5 ${involvesCurrent ? 'border-primary/50 bg-primary/5' : 'bg-card'}`}>
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="flex min-w-0 items-start gap-2">
                      <Icon className={`mt-0.5 size-4 shrink-0 ${event.kind === 'EXCHANGE_CANCELLED' ? 'text-destructive' : 'text-primary'}`} aria-hidden />
                      <div className="min-w-0 space-y-1">
                        <p className="flex flex-wrap items-center gap-1.5 text-xs font-medium">
                          {EVENT_LABEL[event.kind]}
                          {event.kind === 'GOODS_RECEIVED' && event.disposition ? <Badge variant={event.disposition === 'DAMAGED' ? 'destructive' : 'success'}>{event.disposition === 'DAMAGED' ? 'Damaged' : 'Restocked'}</Badge> : null}
                          {event.status ? <Badge variant="outline">{event.status.replaceAll('_', ' ').toLowerCase()}</Badge> : null}
                        </p>
                        <p className="flex flex-wrap items-center gap-1.5 break-words text-sm">
                          {event.originalOrder ? <OrderLink id={event.originalOrder.id} code={event.originalOrder.code} current={event.originalOrder.id === timeline.currentOrderId} /> : null}
                          {event.originalOrder && event.replacementOrder ? <ArrowRight className="size-3.5 text-muted-foreground" aria-label="to" /> : null}
                          {event.replacementOrder ? <OrderLink id={event.replacementOrder.id} code={event.replacementOrder.code} current={event.replacementOrder.id === timeline.currentOrderId} /> : null}
                          {event.line ? <span className="text-muted-foreground">· {event.line.productTitle}{event.line.variantLabel ? ` · ${event.line.variantLabel}` : ''} <span className="font-mono text-[11px]">{event.line.sku}</span></span> : null}
                          {event.quantity !== null ? <span className="font-medium tabular-nums">×{event.quantity}</span> : null}
                        </p>
                        {event.reason ? <p className="break-words text-xs text-muted-foreground">{event.reason}</p> : null}
                        {event.actorName ? <p className="text-[11px] text-muted-foreground">Recorded by {event.actorName}</p> : null}
                      </div>
                    </div>
                    <time className="shrink-0 text-[11px] text-muted-foreground" dateTime={event.at.toISOString()}>{formatDateTime(event.at)}</time>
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

function OrderLink({ id, code, current }: { id: string; code: string; current: boolean }) {
  return (
    <Link href={`/orders/${id}`} className={`font-mono underline underline-offset-2 ${current ? 'font-bold text-primary' : ''}`}>
      {code}
    </Link>
  );
}
