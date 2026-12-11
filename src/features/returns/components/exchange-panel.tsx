'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { toast } from 'sonner';
import { ArrowLeftRight, PackageCheck, Plus, X } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { Input } from '@/components/ui/input';
import { StatusBadge } from '@/components/shared/status-badge';
import { cancelExchangeAction } from '@/features/returns/actions';
import { ReceiveExchangeGoodsDialog, SelectExchangeDialog, type ExchangeEligibleLine } from '@/features/returns/components/exchange-dialogs';
import { formatDateTime } from '@/lib/dates';

type LinkRow = {
  id: string;
  quantity: number;
  status: string;
  originalLineId: string;
  productTitle: string;
  sku: string;
  goodsReceivedQuantity: number;
  goodsRestockedQuantity: number;
  goodsDamagedQuantity: number;
  outstanding: number;
  goodsReceivedAt: string | null;
  exchangeOrder: { id: string; code: string; internalStatus: string } | null;
};

const humanize = (value: string) =>
  value
    .replaceAll('_', ' ')
    .toLowerCase()
    .replace(/^./, (character) => character.toUpperCase());

/**
 * Exchanges on the order page (spec 10).
 *
 *   1. Select the original items (10.1) — the dialog leads straight into the
 *      normal create-order form, prefilled for this exchange (10.2).
 *   2. Receive original goods partially, with restock/damage disposition recorded
 *      in the same action (10.3).
 *   3. Replacement delivery is tracked independently from original-item receipt.
 */
