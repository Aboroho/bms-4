'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { toast } from 'sonner';
import { ArrowLeftRight, ClipboardCheck, PackageCheck, Plus, Receipt, RotateCcw } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { StatusBadge } from '@/components/shared/status-badge';
import { createReturnAction, inspectReturnAction, recordRefundAction, receiveReturnAction } from '@/features/returns/actions';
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
  inspectionStatus: string;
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
};

type Refund = { id: string; code: string; amount: string; method: string; reasonKind: string; refundDate: string; isOverride: boolean; note: string | null; actorName: string | null };

const REASONS = [
  ['CUSTOMER_REJECTED', 'Customer rejected'],
  ['WRONG_SIZE', 'Wrong size'],
  ['DEFECTIVE', 'Defective'],
  ['WRONG_ITEM', 'Wrong item sent'],
  ['COURIER_RETURN', 'Courier return'],
  ['OTHER', 'Other'],
] as const;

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
  ['OTHER', 'Other'],
] as const;

const humanize = (value: string) =>
  value
    .replaceAll('_', ' ')
    .toLowerCase()
    .replace(/^./, (character) => character.toUpperCase());

/**
 * Returns / inspections / refunds on the order page.
 *
 * Three separate jobs, kept visually separate because they are separate
 * decisions: the goods come back (return), someone looks at them (inspection),
 * and the money goes out (refund). A refund never depends on an inspection, and
 * receiving goods never moves money.
 */
