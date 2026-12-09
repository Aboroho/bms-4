'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { PackageCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { receivePurchaseAction } from '@/features/purchases/actions';
import { lineAmount, formatMoney, sum } from '@/lib/money';
import { toDateInputValue } from '@/lib/dates';

type ReceivableLine = {
  id: string;
  snapshotSku: string;
  snapshotTitle: string;
  snapshotVariantLabel: string | null;
  quantity: number;
  receivedQuantity: number;
  plannedUnitCost: string | null;
};

/**
 * Receiving dialog. Shows ordered / already received / remaining per line and
 * validates locally that quantities and costs are sane; the server re-validates
 * everything, including the over-receipt permission.
 */
export function ReceiveDialog({
  purchaseId,
  purchaseCode,
  lines,
  canReceive,
  canOverReceive,
  defaultCostVisible,
}: {
  purchaseId: string;
  purchaseCode: string;
  lines: ReceivableLine[];
  canReceive: boolean;
  canOverReceive: boolean;
  defaultCostVisible: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [pending, startTransition] = React.useTransition();
  const [note, setNote] = React.useState('');
  const [receivedAt, setReceivedAt] = React.useState(toDateInputValue(new Date()));
  const [overReason, setOverReason] = React.useState('');
  const [error, setError] = React.useState<string | null>(null);
  const [entries, setEntries] = React.useState<Record<string, { quantity: string; cost: string }>>(() =>
    Object.fromEntries(lines.map((line) => [line.id, { quantity: String(Math.max(line.quantity - line.receivedQuantity, 0)), cost: line.plannedUnitCost ?? '' }])),
  );

  const rows = lines.map((line) => {
    const entry = entries[line.id] ?? { quantity: '0', cost: '' };
    const requested = Number(entry.quantity) || 0;
    const remaining = line.quantity - line.receivedQuantity;
    return {
      ...line,
      remaining,
      requested,
      over: Math.max(0, requested - remaining),
      cost: entry.cost,
      costError: entry.cost !== '' && !/^\d+(\.\d{1,2})?$/.test(entry.cost),
    };
  });
  const totalQuantity = rows.reduce((total, row) => total + (Number.isFinite(row.requested) ? row.requested : 0), 0);
  const hasOver = rows.some((row) => row.over > 0);
  const totalCost = sum(rows.filter((row) => row.requested > 0).map((row) => lineAmount(row.requested, row.cost || '0')));
  const invalid = rows.some((row) => row.costError || row.requested < 0 || !Number.isInteger(row.requested));

  const submit = () => {
    setError(null);
    if (totalQuantity <= 0) {
      setError('Enter at least one received quantity.');
      return;
    }
    if (invalid) {
      setError('Check quantities (whole numbers) and unit costs.');
      return;
    }
    if (hasOver && !canOverReceive) {
      setError('Receiving above the ordered quantity requires the "purchases.receive_over" permission.');
      return;
    }
    if (hasOver && overReason.trim().length < 5) {
      setError('Explain why you are receiving more than ordered.');
      return;
    }
    startTransition(async () => {
      const result = await receivePurchaseAction({
        purchaseId,
        receivedAt,
        note: note || null,
        overReceiptReason: hasOver ? overReason : null,
        lines: rows.filter((row) => row.requested > 0).map((row) => ({
          purchaseLineId: row.id,
          quantity: row.requested,
          actualUnitCost: row.cost || '0',
        })),
      });
      if (result.ok) {
        toast.success(`${purchaseCode}: goods received (${result.data.code}). Stock updated.`);
        setOpen(false);
        router.refresh();
      } else {
        setError(result.error);
      }
    });
  };

  if (!canReceive) return null;

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm">
          <PackageCheck className="size-4" /> Receive goods
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Receive goods · {purchaseCode}</DialogTitle>
          <DialogDescription>Receiving increases stock in the purchase store and records the actual cost on the receipt. It never changes catalogue costs.</DialogDescription>
        </DialogHeader>
        {error ? (
          <Alert variant="destructive">
            <AlertTitle>Cannot receive</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}
        <div className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="receivedAt">Received date</Label>
              <Input id="receivedAt" type="date" value={receivedAt} onChange={(event) => setReceivedAt(event.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="receiveNote">Note</Label>
              <Input id="receiveNote" value={note} onChange={(event) => setNote(event.target.value)} maxLength={500} />
            </div>
          </div>
          <div className="overflow-x-auto rounded-lg border">
            <table className="w-full min-w-[560px] text-sm">
              <thead className="bg-muted/40 text-left text-xs uppercase tracking-wide text-muted-foreground">
                <tr>
                  <th className="px-3 py-2">Item</th>
                  <th className="px-2 py-2 text-right">Ordered</th>
                  <th className="px-2 py-2 text-right">Received</th>
                  <th className="px-2 py-2 text-right">Now</th>
                  {defaultCostVisible ? <th className="px-2 py-2 text-right">Unit cost</th> : null}
                  {defaultCostVisible ? <th className="px-3 py-2 text-right">Line total</th> : null}
                </tr>
              </thead>
              <tbody className="divide-y">
                {rows.map((row) => (
                  <tr key={row.id}>
                    <td className="px-3 py-2">
                      <p className="font-medium">{row.snapshotTitle}</p>
                      <p className="font-mono text-xs text-muted-foreground">
                        {row.snapshotSku}
                        {row.snapshotVariantLabel ? ` · ${row.snapshotVariantLabel}` : ''}
                      </p>
                      {row.over > 0 ? <Badge variant="warning">+{row.over} over ordered</Badge> : null}
                    </td>
                    <td className="px-2 py-2 text-right tabular-nums">{row.quantity}</td>
                    <td className="px-2 py-2 text-right tabular-nums">{row.receivedQuantity}</td>
                    <td className="px-2 py-2 text-right">
                      <Input
                        value={entries[row.id]?.quantity ?? '0'}
                        onChange={(event) => setEntries((previous) => ({ ...previous, [row.id]: { ...previous[row.id], quantity: event.target.value } }))}
                        inputMode="numeric"
                        className="h-8 w-20 text-right tabular-nums"
                        aria-label={`Quantity to receive for ${row.snapshotSku}`}
                      />
                    </td>
                    {defaultCostVisible ? (
                      <td className="px-2 py-2 text-right">
                        <Input
                          value={entries[row.id]?.cost ?? ''}
                          onChange={(event) => setEntries((previous) => ({ ...previous, [row.id]: { ...previous[row.id], cost: event.target.value } }))}
                          inputMode="decimal"
                          className="h-8 w-24 text-right tabular-nums"
                          aria-label={`Actual unit cost for ${row.snapshotSku}`}
                          aria-invalid={row.costError}
                        />
                      </td>
                    ) : null}
                    {defaultCostVisible ? <td className="px-3 py-2 text-right tabular-nums">{formatMoney(lineAmount(row.requested, row.cost || '0'))}</td> : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {hasOver ? (
            <div className="space-y-1.5">
              <Label htmlFor="overReason">
                Over-receipt reason <span className="text-destructive">*</span>
              </Label>
              <Textarea id="overReason" value={overReason} onChange={(event) => setOverReason(event.target.value)} rows={2} maxLength={500} placeholder="Explain the discrepancy; this is recorded in the activity log." />
            </div>
          ) : null}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-muted/40 p-3 text-sm">
            <span>
              Receiving <strong className="tabular-nums">{totalQuantity}</strong> unit(s)
            </span>
            {defaultCostVisible ? <span className="font-medium tabular-nums">{formatMoney(totalCost)}</span> : null}
          </div>
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="outline" onClick={() => setOpen(false)} disabled={pending}>
            Cancel
          </Button>
          <Button onClick={submit} loading={pending}>
            Confirm receipt
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
