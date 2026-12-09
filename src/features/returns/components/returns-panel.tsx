'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { ClipboardCheck, PackageCheck, Plus, Receipt, RotateCcw } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { StatusBadge } from '@/components/shared/status-badge';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { recordRefundAction } from '@/features/returns/actions';
import { InspectDialog } from '@/features/returns/components/inspect-dialog';
import { MarkReturnedDialog } from '@/features/returns/components/mark-returned-dialog';
import { StartReturnDialog, type ReturnableLine } from '@/features/returns/components/start-return-dialog';
import { formatMoney } from '@/lib/money';
import { formatDateTime } from '@/lib/dates';

type Line = {
  id: string;
  productTitle: string;
  variantLabel: string | null;
  sku: string;
  quantity: number;
  unitPrice: string;
  returnedQuantity: number;
  restockedQuantity: number;
  damagedQuantity: number;
  exchangedQuantity: number;
  returnable: number;
  pendingInspection: number;
  inspectionStatus: string;
  splitFromPosition: number | null;
};

type Entry = {
  id: string;
  code: string;
  orderLineId: string;
  quantity: number;
  reasonKind: string;
  status: string;
  receivedAt: string | null;
  inspectedAt: string | null;
  restockedQuantity: number;
  damagedQuantity: number;
  note: string | null;
  createdAt: string;
  actorName: string | null;
};

type Refund = { id: string; code: string; amount: string; method: string; reasonKind: string; refundDate: string; isOverride: boolean; note: string | null; actorName: string | null };

const METHODS = [
  ['CASH', 'Cash'],
  ['BKASH', 'bKash'],
  ['NAGAD', 'Nagad'],
  ['BANK_TRANSFER', 'Bank transfer'],
  ['OTHER', 'Other'],
] as const;

const REFUND_REASONS = [
  ['RETURNED_ITEM', 'Returned item'],
  ['PRICE_ADJUSTMENT', 'Price adjustment'],
  ['EXCHANGE_SETTLEMENT', 'Exchange difference'],
  ['EXCHANGE_GOODS_NOT_RETURNED', 'Exchange goods not returned'],
  ['OTHER', 'Other'],
] as const;

const humanize = (value: string) =>
  value
    .replaceAll('_', ' ')
    .toLowerCase()
    .replace(/^./, (character) => character.toUpperCase());

/**
 * Returns on the order page (spec 9).
 *
 * All return work happens here, on the original order:
 *
 *   Start Return   — line menu, or Return Entire Order for the whole parcel (9.1)
 *   Mark Returned  — the parcel is physically back, goods go to quarantine (9.3)
 *   Inspect        — restocked or damaged, with the cost consequence stated (9.4)
 *
 * Refunds stay a separate decision, recorded against collected money.
 */
