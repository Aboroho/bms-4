'use client';

import Link from 'next/link';
import { ArrowLeftRight, CornerUpLeft, ExternalLink } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { StatusBadge } from '@/components/shared/status-badge';
import { formatMoney } from '@/lib/money';

type LinkedLine = {
  id: string;
  sku: string;
  quantity: number;
  linkStatus: string;
  sourceLineStatus: string;
  received: number;
  restocked: number;
  damaged: number;
  outstanding: number;
};

/** A replacement item with the price it was sold for on the exchange order. */
type ExchangeItem = {
  id: string;
  sku: string;
  productTitle: string;
  variantLabel: string | null;
  quantity: number;
  unitPrice: string;
  lineTotal: string;
};

type RelatedOrder = { id: string; code: string; status: string; lines: LinkedLine[]; exchangeItems?: ExchangeItem[] };

/** Direct parent and direct replacement orders only; no traversal of the wider exchange chain. */
export function ExchangeHistoryTab({
  previousOrder,
  createdOrders,
}: {
  previousOrder: RelatedOrder | null;
  createdOrders: RelatedOrder[];
}) {
  const hasHistory = Boolean(previousOrder) || createdOrders.length > 0;
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="flex items-center gap-2 text-base"><CornerUpLeft className="size-4" /> Direct previous order</CardTitle>
        </CardHeader>
        <CardContent>
          {!previousOrder ? (
            <p className="rounded-md border p-4 text-center text-xs text-muted-foreground">This order has no direct previous exchange order.</p>
          ) : (
            <RelatedOrderCard order={previousOrder} direction="previous" />
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="flex items-center gap-2 text-base"><ArrowLeftRight className="size-4" /> Directly created replacement orders ({createdOrders.length})</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          {createdOrders.length === 0 ? (
            <p className="rounded-md border p-4 text-center text-xs text-muted-foreground">No direct replacement orders were created from this order.</p>
          ) : createdOrders.map((order) => <RelatedOrderCard key={order.id} order={order} direction="replacement" />)}
        </CardContent>
      </Card>
      {hasHistory ? <p className="text-xs text-muted-foreground">Only this order and its directly linked previous/created orders are listed. Open a linked order to see its own direct history.</p> : null}
    </div>
  );
}

function RelatedOrderCard({ order, direction }: { order: RelatedOrder; direction: 'previous' | 'replacement' }) {
  return (
    <div className="space-y-2 rounded-md border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <Badge variant={direction === 'previous' ? 'muted' : 'info'}>{direction === 'previous' ? 'Previous' : 'Replacement'}</Badge>
          <Link href={`/orders/${order.id}`} className="flex items-center gap-1 font-mono font-medium underline underline-offset-2">
            {order.code}<ExternalLink className="size-3" />
          </Link>
        </div>
        <StatusBadge status={order.status} />
      </div>
      {direction === 'replacement' && order.exchangeItems && order.exchangeItems.length > 0 ? (
        <div className="rounded border bg-muted/20 px-2.5 py-2 text-xs">
          <p className="font-medium">
            Exchange items
            <span className="ml-1 font-normal text-muted-foreground">· sold price on this replacement order</span>
          </p>
          <ul className="mt-1 space-y-1">
            {order.exchangeItems.map((item) => (
              <li key={item.id} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                <span className="min-w-0 break-words">
                  {item.productTitle}
                  {item.variantLabel ? <span className="text-muted-foreground"> · {item.variantLabel}</span> : null}
                  <span className="ml-1 font-mono text-[11px] text-muted-foreground">{item.sku}</span>
                </span>
                <span className="shrink-0 tabular-nums">
                  {formatMoney(item.unitPrice)} each
                  {item.quantity > 1 ? <span className="text-muted-foreground"> · {item.quantity} = {formatMoney(item.lineTotal)}</span> : null}
                </span>
              </li>
            ))}
          </ul>
          <p className="mt-1 text-muted-foreground">The replacement item&apos;s own selling price — not the original item&apos;s price or cost.</p>
        </div>
      ) : null}
      {order.lines.length === 0 ? (
        <p className="text-xs text-muted-foreground">No direct source-quantity details are available for this historical link.</p>
      ) : (
        <ul className="divide-y rounded border">
          {order.lines.map((line) => (
            <li key={line.id} className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-2 text-xs">
              <div className="min-w-0">
                <p className="font-mono font-medium">{line.sku}</p>
                <p className="text-muted-foreground">
                  {line.quantity} linked · {line.received} physically received · restocked {line.restocked} · damaged {line.damaged} · outstanding {line.outstanding}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge variant="outline">link {line.linkStatus.replaceAll('_', ' ').toLowerCase()}</Badge>
                <StatusBadge status={line.sourceLineStatus} />
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
