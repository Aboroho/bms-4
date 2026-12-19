'use client';

import * as React from 'react';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { StatusBadge } from '@/components/shared/status-badge';
import { formatDateTime } from '@/lib/dates';

type StatusEvent = {
  id: string;
  fromStatus: string | null;
  toStatus: string;
  scope: string;
  orderLineId: string | null;
  quantity: number | null;
  reason: string | null;
  actorName: string | null;
  createdAt: string;
};

type ReturnRow = {
  id: string;
  code: string;
  sku: string;
  quantity: number;
  received: number;
  restocked: number;
  damaged: number;
  outstanding: number;
  dispositionOutstanding: number;
  status: string;
  reasonKind: string;
  note: string | null;
  actorName: string | null;
  createdAt: string;
  receipts: Array<{ id: string; quantity: number; disposition: string; receivedAt: string; receivedByName: string | null; note: string | null }>;
};

const VISIBLE_LINE_STATUSES = new Set([
  'DISPATCHED', 'DELIVERED', 'RETURN_PROCESSING', 'RETURNED', 'DAMAGED', 'EXCHANGE_PROCESSING', 'EXCHANGED',
]);
const humanize = (value: string) => value.replaceAll('_', ' ').toLowerCase().replace(/^./, (character) => character.toUpperCase());

/** Immutable quantity/status and physical return receipt history for Return & Delivery. */
export function ReturnDeliveryHistory({
  events,
  returns,
  skuByLineId,
}: {
  events: StatusEvent[];
  returns: ReturnRow[];
  skuByLineId: Record<string, string>;
}) {
  const lineEvents = events
    .filter((event) => event.scope === 'LINE' && (VISIBLE_LINE_STATUSES.has(event.fromStatus ?? '') || VISIBLE_LINE_STATUSES.has(event.toStatus)))
    .sort((left, right) => new Date(left.createdAt).getTime() - new Date(right.createdAt).getTime());

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Split-quantity status history</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          {lineEvents.length === 0 ? (
            <p className="rounded-md border p-4 text-center text-xs text-muted-foreground">No dispatched-or-later quantity transitions are recorded yet.</p>
          ) : lineEvents.map((event) => (
            <div key={event.id} className="flex flex-wrap items-start justify-between gap-2 rounded-md border px-3 py-2 text-xs">
              <div className="min-w-0 space-y-1">
                <p className="flex flex-wrap items-center gap-1.5">
                  {event.orderLineId && skuByLineId[event.orderLineId] ? <span className="font-mono font-medium">{skuByLineId[event.orderLineId]}</span> : null}
                  {event.quantity !== null ? <Badge variant="muted">{event.quantity} unit(s)</Badge> : null}
                  {event.fromStatus ? <StatusBadge status={event.fromStatus} /> : null}
                  {event.fromStatus ? <span aria-hidden>→</span> : null}
                  <StatusBadge status={event.toStatus} />
                </p>
                {event.reason ? <p className="break-words text-muted-foreground">{event.reason}</p> : null}
              </div>
              <p className="shrink-0 text-right text-muted-foreground">{event.actorName ?? 'System'} · {formatDateTime(event.createdAt)}</p>
            </div>
          ))}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Expected returns and receipts</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          {returns.length === 0 ? (
            <p className="rounded-md border p-4 text-center text-xs text-muted-foreground">No return quantities recorded.</p>
          ) : returns.map((entry) => (
            <div key={entry.id} className="space-y-2 rounded-md border px-3 py-2 text-xs">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="flex flex-wrap items-center gap-1.5">
                    <span className="font-mono font-medium">{entry.code}</span>
                    <span className="font-mono">{entry.sku || 'SKU unavailable'}</span>
                    <StatusBadge status={entry.status} />
                  </p>
                  <p className="mt-1 text-muted-foreground">
                    {humanize(entry.reasonKind)} · expected {entry.quantity} · received {entry.received} · restocked {entry.restocked} · damaged {entry.damaged} · outstanding {entry.outstanding}
                    {entry.dispositionOutstanding > 0 ? ` · legacy disposition pending ${entry.dispositionOutstanding}` : ''}
                  </p>
                  <p className="text-muted-foreground">Started by {entry.actorName ?? '—'} · {formatDateTime(entry.createdAt)}</p>
                  {entry.note ? <p className="break-words text-muted-foreground">Reason: {entry.note}</p> : null}
                </div>
                {entry.outstanding > 0 || entry.dispositionOutstanding > 0 ? <Badge variant="warning">Action required</Badge> : null}
              </div>
              {entry.receipts.length > 0 ? (
                <ul className="space-y-1 border-t pt-2">
                  {entry.receipts.map((receipt) => (
                    <li key={receipt.id} className="flex flex-wrap justify-between gap-2 text-muted-foreground">
                      <span>{receipt.quantity} · {humanize(receipt.disposition)}{receipt.note ? ` · ${receipt.note}` : ''}</span>
                      <span>{receipt.receivedByName ?? 'System'} · {formatDateTime(receipt.receivedAt)}</span>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}