export function ReturnsPanel({
  orderId,
  orderCode,
  storeName,
  lines,
  entries,
  refunds,
  paid,
  refunded,
  refundable,
  canManageReturns,
  canInspect,
  canRefund,
  canOverrideRefund,
  canStartReturn,
  canRefundOrder,
}: {
  orderId: string;
  orderCode: string;
  storeName: string;
  lines: Line[];
  entries: Entry[];
  refunds: Refund[];
  paid: string;
  refunded: string;
  refundable: string;
  canManageReturns: boolean;
  canInspect: boolean;
  canRefund: boolean;
  canOverrideRefund: boolean;
  canStartReturn: boolean;
  canRefundOrder: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  const [refundOpen, setRefundOpen] = React.useState(false);
  const [refundAmount, setRefundAmount] = React.useState(refundable);
  const [refundMethod, setRefundMethod] = React.useState('CASH');
  const [refundReason, setRefundReason] = React.useState('RETURNED_ITEM');
  const [refundNote, setRefundNote] = React.useState('');
  const [overrideReason, setOverrideReason] = React.useState('');

  const returnableLines: ReturnableLine[] = lines
    .filter((line) => line.returnable > 0)
    .map((line) => ({
      id: line.id,
      productTitle: line.productTitle,
      variantLabel: line.variantLabel,
      sku: line.sku,
      returnable: line.returnable,
      quantity: line.quantity,
    }));

  const inTransit = entries
    .filter((entry) => !entry.receivedAt && entry.status !== 'CANCELLED')
    .map((entry) => ({
      id: entry.id,
      code: entry.code,
      quantity: entry.quantity,
      productTitle: lines.find((line) => line.id === entry.orderLineId)?.productTitle ?? 'item',
    }));

  const pendingLines = lines
    .filter((line) => line.pendingInspection > 0)
    .map((line) => ({
      id: line.id,
      productTitle: line.productTitle,
      variantLabel: line.variantLabel,
      sku: line.sku,
      pending: line.pendingInspection,
    }));

  const returnable = lines.filter((line) => line.returnable > 0);
  const canReturnEntireOrder = canStartReturn && returnable.length > 0;

  const run = (task: () => Promise<void>) =>
    startTransition(async () => {
      await task();
      router.refresh();
    });

  const submitRefund = (event: React.FormEvent) => {
    event.preventDefault();
    run(async () => {
      const result = await recordRefundAction({
        orderId,
        amount: refundAmount,
        method: refundMethod,
        reasonKind: refundReason,
        refundDate: null,
        note: refundNote,
        orderLineId: null,
        overrideReason: overrideReason || null,
      });
      if (result.ok) {
        toast.success(`Refund ${result.data.code} recorded.`);
        setRefundOpen(false);
        setRefundNote('');
        setOverrideReason('');
      } else {
        toast.error(result.error);
      }
    });
  };

  const overCap = Number(refundAmount) > Number(refundable);

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex flex-wrap items-center gap-2 text-base">
          <RotateCcw className="size-4" /> Returns
          <span className="ml-auto flex flex-wrap gap-1.5">
            {canManageReturns && inTransit.length > 0 ? (
              <MarkReturnedDialog
                storeName={storeName}
                entries={inTransit}
                trigger={
                  <Button size="sm" variant="outline" disabled={pending}>
                    <PackageCheck className="size-3.5" /> Mark returned
                  </Button>
                }
              />
            ) : null}
            {canInspect && pendingLines.length > 0 ? (
              <InspectDialog
                orderId={orderId}
                storeName={storeName}
                lines={pendingLines}
                trigger={
                  <Button size="sm" variant="outline" disabled={pending}>
                    <ClipboardCheck className="size-3.5" /> Inspect ({pendingLines.reduce((total, line) => total + line.pending, 0)})
                  </Button>
                }
              />
            ) : null}
            {canReturnEntireOrder ? (
              <StartReturnDialog
                orderId={orderId}
                orderCode={orderCode}
                lines={returnableLines}
                wholeOrder
                trigger={
                  <Button size="sm" disabled={pending}>
                    <RotateCcw className="size-3.5" /> Return entire order
                  </Button>
                }
              />
            ) : null}
            {canRefund && canRefundOrder ? (
              <Button size="sm" variant="secondary" onClick={() => { setRefundAmount(refundable); setRefundOpen(true); }} disabled={pending}>
                <Receipt className="size-3.5" /> Record refund
              </Button>
            ) : null}
          </span>
        </CardTitle>
        <CardDescription>
          Collected {formatMoney(paid)} · refunded {formatMoney(refunded)} · still refundable{' '}
          <span className="font-medium text-foreground">{formatMoney(refundable)}</span>
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid gap-2 sm:grid-cols-2">
          {lines.map((line) => (
            <div key={line.id} className="rounded-lg border bg-muted/20 p-2.5 text-xs">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate font-medium text-foreground">{line.productTitle}</p>
                  <p className="text-muted-foreground">
                    {line.variantLabel ? `${line.variantLabel} · ` : ''}
                    <span className="font-mono">{line.sku}</span>
                  </p>
                </div>
                {canManageReturns && line.returnable > 0 ? (
                  <StartReturnDialog
                    orderId={orderId}
                    orderCode={orderCode}
                    lines={[
                      {
                        id: line.id,
                        productTitle: line.productTitle,
                        variantLabel: line.variantLabel,
                        sku: line.sku,
                        returnable: line.returnable,
                        quantity: line.quantity,
                      },
                    ]}
                    trigger={
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button size="sm" variant="ghost" className="h-7 px-2" aria-label={`Actions for ${line.productTitle}`}>
                            <Plus className="size-3.5" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuLabel>Start Return</DropdownMenuLabel>
                          <DropdownMenuItem onSelect={(event) => event.preventDefault()}>
                            <span className="text-xs">Open the return dialog for this line</span>
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    }
                  />
                ) : null}
              </div>
              <div className="mt-1.5 flex flex-wrap gap-1">
                <Badge variant="outline">ordered {line.quantity}</Badge>
                {line.splitFromPosition ? <Badge variant="muted">split from line {line.splitFromPosition}</Badge> : null}
                {line.returnedQuantity > 0 ? <Badge variant="muted">returned {line.returnedQuantity}</Badge> : null}
                {line.pendingInspection > 0 ? <Badge variant="warning">pending inspection {line.pendingInspection}</Badge> : null}
                {line.restockedQuantity > 0 ? <Badge variant="success">restocked {line.restockedQuantity}</Badge> : null}
                {line.damagedQuantity > 0 ? <Badge variant="destructive">damaged {line.damagedQuantity}</Badge> : null}
                {line.exchangedQuantity > 0 ? <Badge variant="info">exchanged {line.exchangedQuantity}</Badge> : null}
                {line.returnable > 0 ? <Badge variant="secondary">{line.returnable} returnable</Badge> : null}
              </div>
            </div>
          ))}
        </div>

        <div className="space-y-2">
          <p className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <PackageCheck className="size-3.5" /> Return entries ({entries.length})
          </p>
          {entries.length === 0 ? (
            <p className="rounded-lg border bg-card p-4 text-center text-xs text-muted-foreground">No returns recorded for this order.</p>
          ) : (
            entries.map((entry) => {
              const remaining = entry.quantity - entry.restockedQuantity - entry.damagedQuantity;
              const line = lines.find((candidate) => candidate.id === entry.orderLineId);
              return (
                <div key={entry.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-card px-3 py-2 text-xs">
                  <div className="min-w-0">
                    <p className="flex items-center gap-1.5">
                      <span className="font-mono font-medium">{entry.code}</span>
                      <StatusBadge status={entry.status} />
                      {!entry.receivedAt ? <Badge variant="warning">in transit back</Badge> : null}
                      {line?.splitFromPosition ? <Badge variant="muted">split line</Badge> : null}
                    </p>
                    <p className="truncate text-muted-foreground">
                      {humanize(entry.reasonKind)} · {line?.productTitle ?? 'item'} · qty {entry.quantity}
                      {entry.actorName ? ` · started by ${entry.actorName}` : ''}
                      {entry.receivedAt ? ` · received ${formatDateTime(entry.receivedAt)}` : ''}
                      {entry.receivedAt && remaining > 0 ? ` · ${remaining} to inspect` : ''}
                    </p>
                    {entry.note ? <p className="truncate text-[11px] text-muted-foreground">Note: {entry.note}</p> : null}
                  </div>
                  {!entry.receivedAt && canManageReturns ? (
                    <MarkReturnedDialog
                      storeName={storeName}
                      entries={[{ id: entry.id, code: entry.code, quantity: entry.quantity, productTitle: line?.productTitle ?? 'item' }]}
                      trigger={
                        <Button size="sm" variant="outline" disabled={pending}>
                          <PackageCheck className="size-3.5" /> Mark returned
                        </Button>
                      }
                    />
                  ) : null}
                </div>
              );
            })
          )}
        </div>

        <div className="space-y-2">
          <p className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <Receipt className="size-3.5" /> Refunds ({refunds.length})
          </p>
          {refunds.length === 0 ? (
            <p className="rounded-lg border bg-card p-4 text-center text-xs text-muted-foreground">No refunds recorded.</p>
          ) : (
            refunds.map((refund) => (
              <div key={refund.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-card px-3 py-2 text-xs">
                <div>
                  <p className="flex items-center gap-1.5">
                    <span className="font-mono font-medium">{refund.code}</span>
                    <Badge variant="outline">{humanize(refund.method)}</Badge>
                    {refund.isOverride ? <Badge variant="warning">override</Badge> : null}
                  </p>
                  <p className="text-muted-foreground">
                    {humanize(refund.reasonKind)} · {formatDateTime(refund.refundDate)}
                    {refund.actorName ? ` · ${refund.actorName}` : ''}
                  </p>
                </div>
                <span className="font-medium tabular-nums">{formatMoney(refund.amount)}</span>
              </div>
            ))
          )}
        </div>
      </CardContent>

      <Dialog open={refundOpen} onOpenChange={(open) => { if (!open) setRefundOpen(false); }}>
        <DialogContent className="sm:max-w-md">
          <form onSubmit={submitRefund}>
            <DialogHeader>
              <DialogTitle>Record a refund</DialogTitle>
              <DialogDescription>
                Collected {formatMoney(paid)}, refundable {formatMoney(refundable)}.
                {canOverrideRefund ? ' You may refund above this with a recorded reason.' : ''}
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-3 py-4">
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="refund-amount">Amount</Label>
                  <Input id="refund-amount" value={refundAmount} onChange={(event) => setRefundAmount(event.target.value)} inputMode="decimal" required />
                </div>
                <div className="space-y-1.5">
                  <Label>Method</Label>
                  <Select value={refundMethod} onValueChange={setRefundMethod}>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {METHODS.map(([value, label]) => (
                        <SelectItem key={value} value={value}>
                          {label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div className="space-y-1.5">
                <Label>Reason</Label>
                <Select value={refundReason} onValueChange={setRefundReason}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {REFUND_REASONS.map(([value, label]) => (
                      <SelectItem key={value} value={value}>
                        {label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="refund-note">Note (optional)</Label>
                <Input id="refund-note" value={refundNote} onChange={(event) => setRefundNote(event.target.value)} maxLength={500} />
              </div>
              {overCap ? (
                <div className="space-y-1.5 rounded-md border border-warning/50 bg-warning/10 p-2.5">
                  <p className="text-xs text-warning-foreground dark:text-warning">
                    This is more than the refundable amount. {canOverrideRefund ? 'Explain why — it is recorded on the refund.' : 'Only an administrator can do this.'}
                  </p>
                  {canOverrideRefund ? (
                    <Textarea
                      aria-label="Override reason"
                      value={overrideReason}
                      onChange={(event) => setOverrideReason(event.target.value)}
                      rows={2}
                      maxLength={500}
                      placeholder="Why does this refund exceed what was collected?"
                    />
                  ) : null}
                </div>
              ) : null}
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setRefundOpen(false)} disabled={pending}>
                Cancel
              </Button>
              <Button type="submit" loading={pending} disabled={overCap && (!canOverrideRefund || overrideReason.trim().length < 5)}>
                Record refund
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
