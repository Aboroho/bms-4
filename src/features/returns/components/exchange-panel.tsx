'use client';

import * as React from 'react';
import { ArrowLeftRight, Plus } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { SelectExchangeDialog, type ExchangeEligibleLine } from '@/features/returns/components/exchange-dialogs';
import { ReceiveExchangeGoodsButton } from '@/features/returns/components/receive-exchange-goods-button';

/** Replacement-order creation and physical receipt of linked original goods. */
export function ExchangePanel({
  orderId,
  orderCode,
  lines,
  canStartExchange,
  pendingReceipts,
  canReceiveExchange,
}: {
  orderId: string;
  orderCode: string;
  lines: ExchangeEligibleLine[];
  canStartExchange: boolean;
  pendingReceipts: Array<{
    id: string;
    exchangeOrderCode: string;
    productTitle: string;
    variantLabel: string | null;
    sku: string;
    quantity: number;
    storeId: string;
    storeName: string;
  }>;
  canReceiveExchange: boolean;
}) {
  const eligible = lines.filter((line) => line.eligible > 0);
  const canStart = canStartExchange && eligible.length > 0;

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex flex-wrap items-center gap-2 text-base">
          <ArrowLeftRight className="size-4" /> Create replacement order
          {canStart ? (
            <span className="ml-auto">
              <SelectExchangeDialog
                orderId={orderId}
                orderCode={orderCode}
                lines={eligible}
                trigger={<Button size="sm"><Plus className="size-3.5" /> Select quantities</Button>}
              />
            </span>
          ) : null}
        </CardTitle>
        <CardDescription>
          Select only currently Delivered quantities. The selection remains temporary until a normal, editable replacement order saves; source quantities, links and replacement creation commit together.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-2">
        {eligible.length === 0 ? (
          <p className="rounded-md border p-4 text-center text-xs text-muted-foreground">No delivered quantities are currently available to exchange.</p>
        ) : eligible.map((line) => (
          <div key={line.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2 text-xs">
            <span className="font-mono font-medium">{line.sku}</span>
            <Badge variant="secondary">{line.eligible} eligible unit(s)</Badge>
          </div>
        ))}
        {pendingReceipts.length > 0 ? (
          <div className="space-y-2 border-t pt-3">
            <div>
              <p className="text-sm font-medium">Original goods awaiting receipt</p>
              <p className="text-[11px] text-muted-foreground">Replacement delivery does not close this step. Confirm only after the original goods physically arrive.</p>
            </div>
            {pendingReceipts.map((receipt) => (
              <div key={receipt.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2">
                <div className="min-w-0 text-xs">
                  <p className="font-medium">{receipt.productTitle}{receipt.variantLabel ? ` · ${receipt.variantLabel}` : ''} × {receipt.quantity}</p>
                  <p className="font-mono text-muted-foreground">{receipt.sku} · replacement {receipt.exchangeOrderCode} · receive at {receipt.storeName}</p>
                </div>
                {canReceiveExchange ? (
                  <ReceiveExchangeGoodsButton
                    exchangeLinkId={receipt.id}
                    exchangeOrderCode={receipt.exchangeOrderCode}
                    productTitle={receipt.productTitle}
                    variantLabel={receipt.variantLabel}
                    sku={receipt.sku}
                    quantity={receipt.quantity}
                    storeId={receipt.storeId}
                    storeName={receipt.storeName}
                  />
                ) : (
                  <Badge variant="outline">Exchanges manage permission required</Badge>
                )}
              </div>
            ))}
          </div>
        ) : null}
        <p className="text-[11px] text-muted-foreground">Exchange relationships and receipt history are also listed in Exchange History and Return &amp; Delivery.</p>
      </CardContent>
    </Card>
  );
}
