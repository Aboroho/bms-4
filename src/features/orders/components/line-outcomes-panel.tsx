'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { ArrowLeftRight, Check, RotateCcw, Truck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { StatusBadge } from '@/components/shared/status-badge';
import { INTERNAL_STATUS_LABELS } from '@/features/orders/status-rules';
import { recordLineStatusChangesAction } from '@/features/orders/actions';

type Line = {
  id: string;
  sku: string;
  imageUrl: string | null;
  quantity: number;
  status: string;
  splitFromPosition: number | null;
  canReversePendingReturn: boolean;
};

type Change = { status: string; quantity: string };

const REASONS = [
  ['CUSTOMER_REJECTED', 'Customer rejected'],
  ['WRONG_SIZE', 'Wrong size'],
  ['DEFECTIVE', 'Defective'],
  ['WRONG_ITEM', 'Wrong item'],
  ['COURIER_RETURN', 'Courier return or not received'],
  ['OTHER', 'Other'],
] as const;

const PHYSICAL_STATUS_LABELS: Record<string, string> = {
  ...INTERNAL_STATUS_LABELS,
  EXCHANGE_PROCESSING: 'Exchange processing',
};

function allowedTargets(line: Line, canRecordDelivery: boolean, canManageReturns: boolean): string[] {
  if (line.status === 'DISPATCHED') {
    return [
      ...(canRecordDelivery ? ['DELIVERED'] : []),
      ...(canManageReturns ? ['RETURN_PROCESSING'] : []),
    ];
  }
  if (line.status === 'DELIVERED' && canManageReturns) return ['RETURN_PROCESSING'];
  if (line.status === 'RETURN_PROCESSING' && line.canReversePendingReturn && canManageReturns) return ['DELIVERED'];
  if (line.status === 'RETURNED' && canManageReturns) return ['DAMAGED'];
  if (line.status === 'DAMAGED' && canManageReturns) return ['RETURNED'];
  return [];
}

function isReversal(from: string, to: string) {
  return (from === 'RETURN_PROCESSING' && to === 'DELIVERED') ||
    (from === 'RETURNED' && to === 'DAMAGED') ||
    (from === 'DAMAGED' && to === 'RETURNED');
}

