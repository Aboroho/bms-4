'use client';

import * as React from 'react';
import { ArrowLeftRight, Plus } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { SelectExchangeDialog, type ExchangeEligibleLine } from '@/features/returns/components/exchange-dialogs';

/** Selection and normal replacement-order creation only; history/receipt are separate tabs. */
export function ExchangePanel({
  orderId,
  orderCode,
  lines,
  canStartExchange,
}: {
  orderId: string;
  orderCode: string;
  lines: ExchangeEligibleLine[];
  canStartExchange: boolean;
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
        <p className="text-[11px] text-muted-foreground">Existing exchange relationships and their receipt history are shown only in Exchange History and Return &amp; Delivery.</p>
      </CardContent>
    </Card>
  );
}