export function ReturnsPanel({
  orderId,
  orderCode,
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
  const [dialog, setDialog] = React.useState<'return' | 'refund' | 'inspect' | null>(null);
  const [returnLines, setReturnLines] = React.useState<Record<string, number>>({});
  const [reasonKind, setReasonKind] = React.useState<string>('WRONG_SIZE');
  const [note, setNote] = React.useState('');
  const [receiveNow, setReceiveNow] = React.useState(true);

  const [refundAmount, setRefundAmount] = React.useState(refundable);
  const [refundMethod, setRefundMethod] = React.useState('CASH');
  const [refundReason, setRefundReason] = React.useState('RETURNED_ITEM');
  const [refundNote, setRefundNote] = React.useState('');
  const [overrideReason, setOverrideReason] = React.useState('');

  const [inspectTarget, setInspectTarget] = React.useState<Entry | null>(null);
  const [restocked, setRestocked] = React.useState('0');
  const [damaged, setDamaged] = React.useState('0');

  const run = (task: () => Promise<void>) =>
    startTransition(async () => {
      await task();
      router.refresh();
    });

  const selectedLines = Object.entries(returnLines)
    .filter(([, quantity]) => quantity > 0)
    .map(([orderLineId, quantity]) => ({ orderLineId, quantity, damagedQuantity: 0 }));
  const selectedUnits = selectedLines.reduce((total, line) => total + line.quantity, 0);

  const submitReturn = (event: React.FormEvent) => {
    event.preventDefault();
    if (selectedLines.length === 0) return toast.error('Pick at least one item and a quantity.');
    run(async () => {
      const result = await createReturnAction({ orderId, lines: selectedLines, reasonKind, note, receiveNow });
      if (result.ok) {
        toast.success(receiveNow ? 'Return received into inspection.' : 'Return started — receive it when the parcel arrives.');
        setDialog(null);
        setReturnLines({});
        setNote('');
      } else {
        toast.error(result.error);
      }
    });
  };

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
        setDialog(null);
        setRefundNote('');
        setOverrideReason('');
      } else {
        toast.error(result.error);
      }
    });
  };

  const submitInspection = (event: React.FormEvent) => {
    event.preventDefault();
    if (!inspectTarget) return;
    run(async () => {
      const result = await inspectReturnAction({ returnEntryId: inspectTarget.id, restocked: Number(restocked), damaged: Number(damaged), note: null });
      if (result.ok) {
        toast.success(`Inspected: ${result.data.restocked} restocked, ${result.data.damaged} damaged.`);
        setDialog(null);
        setInspectTarget(null);
      } else {
        toast.error(result.error);
      }
    });
  };

  const receive = (entryId: string) =>
    run(async () => {
      const result = await receiveReturnAction({ returnEntryId: entryId });
      if (result.ok) toast.success('Return received into inspection.');
      else toast.error(result.error);
    });

  const openInspection = (entry: Entry) => {
    const remaining = entry.quantity - entry.restockedQuantity - entry.damagedQuantity;
    setInspectTarget(entry);
    setRestocked(String(remaining));
    setDamaged('0');
    setDialog('inspect');
  };

  const overCap = Number(refundAmount) > Number(refundable);

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base">
          <RotateCcw className="size-4" /> Returns &amp; refunds
          {canStartReturn ? (
            <Button size="sm" variant="outline" className="ml-auto" onClick={() => setDialog('return')} disabled={pending}>
              <Plus className="size-3.5" /> Start return
            </Button>
          ) : null}
          {canRefund && canRefundOrder ? (
            <Button size="sm" onClick={() => { setRefundAmount(refundable); setDialog('refund'); }} disabled={pending}>
              <Receipt className="size-3.5" /> Record refund
            </Button>
          ) : null}
        </CardTitle>
        <CardDescription>
          Collected {formatMoney(paid)} · refunded {formatMoney(refunded)} · still refundable <span className="font-medium text-foreground">{formatMoney(refundable)}</span>
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid gap-2 sm:grid-cols-2">
          {lines.map((line) => (
            <div key={line.id} className="rounded-lg border bg-muted/20 p-2.5 text-xs">
              <p className="truncate font-medium text-foreground">{line.productTitle}</p>
              <p className="text-muted-foreground">
                {line.variantLabel ? `${line.variantLabel} · ` : ''}
                <span className="font-mono">{line.sku}</span>
              </p>
              <div className="mt-1.5 flex flex-wrap gap-1">
                <Badge variant="outline">ordered {line.quantity}</Badge>
                {line.returnedQuantity > 0 ? <Badge variant="muted">returned {line.returnedQuantity}</Badge> : null}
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
                    </p>
                    <p className="truncate text-muted-foreground">
                      {humanize(entry.reasonKind)} · {line?.productTitle ?? 'item'} · qty {entry.quantity}
                      {entry.receivedAt ? ` · received ${formatDateTime(entry.receivedAt)}` : ''}
                    </p>
                  </div>
                  <div className="flex gap-1.5">
                    {!entry.receivedAt && canManageReturns ? (
                      <Button size="sm" variant="outline" onClick={() => receive(entry.id)} disabled={pending}>
                        <PackageCheck className="size-3.5" /> Receive
                      </Button>
                    ) : null}
                    {entry.receivedAt && remaining > 0 && canInspect ? (
                      <Button size="sm" variant="outline" onClick={() => openInspection(entry)} disabled={pending}>
                        <ClipboardCheck className="size-3.5" /> Inspect ({remaining})
                      </Button>
                    ) : null}
                  </div>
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

      {/* Start a return */}
      <Dialog open={dialog === 'return'} onOpenChange={(open) => { if (!open) setDialog(null); }}>
        <DialogContent className="sm:max-w-lg">
          <form onSubmit={submitReturn}>
            <DialogHeader>
              <DialogTitle>Return items from {orderCode}</DialogTitle>
              <DialogDescription>
                Returned goods go to pending inspection, never straight back on the shelf. A refund is recorded separately.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-3 py-4">
              <div className="space-y-1.5">
                <Label>Items</Label>
                <div className="space-y-1.5">
                  {lines.filter((line) => line.returnable > 0).map((line) => (
                    <div key={line.id} className="flex items-center gap-2 rounded-md border p-2">
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm">{line.productTitle}</p>
                        <p className="text-[11px] text-muted-foreground">
                          <span className="font-mono">{line.sku}</span> · up to {line.returnable}
                        </p>
                      </div>
                      <Input
                        aria-label={`Quantity of ${line.productTitle}`}
                        type="number"
                        min={0}
                        max={line.returnable}
                        value={returnLines[line.id] ?? 0}
                        onChange={(event) => {
                          const next = Math.max(0, Math.min(line.returnable, Number(event.target.value) || 0));
                          setReturnLines((current) => ({ ...current, [line.id]: next }));
                        }}
                        className="w-20"
                      />
                    </div>
                  ))}
                  {lines.every((line) => line.returnable === 0) ? (
                    <p className="rounded-md border p-3 text-center text-xs text-muted-foreground">Every unit on this order has already been returned or exchanged.</p>
                  ) : null}
                </div>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label>Reason</Label>
                  <Select value={reasonKind} onValueChange={setReasonKind}>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {REASONS.map(([value, label]) => (
                        <SelectItem key={value} value={value}>
                          {label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label>Note (optional)</Label>
                  <Input value={note} onChange={(event) => setNote(event.target.value)} maxLength={500} />
                </div>
              </div>
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" className="size-4 accent-primary" checked={receiveNow} onChange={(event) => setReceiveNow(event.target.checked)} />
                The goods are in hand now — receive them immediately
              </label>
              <p className="text-[11px] text-muted-foreground">{selectedUnits} unit(s) selected.</p>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setDialog(null)} disabled={pending}>
                Cancel
              </Button>
              <Button type="submit" loading={pending} disabled={selectedUnits === 0}>
                <RotateCcw className="size-4" /> {receiveNow ? 'Receive return' : 'Start return'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Record a refund */}
      <Dialog open={dialog === 'refund'} onOpenChange={(open) => { if (!open) setDialog(null); }}>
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
              <Button type="button" variant="outline" onClick={() => setDialog(null)} disabled={pending}>
                Cancel
              </Button>
              <Button type="submit" loading={pending} disabled={overCap && (!canOverrideRefund || overrideReason.trim().length < 5)}>
                Record refund
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Inspect */}
      <Dialog open={dialog === 'inspect'} onOpenChange={(open) => { if (!open) setDialog(null); }}>
        <DialogContent className="sm:max-w-md">
          <form onSubmit={submitInspection}>
            <DialogHeader>
              <DialogTitle>Inspect {inspectTarget?.code}</DialogTitle>
              <DialogDescription>
                {inspectTarget ? `${inspectTarget.quantity - inspectTarget.restockedQuantity - inspectTarget.damagedQuantity} unit(s) awaiting inspection. Sellable units go back on the shelf; the rest is marked damaged.` : ''}
              </DialogDescription>
            </DialogHeader>
            <div className="grid gap-3 py-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="restocked">Restock (sellable)</Label>
                <Input id="restocked" type="number" min={0} value={restocked} onChange={(event) => setRestocked(event.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="damaged">Damaged</Label>
                <Input id="damaged" type="number" min={0} value={damaged} onChange={(event) => setDamaged(event.target.value)} />
              </div>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setDialog(null)} disabled={pending}>
                Cancel
              </Button>
              <Button type="submit" loading={pending}>
                <ClipboardCheck className="size-4" /> Save inspection
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
        <ArrowLeftRight className="size-3" /> Looking for an exchange? Open the exchange panel from the returns page.
        <Link href="/returns" className="underline underline-offset-2">
          Returns &amp; exchanges
        </Link>
      </p>
    </Card>
  );
}
