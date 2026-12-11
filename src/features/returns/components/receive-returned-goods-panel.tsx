'use client';

import * as React from 'react';
import Link from 'next/link';
import { PackageCheck, RotateCcw } from 'lucide-react';
import { formatDateTime } from '@/lib/dates';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { MarkReturnedDialog, type ExpectedReturn } from '@/features/returns/components/mark-returned-dialog';
import { ReceiveExchangeGoodsDialog } from '@/features/returns/components/exchange-dialogs';

export type ExchangeReceiptGroup = {
  originalOrderId: string;
  originalOrderCode: string;
  links: Array<{
    id: string;
    quantity: number;
    received: number;
    restocked: number;
    damaged: number;
    outstanding: number;
    productTitle: string;
    sku: string;
    receipts: Array<{ id: string; quantity: number; disposition: string; receivedAt: string; receivedByName: string | null; note: string | null }>;
  }>;
};

/** Physical return receipts and exchange-original receipts live only here. */
export function ReceiveReturnedGoodsPanel({
  defaultStoreId,
  stores,
  returnEntries,
  exchangeGroups,
  canReceiveReturns,
  canReceiveExchanges,
}: {
  defaultStoreId: string;
  stores: Array<{ id: string; name: string }>;
  returnEntries: ExpectedReturn[];
  exchangeGroups: ExchangeReceiptGroup[];
  canReceiveReturns: boolean;
  canReceiveExchanges: boolean;
}) {
  const pendingReturns = returnEntries.filter((entry) => entry.actionQuantity > 0);
  const pendingExchangeGroups = exchangeGroups.filter((group) => group.links.some((link) => link.outstanding > 0));

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex flex-wrap items-center gap-2 text-base">
            <RotateCcw className="size-4" /> Customer returns
            {canReceiveReturns && pendingReturns.length > 0 ? (
              <span className="ml-auto">
                <MarkReturnedDialog
                  defaultStoreId={defaultStoreId}
                  stores={stores}
                  entries={pendingReturns}
                  trigger={<Button size="sm"><PackageCheck className="size-3.5" /> Receive returned goods</Button>}
                />
              </span>
            ) : null}
          </CardTitle>
          <CardDescription>Record only what physically arrived. Each receipt is dispositioned to sellable or damaged stock in the same transaction.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          {returnEntries.length === 0 ? (
            <p className="rounded-lg border bg-card p-4 text-center text-xs text-muted-foreground">No expected return receipts.</p>
          ) : (
            returnEntries.map((entry) => (
              <div key={entry.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-card px-3 py-2 text-xs">
                <div className="min-w-0">
                  <p className="font-medium">{entry.productTitle} <span className="font-mono text-muted-foreground">{entry.code}</span></p>
                  <p className="text-muted-foreground">Expected {entry.expected} · received {entry.received} · restocked {entry.restocked} · damaged {entry.damaged}</p>
                  {entry.dispositionPending > 0 ? <p className="text-warning-foreground dark:text-warning">{entry.dispositionPending} legacy received unit(s) still need disposition</p> : null}
                </div>
                <Badge variant={entry.actionQuantity > 0 ? 'warning' : entry.damaged === entry.expected && entry.expected > 0 ? 'destructive' : 'success'}>
                  {entry.actionQuantity > 0
                    ? `${entry.actionQuantity} outstanding`
                    : entry.damaged === entry.expected && entry.expected > 0
                      ? 'Damaged'
                      : entry.restocked === entry.expected
                        ? 'Restocked'
                        : entry.restocked > 0 && entry.damaged > 0
                          ? 'Mixed disposition'
                          : 'Received'}
                </Badge>
              </div>
            ))
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-base"><PackageCheck className="size-4" /> Original goods for exchanges</CardTitle>
          <CardDescription>Replacement delivery does not count as receipt of the original item. Goods received here update the original exchange quantities and stock ledger.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {exchangeGroups.length === 0 ? (
            <p className="rounded-lg border bg-card p-4 text-center text-xs text-muted-foreground">No linked original exchange goods to receive.</p>
          ) : (
            exchangeGroups.map((group) => (
              <div key={group.originalOrderId} className="space-y-2 rounded-lg border bg-card p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs font-medium">
                    Original order{' '}
                    <Link href={`/orders/${group.originalOrderId}`} className="font-mono underline underline-offset-2">{group.originalOrderCode}</Link>
                  </p>
                  {canReceiveExchanges && group.links.some((link) => link.outstanding > 0) ? (
                    <ReceiveExchangeGoodsDialog
                      defaultStoreId={defaultStoreId}
                      stores={stores}
                      links={group.links}
                      trigger={<Button size="sm" variant="outline"><PackageCheck className="size-3.5" /> Receive original goods</Button>}
                    />
                  ) : null}
                </div>
                {group.links.map((link) => (
                  <div key={link.id} className="space-y-1 border-t pt-2 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="min-w-0">
                        <span className="font-medium">{link.productTitle}</span>
                        <span className="ml-1 font-mono text-muted-foreground">{link.sku}</span>
                        <span className="ml-2 text-muted-foreground">×{link.quantity}</span>
                      </span>
                      <span className="tabular-nums text-muted-foreground">
                        received {link.received} · restocked {link.restocked} · damaged {link.damaged} · outstanding {link.outstanding}
                      </span>
                    </div>
                    {link.receipts.length > 0 ? (
                      <ul className="space-y-1 border-l-2 pl-2 text-muted-foreground">
                        {link.receipts.map((receipt) => (
                          <li key={receipt.id} className="flex flex-wrap justify-between gap-2">
                            <span>{receipt.quantity} · {receipt.disposition.replaceAll('_', ' ').toLowerCase()}{receipt.note ? ` · ${receipt.note}` : ''}</span>
                            <span>{receipt.receivedByName ?? 'System'} · {formatDateTime(receipt.receivedAt)}</span>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </div>
                ))}
              </div>
            ))
          )}
          {pendingExchangeGroups.length === 0 && exchangeGroups.length > 0 ? (
            <p className="text-center text-xs text-muted-foreground">All linked original exchange goods are accounted for.</p>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}