export function ExchangePanel({
  orderId,
  orderCode,
  defaultStoreId,
  stores,
  lines,
  links,
  canManageExchanges,
  canStartExchange,
}: {
  orderId: string;
  orderCode: string;
  defaultStoreId: string;
  stores: Array<{ id: string; name: string }>;
  lines: ExchangeEligibleLine[];
  links: LinkRow[];
  canManageExchanges: boolean;
  canStartExchange: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  const [cancelTarget, setCancelTarget] = React.useState<LinkRow | null>(null);
  const [cancelReason, setCancelReason] = React.useState('');
  const formId = React.useId();

  const openLinks = links.filter((link) => link.outstanding > 0 && link.status !== 'CANCELLED');
  const canStart = canStartExchange && lines.some((line) => line.eligible > 0);

  const cancel = (event: React.FormEvent) => {
    event.preventDefault();
    if (!cancelTarget || cancelTarget.exchangeOrder) return;
    startTransition(async () => {
      // The link-level cancel only covers selections without an order; once an
      // order exists, cancelling it is what releases the units (10.4).
      const result = await cancelExchangeAction({ exchangeLinkId: cancelTarget.id, reason: cancelReason });
      if (result.ok) {
        toast.success('Exchange cancelled — the units are Delivered again.');
        setCancelTarget(null);
        router.refresh();
      } else {
        toast.error(result.error);
      }
    });
  };

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex flex-wrap items-center gap-2 text-base">
          <ArrowLeftRight className="size-4" /> Exchanges
          <span className="ml-auto flex flex-wrap gap-1.5">
            {canManageExchanges && openLinks.length > 0 ? (
              <ReceiveExchangeGoodsDialog
                defaultStoreId={defaultStoreId}
                stores={stores}
                links={openLinks.map((link) => ({
                  id: link.id,
                  quantity: link.quantity,
                  received: link.goodsReceivedQuantity,
                  restocked: link.goodsRestockedQuantity,
                  damaged: link.goodsDamagedQuantity,
                  outstanding: link.outstanding,
                  productTitle: link.productTitle,
                  sku: link.sku,
                }))}
                trigger={
                  <Button size="sm" variant="outline" disabled={pending}>
                    <PackageCheck className="size-3.5" /> Receive exchanged goods
                  </Button>
                }
              />
            ) : null}
            {canStart ? (
              <SelectExchangeDialog
                orderId={orderId}
                orderCode={orderCode}
                lines={lines}
                trigger={
                  <Button size="sm" disabled={pending}>
                    <Plus className="size-3.5" /> Exchange
                  </Button>
                }
              />
            ) : null}
          </span>
        </CardTitle>
        <CardDescription>
          An exchange is an ordinary new order linked to this one. The customer pays for the new items at their normal price; the returned item is not
          credited.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-2">
        {links.length === 0 ? (
          <p className="rounded-lg border bg-card p-4 text-center text-xs text-muted-foreground">No exchanges on this order.</p>
        ) : (
          links.map((link) => (
            <div key={link.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-card px-3 py-2 text-xs">
              <div className="min-w-0">
                <p className="flex flex-wrap items-center gap-1.5">
                  <Badge variant={link.status === 'EXCHANGED' && link.outstanding > 0 ? 'warning' : 'outline'}>
                    {link.status === 'EXCHANGED' && link.outstanding > 0 ? 'Exchanged — Good Not Received' : humanize(link.status)}
                  </Badge>
                  <span className="font-medium">{link.productTitle}</span>
                  <span className="text-muted-foreground">×{link.quantity}</span>
                  {link.exchangeOrder ? (
                    <Link href={`/orders/${link.exchangeOrder.id}`} className="font-mono underline underline-offset-2">
                      {link.exchangeOrder.code}
                    </Link>
                  ) : null}
                </p>
                <p className="text-muted-foreground">
                  Original goods: expected {link.quantity}, received {link.goodsReceivedQuantity}, restocked {link.goodsRestockedQuantity},
                  damaged {link.goodsDamagedQuantity}, outstanding {link.outstanding}
                  {link.goodsReceivedAt ? ` · first received ${formatDateTime(link.goodsReceivedAt)}` : ''}
                  {!link.exchangeOrder && link.status !== 'CANCELLED' ? ' · waiting for the replacement order' : ''}
                </p>
              </div>
              <div className="flex items-center gap-1.5">
                {link.exchangeOrder ? <StatusBadge status={link.exchangeOrder.internalStatus} /> : null}
                {link.status !== 'CANCELLED' && link.status !== 'EXCHANGED' && !link.exchangeOrder && !link.goodsReceivedAt ? (
                  <Button size="sm" variant="outline" onClick={() => { setCancelTarget(link); setCancelReason(''); }} disabled={pending}>
                    <X className="size-3.5" /> Cancel
                  </Button>
                ) : null}
                {!link.exchangeOrder && link.status !== 'CANCELLED' && link.status !== 'EXCHANGED' ? (
                  <Button size="sm" variant="outline" asChild>
                    <Link href={`/orders/new?exchange=${orderId}&links=${link.id}`}>Create order</Link>
                  </Button>
                ) : null}
              </div>
            </div>
          ))
        )}
      </CardContent>

      <ResponsiveDialog
        open={Boolean(cancelTarget)}
        onOpenChange={(open) => { if (!open) setCancelTarget(null); }}
        title="Cancel this exchange?"
        description="The selected units go back to Delivered. This cannot be undone."
        footer={
          <>
            <Button type="button" variant="outline" onClick={() => setCancelTarget(null)} disabled={pending}>
              Keep it
            </Button>
            <Button form={formId} type="submit" variant="destructive" loading={pending} disabled={cancelReason.trim().length < 5}>
              Cancel exchange
            </Button>
          </>
        }
      >
        <form id={formId} onSubmit={cancel} className="space-y-1.5">
          <label htmlFor="cancel-exchange-reason" className="text-xs font-medium">
            Reason
          </label>
          <Input
            id="cancel-exchange-reason"
            value={cancelReason}
            onChange={(event) => setCancelReason(event.target.value)}
            minLength={5}
            maxLength={500}
            required
            placeholder="Why is the exchange being cancelled?"
          />
        </form>
      </ResponsiveDialog>
    </Card>
  );
}
