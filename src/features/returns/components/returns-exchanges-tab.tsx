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
  reasonKind: string;
  note: string | null;
  startedByName: string | null;
  startedAt: string;
  receivedAt: string | null;
  outcome: string;
  inspectedByName: string | null;
  inspectedAt: string | null;
};

export type ExchangeRow = {
  id: string;
  quantity: number;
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
  Pending: 'warning',
  Restocked: 'success',
  Damaged: 'destructive',
  Mixed: 'warning',
};

const OUTCOME_LABEL: Record<string, string> = {
  Pending: 'Pending inspection',
  Restocked: 'Restocked',
  Damaged: 'Damaged',
  Mixed: 'Partly restocked',
};

const humanize = (value: string) =>
  value
    .replaceAll('_', ' ')
    .toLowerCase()
    .replace(/^./, (character) => character.toUpperCase());

/**
 * Returns & Exchanges tab (spec 9.5).
 *
 * One table for the returns — line, quantity, reason, note, who started it and
 * when, when it came back, and what inspection decided — and one for the exchange
 * events (section 10), so the whole after-sales story of an order reads in one
 * place.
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
                    <TableHead className="text-right">Qty</TableHead>
                    <TableHead>Reason</TableHead>
                    <TableHead>Note</TableHead>
                    <TableHead>Started</TableHead>
                    <TableHead>Received</TableHead>
                    <TableHead>Inspection</TableHead>
                    <TableHead className="pr-6">Inspected by</TableHead>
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
                      <TableCell className="text-xs">{REASON_LABELS[entry.reasonKind] ?? humanize(entry.reasonKind)}</TableCell>
                      <TableCell className="max-w-[220px] truncate text-xs text-muted-foreground" title={entry.note ?? undefined}>
                        {entry.note ?? '—'}
                      </TableCell>
                      <TableCell className="text-xs">
                        <p>{entry.startedByName ?? '—'}</p>
                        <p className="text-muted-foreground">{formatDateTime(entry.startedAt)}</p>
                      </TableCell>
                      <TableCell className="text-xs">{entry.receivedAt ? formatDateTime(entry.receivedAt) : <span className="text-muted-foreground">In transit</span>}</TableCell>
                      <TableCell>
                        <Badge variant={OUTCOME_VARIANT[entry.outcome] ?? 'muted'}>{OUTCOME_LABEL[entry.outcome] ?? entry.outcome}</Badge>
                      </TableCell>
                      <TableCell className="pr-6 text-xs">
                        {entry.inspectedAt ? (
                          <>
                            <p>{entry.inspectedByName ?? '—'}</p>
                            <p className="text-muted-foreground">{formatDateTime(entry.inspectedAt)}</p>
                          </>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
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
                    <TableHead className="pl-6">Line</TableHead>
                    <TableHead className="text-right">Qty</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Exchange order</TableHead>
                    <TableHead>Original goods back</TableHead>
                    <TableHead className="pr-6">Started by</TableHead>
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
                      <TableCell>
                        <Badge variant="outline">{humanize(link.status)}</Badge>
                      </TableCell>
                      <TableCell className="text-xs">
                        {link.exchangeOrder ? (
                          <Link href={`/orders/${link.exchangeOrder.id}`} className="font-mono underline underline-offset-2">
                            {link.exchangeOrder.code}
                          </Link>
                        ) : (
                          <span className="text-muted-foreground">Not created</span>
                        )}
                      </TableCell>
                      <TableCell className="text-xs">
                        {link.goodsReceivedAt ? formatDateTime(link.goodsReceivedAt) : <span className="text-warning-foreground dark:text-warning">Not received</span>}
                      </TableCell>
                      <TableCell className="pr-6 text-xs">{link.startedByName ?? '—'}</TableCell>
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