/** One audited quantity-level interface for dispatch outcomes and return status changes. */
export function LineOutcomesPanel({
  orderId,
  version,
  lines,
  canRecordDelivery,
  canManageReturns,
}: {
  orderId: string;
  version: number;
  lines: Line[];
  canRecordDelivery: boolean;
  canManageReturns: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  const [changes, setChanges] = React.useState<Record<string, Change>>({});
  const [reason, setReason] = React.useState('');
  const [reasonKind, setReasonKind] = React.useState<(typeof REASONS)[number][0]>('COURIER_RETURN');
  const [confirmOpen, setConfirmOpen] = React.useState(false);

  const selected = lines.flatMap((line) => {
    const draft = changes[line.id];
    if (!draft?.status) return [];
    const target = allowedTargets(line, canRecordDelivery, canManageReturns).find((status) => status === draft.status);
    return target ? [{ line, status: target, quantity: Number(draft.quantity) }] : [];
  });
  const reversals = selected.filter(({ line, status }) => isReversal(line.status, status));
  const valid = selected.length > 0 && reason.trim().length >= 5 && selected.every(({ line, quantity, status }) =>
    Number.isInteger(quantity) && quantity > 0 && quantity <= line.quantity &&
    (!isReversal(line.status, status) || quantity === line.quantity),
  );

  const commit = () => {
    if (!valid) return;
    startTransition(async () => {
      const result = await recordLineStatusChangesAction({
        orderId,
        expectedVersion: version,
        idempotencyKey: crypto.randomUUID(),
        reason: reason.trim(),
        reasonKind,
        changes: selected.map(({ line, status, quantity }) => ({ orderLineId: line.id, status, quantity })),
      });
      if (result.ok) {
        toast.success(`${result.data.units} unit(s) updated across ${result.data.changes} line(s).`);
        setChanges({});
        setReason('');
        setConfirmOpen(false);
        router.refresh();
      } else {
        toast.error(result.error);
        setConfirmOpen(false);
      }
    });
  };

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!valid) return;
    if (reversals.length > 0) setConfirmOpen(true);
    else commit();
  };

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-base">
            <Truck className="size-4" /> Quantity status changes
          </CardTitle>
          <CardDescription>
            Change only the selected quantity. Partial moves create a separate line and keep the untouched units at their persisted status. Returns become Returned or Damaged only when physically received below.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {lines.length === 0 ? (
            <p className="rounded-md border p-4 text-center text-xs text-muted-foreground">This order has no line items.</p>
          ) : (
            <form onSubmit={submit} className="space-y-3">
              <div className="space-y-2">
                {lines.map((line) => {
                  const options = allowedTargets(line, canRecordDelivery, canManageReturns);
                  const draft = changes[line.id] ?? { status: '', quantity: String(line.quantity) };
                  const quantity = Number(draft.quantity);
                  const reversalNeedsWholeLine = Boolean(draft.status && isReversal(line.status, draft.status));
                  return (
                    <div key={line.id} className="grid min-w-0 gap-2 rounded-lg border p-2.5 sm:grid-cols-[minmax(0,1fr)_10rem_6rem] sm:items-center">
                      <div className="flex min-w-0 items-start gap-2">
                        {line.imageUrl ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={line.imageUrl} alt="" className="size-10 shrink-0 rounded border object-cover" />
                        ) : (
                          <span className="flex size-10 shrink-0 items-center justify-center rounded border bg-muted text-muted-foreground"><ArrowLeftRight className="size-4" /></span>
                        )}
                        <div className="min-w-0">
                          <p className="break-all font-mono text-sm font-medium">{line.sku}</p>
                          <p className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                            {line.splitFromPosition ? <span>split from line {line.splitFromPosition} ·</span> : null}
                            <span>{line.quantity} unit(s)</span>
                            <StatusBadge status={line.status} />
                          </p>
                          {line.status === 'EXCHANGE_PROCESSING' ? (
                            <p className="mt-1 text-[11px] text-muted-foreground">Exchange processing is created only by a linked replacement order.</p>
                          ) : null}
                          {line.status === 'EXCHANGED' ? (
                            <p className="mt-1 text-[11px] text-muted-foreground">Exchanged is recorded only after the linked original goods are physically received.</p>
                          ) : null}
                        </div>
                      </div>
                      {options.length > 0 ? (
                        <Select
                          value={draft.status || undefined}
                          onValueChange={(status) => setChanges((current) => ({
                            ...current,
                            [line.id]: { ...draft, status },
                          }))}
                        >
                          <SelectTrigger aria-label={`New status for ${line.sku}`} className="h-9">
                            <SelectValue placeholder="Keep status" />
                          </SelectTrigger>
                          <SelectContent>
                            {options.map((status) => (
                              <SelectItem key={status} value={status}>{PHYSICAL_STATUS_LABELS[status] ?? status}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      ) : (
                        <p className="rounded-md bg-muted/40 px-2 py-2 text-center text-xs text-muted-foreground">No manual transition</p>
                      )}
                      {options.length > 0 ? (
                        <div className="space-y-1">
                          <Label htmlFor={`outcome-quantity-${line.id}`} className="text-[11px] text-muted-foreground">Quantity</Label>
                          <Input
                            id={`outcome-quantity-${line.id}`}
                            type="number"
                            min={1}
                            max={line.quantity}
                            step={1}
                            inputMode="numeric"
                            value={draft.quantity}
                            onChange={(event) => setChanges((current) => ({
                              ...current,
                              [line.id]: { ...draft, quantity: event.target.value },
                            }))}
                            className="h-9"
                          />
                        </div>
                      ) : null}
                      {reversalNeedsWholeLine && quantity !== line.quantity ? (
                        <p className="text-xs text-destructive sm:col-span-3">A reversal must cover all {line.quantity} units on this split line.</p>
                      ) : null}
                    </div>
                  );
                })}
              </div>

              {selected.some(({ status }) => status === 'RETURN_PROCESSING') ? (
                <div className="grid gap-3 sm:grid-cols-[12rem_minmax(0,1fr)]">
                  <div className="space-y-1.5">
                    <Label htmlFor="outcome-return-reason-kind">Return reason</Label>
                    <Select value={reasonKind} onValueChange={(value) => setReasonKind(value as (typeof REASONS)[number][0])}>
                      <SelectTrigger id="outcome-return-reason-kind"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {REASONS.map(([value, label]) => <SelectItem key={value} value={value}>{label}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="outcome-reason">Reason or audit note</Label>
                    <Textarea id="outcome-reason" value={reason} onChange={(event) => setReason(event.target.value)} maxLength={500} minLength={5} rows={2} placeholder="Explain the delivery outcome or return" />
                  </div>
                </div>
              ) : (
                <div className="space-y-1.5">
                  <Label htmlFor="outcome-reason">Reason or audit note</Label>
                  <Textarea id="outcome-reason" value={reason} onChange={(event) => setReason(event.target.value)} maxLength={500} minLength={5} rows={2} placeholder="Explain this quantity status change" />
                </div>
              )}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-[11px] text-muted-foreground">Exchange states are never manually selectable; delivery, return, receipt and exchange histories are retained.</p>
                <Button type="submit" disabled={!valid || pending} loading={pending}>
                  <Check className="size-4" /> Save {selected.length} change(s)
                </Button>
              </div>
            </form>
          )}
        </CardContent>
      </Card>

      <ResponsiveDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title="Confirm status reversal"
        description="The prior status and inventory movements will remain in history. A new audited event will be added; this action does not delete the original record."
        footer={
          <>
            <Button type="button" variant="outline" onClick={() => setConfirmOpen(false)} disabled={pending}>Keep current status</Button>
            <Button type="button" variant="destructive" onClick={commit} loading={pending} disabled={!valid}>
              Confirm reversal
            </Button>
          </>
        }
      >
        <div className="space-y-2">
          <p className="text-sm">You are reversing the following quantity status(es):</p>
          <ul className="space-y-1 rounded-md border p-3 text-xs">
            {reversals.map(({ line, status, quantity }) => (
              <li key={line.id} className="flex flex-wrap justify-between gap-2">
                <span className="font-mono">{line.sku}</span>
                <span>{quantity} · {PHYSICAL_STATUS_LABELS[line.status] ?? line.status} → {PHYSICAL_STATUS_LABELS[status] ?? status}</span>
              </li>
            ))}
          </ul>
          <p className="flex items-start gap-1.5 text-xs text-warning-foreground dark:text-warning"><RotateCcw className="mt-0.5 size-3.5 shrink-0" /> Inventory is adjusted through the stock ledger when a received Returned/Damaged disposition is corrected.</p>
        </div>
      </ResponsiveDialog>
    </div>
  );
}
