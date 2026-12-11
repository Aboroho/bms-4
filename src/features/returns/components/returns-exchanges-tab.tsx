'use client';

import * as React from 'react';
import Link from 'next/link';
import { ArrowLeftRight, RotateCcw } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { formatDateTime } from '@/lib/dates';

export type ReturnRow = {
  id: string;
  code: string;
  productTitle: string;
  variantLabel: string | null;
  sku: string;
  quantity: number;
  received: number;
  restocked: number;
  damaged: number;
  outstanding: number;
  dispositionOutstanding: number;
  reasonKind: string;
  note: string | null;
  startedByName: string | null;
  startedAt: string;
  receivedAt: string | null;
  outcome: string;
};

export type ExchangeRow = {
  id: string;
  quantity: number;
  received: number;
  restocked: number;
  damaged: number;
  outstanding: number;
  status: string;
  productTitle: string;
  variantLabel: string | null;
  sku: string;
  startedByName: string | null;
  goodsReceivedAt: string | null;
  exchangeOrder: { id: string; code: string; internalStatus: string } | null;
};

const REASON_LABELS: Record<string, string> = {
  CUSTOMER_REJECTED: 'Customer rejected',
  WRONG_SIZE: 'Wrong size',
  DEFECTIVE: 'Defective',
  WRONG_ITEM: 'Wrong item',
  COURIER_RETURN: 'Courier return or not received',
  OTHER: 'Other',
};

const OUTCOME_VARIANT: Record<string, 'muted' | 'success' | 'destructive' | 'warning'> = {
  'Not received': 'warning',
  'Partially received': 'warning',
  'Legacy disposition pending': 'warning',
  Received: 'success',
  Restocked: 'success',
  Damaged: 'destructive',
  Mixed: 'warning',
};

const humanize = (value: string) =>
  value
    .replaceAll('_', ' ')
    .toLowerCase()
    .replace(/^./, (character) => character.toUpperCase());

/**
 * Returns & Exchanges tab (spec 9.5).
 *
 * One table for expected/received/dispositioned return quantities and one for
 * exchange originals, keeping replacement delivery separate from goods receipt.
 */
export function ReturnsExchangesTab({ returns, exchanges }: { returns: ReturnRow[]; exchanges: ExchangeRow[] }) {
  return (
    <div className="space-y-3">
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="flex items-center gap-2 text-sm">
            <RotateCcw className="size-4" /> Returns ({returns.length})
          </CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          {returns.length === 0 ? (
            <p className="px-6 pb-4 text-xs text-muted-foreground">No returns recorded for this order.</p>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow className="bg-muted/40 hover:bg-muted/40">
                    <TableHead className="pl-6">Line</TableHead>
                    <TableHead className="text-right">Expected</TableHead>
                    <TableHead className="text-right">Received</TableHead>
                    <TableHead className="text-right">Restocked</TableHead>
                    <TableHead className="text-right">Damaged</TableHead>
                    <TableHead className="text-right">Outstanding</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Reason</TableHead>
                    <TableHead>Note</TableHead>
                    <TableHead className="pr-6">Started</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {returns.map((entry) => (
                    <TableRow key={entry.id}>
                      <TableCell className="pl-6">
                        <p className="text-sm">{entry.productTitle}</p>
                        <p className="font-mono text-[11px] text-muted-foreground">
                          {entry.sku}
                          {entry.variantLabel ? ` · ${entry.variantLabel}` : ''}
                        </p>
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{entry.quantity}</TableCell>
                      <TableCell className="text-right tabular-nums">{entry.received}</TableCell>
                      <TableCell className="text-right tabular-nums">{entry.restocked}</TableCell>
                      <TableCell className="text-right tabular-nums">{entry.damaged}</TableCell>
                      <TableCell className="text-right tabular-nums">
                        {entry.outstanding}
                        {entry.dispositionOutstanding > 0 ? (
                          <p className="text-[10px] text-warning-foreground dark:text-warning">{entry.dispositionOutstanding} legacy to disposition</p>
                        ) : null}
                      </TableCell>
                      <TableCell>
                        <Badge variant={OUTCOME_VARIANT[entry.outcome] ?? 'muted'}>{entry.outcome}</Badge>
                      </TableCell>
                      <TableCell className="text-xs">{REASON_LABELS[entry.reasonKind] ?? humanize(entry.reasonKind)}</TableCell>
                      <TableCell className="max-w-[220px] whitespace-normal break-words text-xs text-muted-foreground">
                        {entry.note ?? '—'}
                      </TableCell>
                      <TableCell className="pr-6 text-xs">
                        <p>{entry.startedByName ?? '—'}</p>
                        <p className="text-muted-foreground">{formatDateTime(entry.startedAt)}</p>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="flex items-center gap-2 text-sm">
            <ArrowLeftRight className="size-4" /> Exchange events ({exchanges.length})
          </CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          {exchanges.length === 0 ? (
            <p className="px-6 pb-4 text-xs text-muted-foreground">No exchanges on this order.</p>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow className="bg-muted/40 hover:bg-muted/40">
                    <TableHead className="pl-6">Original line</TableHead>
                    <TableHead className="text-right">Expected</TableHead>
                    <TableHead className="text-right">Received</TableHead>
                    <TableHead className="text-right">Restocked</TableHead>
                    <TableHead className="text-right">Damaged</TableHead>
                    <TableHead className="text-right">Outstanding</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="pr-6">Replacement order</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {exchanges.map((link) => (
                    <TableRow key={link.id}>
                      <TableCell className="pl-6">
                        <p className="text-sm">{link.productTitle}</p>
                        <p className="font-mono text-[11px] text-muted-foreground">
                          {link.sku}
                          {link.variantLabel ? ` · ${link.variantLabel}` : ''}
                        </p>
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{link.quantity}</TableCell>
                      <TableCell className="text-right tabular-nums">{link.received}</TableCell>
                      <TableCell className="text-right tabular-nums">{link.restocked}</TableCell>
                      <TableCell className="text-right tabular-nums">{link.damaged}</TableCell>
                      <TableCell className="text-right tabular-nums">{link.outstanding}</TableCell>
                      <TableCell>
                        <Badge variant={link.status === 'EXCHANGED' && link.outstanding > 0 ? 'warning' : 'outline'}>
                          {link.status === 'EXCHANGED' && link.outstanding > 0 ? 'Exchanged — Good Not Received' : humanize(link.status)}
                        </Badge>
                      </TableCell>
                      <TableCell className="pr-6 text-xs">
                        {link.exchangeOrder ? (
                          <Link href={`/orders/${link.exchangeOrder.id}`} className="font-mono underline underline-offset-2">
                            {link.exchangeOrder.code}
                          </Link>
                        ) : (
                          <span className="text-muted-foreground">Not created</span>
                        )}
                        {link.goodsReceivedAt ? <p className="text-muted-foreground">first original receipt {formatDateTime(link.goodsReceivedAt)}</p> : null}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
