'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Receipt } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { recordRefundAction } from '@/features/returns/server/actions';
import { formatDateTime } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { can } from '@/lib/auth/authorize';

type Refund = {
  id: string;
  code: string;
  amount: string;
  method: string;
  reasonKind: string;
  refundDate: string;
  isOverride: boolean;
  note: string | null;
  actorName: string | null;
};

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

const humanize = (value: string) => value.replaceAll('_', ' ').toLowerCase().replace(/^./, (character) => character.toUpperCase());

/** Refund creation/history lives only in Customer & Courier. */
export function RefundsPanel({
  orderId,
  refunds,
  paid,
  refunded,
  refundable,
  canRecordRefund,
  canOverrideRefund,
  canRefundOrder,
}: {
  orderId: string;
  refunds: Refund[];
  paid: string;
  refunded: string;
  refundable: string;
  canRecordRefund: boolean;
  canOverrideRefund: boolean;
  canRefundOrder: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  const [open, setOpen] = React.useState(false);
  const [amount, setAmount] = React.useState(refundable);
  const [method, setMethod] = React.useState('CASH');
  const [reasonKind, setReasonKind] = React.useState('RETURNED_ITEM');
  const [note, setNote] = React.useState('');
  const [overrideReason, setOverrideReason] = React.useState('');
  const overCap = Number(amount) > Number(refundable);
  const canSubmit = Number(amount) > 0 && (!overCap || (canOverrideRefund && overrideReason.trim().length >= 5));

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!canSubmit) return;
    startTransition(async () => {
      const result = await recordRefundAction({
        orderId,
        amount,
        method,
        reasonKind,
        refundDate: null,
        note: note.trim() || null,
        orderLineId: null,
        overrideReason: overrideReason.trim() || null,
      });
      if (result.ok) {
        toast.success(`Refund ${result.data.code} recorded.`);
        setOpen(false);
        setNote('');
        setOverrideReason('');
        router.refresh();
      } else {
        toast.error(result.error);
      }
    });
  };

  return (
    <>
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex flex-wrap items-center gap-2 text-base">
            <Receipt className="size-4" /> Refunds
            {canRecordRefund && canRefundOrder ? (
              <Button size="sm" className="ml-auto" onClick={() => { setAmount(refundable); setOpen(true); }} disabled={pending}>
                <Receipt className="size-3.5" /> Record refund
              </Button>
            ) : null}
          </CardTitle>
          <CardDescription>
            Collected {formatMoney(paid)} · refunded {formatMoney(refunded)} · refundable {formatMoney(refundable)}. A refund is separate from return receipt and does not move inventory.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          {refunds.length === 0 ? (
            <p className="rounded-md border p-4 text-center text-xs text-muted-foreground">No refunds recorded for this order.</p>
          ) : refunds.map((refund) => (
            <div key={refund.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2 text-xs">
              <div>
                <p className="flex flex-wrap items-center gap-1.5">
                  <span className="font-mono font-medium">{refund.code}</span>
                  <Badge variant="outline">{humanize(refund.method)}</Badge>
                  {refund.isOverride ? <Badge variant="warning">override</Badge> : null}
                </p>
                <p className="text-muted-foreground">
                  {humanize(refund.reasonKind)} · {formatDateTime(refund.refundDate)}{refund.actorName ? ` · ${refund.actorName}` : ''}
                </p>
                {refund.note ? <p className="break-words text-muted-foreground">{refund.note}</p> : null}
              </div>
              <span className="font-medium tabular-nums">{formatMoney(refund.amount)}</span>
            </div>
          ))}
        </CardContent>
      </Card>

      <ResponsiveDialog mobileDefaultHeight={0.62}
        open={open}
        onOpenChange={setOpen}
        title="Record a refund"
        description={`Collected ${formatMoney(paid)}, currently refundable ${formatMoney(refundable)}.${canOverrideRefund ? ' An over-limit refund needs an audit reason.' : ''}`}
        maxWidth="sm:max-w-md"
        footer={
          <>
            <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={pending}>Cancel</Button>
            <Button type="submit" form="customer-refund-form" loading={pending} disabled={!canSubmit}>Record refund</Button>
          </>
        }
      >
        <form id="customer-refund-form" onSubmit={submit} className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="customer-refund-amount">Amount</Label>
              <Input id="customer-refund-amount" value={amount} onChange={(event) => setAmount(event.target.value)} inputMode="decimal" required />
            </div>
            <div className="space-y-1.5">
              <Label>Method</Label>
              <Select value={method} onValueChange={setMethod}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>{METHODS.map(([value, label]) => <SelectItem key={value} value={value}>{label}</SelectItem>)}</SelectContent>
              </Select>
            </div>
          </div>
          <div className="space-y-1.5">
            <Label>Reason</Label>
            <Select value={reasonKind} onValueChange={setReasonKind}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>{REFUND_REASONS.map(([value, label]) => <SelectItem key={value} value={value}>{label}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="customer-refund-note">Note (optional)</Label>
            <Input id="customer-refund-note" value={note} onChange={(event) => setNote(event.target.value)} maxLength={500} />
          </div>
          {overCap ? (
            <div className="space-y-1.5 rounded-md border border-warning/50 bg-warning/10 p-2.5">
              <p className="text-xs text-warning-foreground dark:text-warning">
                This exceeds the refundable amount.{canOverrideRefund ? ' Explain why; the reason is recorded.' : ' Only an administrator can approve this.'}
              </p>
              {canOverrideRefund ? <Textarea aria-label="Refund override reason" value={overrideReason} onChange={(event) => setOverrideReason(event.target.value)} rows={2} maxLength={500} placeholder="Why does this exceed the amount collected?" /> : null}
            </div>
          ) : null}
        </form>
      </ResponsiveDialog>
    </>
  );
}
