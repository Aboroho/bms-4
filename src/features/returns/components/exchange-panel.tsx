'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { toast } from 'sonner';
import { ArrowLeftRight, Plus, X } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { Input } from '@/components/ui/input';
import { StatusBadge } from '@/components/shared/status-badge';
import { cancelExchangeAction } from '@/features/returns/actions';
import { SelectExchangeDialog, type ExchangeEligibleLine } from '@/features/returns/components/exchange-dialogs';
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

/** Exchange selection and relationship history. Physical receiving is on its own tab. */
export function ExchangePanel({
  orderId,
  orderCode,
  lines,
  links,
  canManageExchanges,
  canStartExchange,
}: {
  orderId: string;
  orderCode: string;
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
  const canStart = canStartExchange && lines.some((line) => line.eligible > 0);

  const cancelLegacySelection = (event: React.FormEvent) => {
    event.preventDefault();
    if (!cancelTarget || cancelTarget.exchangeOrder) return;
    startTransition(async () => {
      const result = await cancelExchangeAction({ exchangeLinkId: cancelTarget.id, reason: cancelReason });
      if (result.ok) {
        toast.success('Legacy selection cancelled — the units are available again.');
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
          <ArrowLeftRight className="size-4" /> Exchange
          {canStart ? (
            <span className="ml-auto">
              <SelectExchangeDialog
                orderId={orderId}
                orderCode={orderCode}
                lines={lines}
                trigger={
                  <Button size="sm" disabled={pending}>
                    <Plus className="size-3.5" /> Select items
                  </Button>
                }
              />
            </span>
          ) : null}
        </CardTitle>
        <CardDescription>
          Selection is temporary. The replacement is priced as a normal order, and the exact original quantities are linked only after that order saves successfully. Receiving original goods is separate from replacement delivery.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-2">
        {links.length === 0 ? (
          <p className="rounded-lg border bg-card p-4 text-center text-xs text-muted-foreground">No exchange relationships on this order.</p>
        ) : (
          links.map((link) => (
            <div key={link.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-card px-3 py-2 text-xs">
              <div className="min-w-0">
                <p className="flex flex-wrap items-center gap-1.5">
                  <Badge variant={link.status === 'EXCHANGED' && link.outstanding > 0 ? 'warning' : 'outline'}>
                    {link.status === 'EXCHANGED' && link.outstanding > 0 ? 'Goods not fully received' : humanize(link.status)}
                  </Badge>
                  <span className="font-medium">{link.productTitle}</span>
                  <span className="font-mono text-[11px] text-muted-foreground">{link.sku}</span>
                  <span className="text-muted-foreground">×{link.quantity}</span>
                  {link.exchangeOrder ? (
                    <Link href={`/orders/${link.exchangeOrder.id}`} className="font-mono underline underline-offset-2">
                      {link.exchangeOrder.code}
                    </Link>
                  ) : null}
                </p>
                <p className="text-muted-foreground">
                  Original goods: expected {link.quantity}, received {link.goodsReceivedQuantity}, restocked {link.goodsRestockedQuantity}, damaged {link.goodsDamagedQuantity}, outstanding {link.outstanding}
                  {link.goodsReceivedAt ? ` · first received ${formatDateTime(link.goodsReceivedAt)}` : ''}
                  {!link.exchangeOrder && link.status !== 'CANCELLED' ? ' · legacy selection has no replacement order' : ''}
                </p>
              </div>
              <div className="flex items-center gap-1.5">
                {link.exchangeOrder ? <StatusBadge status={link.exchangeOrder.internalStatus} /> : null}
                {canManageExchanges && !link.exchangeOrder && link.status !== 'CANCELLED' && !link.goodsReceivedAt ? (
                  <Button size="sm" variant="outline" onClick={() => { setCancelTarget(link); setCancelReason(''); }} disabled={pending}>
                    <X className="size-3.5" /> Cancel legacy selection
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
        title="Cancel this legacy selection?"
        description="This only removes a selection left by an older workflow. New selections are temporary until a replacement order is saved."
        footer={
          <>
            <Button type="button" variant="outline" onClick={() => setCancelTarget(null)} disabled={pending}>
              Keep it
            </Button>
            <Button form={formId} type="submit" variant="destructive" loading={pending} disabled={cancelReason.trim().length < 5}>
              Cancel selection
            </Button>
          </>
        }
      >
        <form id={formId} onSubmit={cancelLegacySelection} className="space-y-1.5">
          <label htmlFor="cancel-exchange-reason" className="text-xs font-medium">Reason</label>
          <Input
            id="cancel-exchange-reason"
            value={cancelReason}
            onChange={(event) => setCancelReason(event.target.value)}
            minLength={5}
            maxLength={500}
            required
            placeholder="Why is the legacy selection being cancelled?"
          />
        </form>
      </ResponsiveDialog>
    </Card>
  );
}
