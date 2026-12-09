'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { AlertTriangle, PackageCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { FormStages, type FormStage } from '@/components/shared/form-stages';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { receivePurchaseAction } from '@/features/purchases/actions';
import { lineAmount, formatMoney, sum } from '@/lib/money';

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
 * Full-page receiving workspace (spec 5.5).
 *
 * A purchase can arrive in several shipments, so this page is built to be
 * revisited: each line shows ordered / already received / remaining, defaults
 * the quantity to the remainder, and lets staff record what actually arrived
 * plus what it actually cost. Over-receipt is blocked locally unless the user
 * holds `purchases.receive_over`, and then it demands a reason. Nothing is
 * written until the whole form is submitted, so a half-filled page is safe to
 * abandon.
 */
export function ReceiveForm({
  purchaseId,
  purchaseCode,
  supplierName,
  lines,
  canOverReceive,
  showCosts,
  receivedAtDefault,
}: {
  purchaseId: string;
  purchaseCode: string;
  supplierName: string;
  lines: ReceivableLine[];
  canOverReceive: boolean;
  showCosts: boolean;
  receivedAtDefault: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  const [note, setNote] = React.useState('');
  const [receivedAt, setReceivedAt] = React.useState(receivedAtDefault);
  const [overReason, setOverReason] = React.useState('');
  const [error, setError] = React.useState<string | null>(null);
  const [entries, setEntries] = React.useState<Record<string, { quantity: string; cost: string }>>(() =>
    Object.fromEntries(
      lines.map((line) => [line.id, { quantity: String(Math.max(line.quantity - line.receivedQuantity, 0)), cost: line.plannedUnitCost ?? '' }]),
    ),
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
      costError: showCosts && entry.cost !== '' && !/^\d+(\.\d{1,2})?$/.test(entry.cost),
    };
  });

  const totalQuantity = rows.reduce((total, row) => total + (Number.isFinite(row.requested) ? row.requested : 0), 0);
  const hasOver = rows.some((row) => row.over > 0);
  const totalCost = sum(rows.filter((row) => row.requested > 0).map((row) => lineAmount(row.requested, row.cost || '0')));
  const invalid = rows.some((row) => row.costError || row.requested < 0 || !Number.isInteger(row.requested));

  const setEntry = (id: string, patch: Partial<{ quantity: string; cost: string }>) =>
    setEntries((current) => ({ ...current, [id]: { ...(current[id] ?? { quantity: '0', cost: '' }), ...patch } }));

  const fillRemaining = () =>
    setEntries((current) =>
      Object.fromEntries(
        lines.map((line) => [line.id, { ...(current[line.id] ?? { quantity: '0', cost: '' }), quantity: String(Math.max(line.quantity - line.receivedQuantity, 0)) }]),
      ),
    );

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    if (totalQuantity <= 0) {
      setError('Enter at least one received quantity.');
      return;
    }
    if (hasOver && !canOverReceive) {
      setError('You cannot receive above the ordered quantity. Ask a manager for the over-receipt permission.');
      return;
    }
    if (hasOver && overReason.trim().length < 5) {
      setError('Receiving above the ordered quantity needs a reason of at least 5 characters.');
      return;
    }
    if (showCosts && rows.some((row) => row.requested > 0 && row.cost === '')) {
      setError('Enter the actual unit cost for every line you are receiving. Costs set the stock value.');
      return;
    }

    startTransition(async () => {
      const result = await receivePurchaseAction({
        purchaseId,
        receivedAt: receivedAt || null,
        note: note.trim() || null,
        overReceiptReason: hasOver ? overReason.trim() : null,
        idempotencyKey: `receive-${purchaseId}-${Date.now()}`,
        lines: rows
          .filter((row) => row.requested > 0)
          .map((row) => ({ purchaseLineId: row.id, quantity: row.requested, actualUnitCost: row.cost || row.plannedUnitCost || '0' })),
      });
      if (result.ok) {
        toast.success(`Goods received against ${purchaseCode}. Stock and average cost updated.`);
        router.push(`/purchases/${purchaseId}`);
        router.refresh();
        return;
      }
      setError(result.error);
    });
  };

  const stages: FormStage[] = [
    { id: 'stage-delivery', label: 'Delivery', hint: 'When it arrived', done: Boolean(receivedAt) },
    {
      id: 'stage-quantity',
      label: 'Quantities',
      hint: `${totalQuantity} unit${totalQuantity === 1 ? '' : 's'}`,
      done: totalQuantity > 0,
      error: invalid && totalQuantity > 0,
    },
    { id: 'stage-review', label: 'Review', hint: 'Confirm & receive', done: false, error: Boolean(error) },
  ];

  return (
    <form onSubmit={submit} className="space-y-4">
      <FormStages stages={stages} />
      <Card id="stage-delivery" className="scroll-mt-32">
        <CardHeader>
          <CardTitle className="text-base">1. Delivery</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <label htmlFor="receivedAt" className="text-xs font-medium text-muted-foreground">
              Received on
            </label>
            <Input id="receivedAt" type="date" value={receivedAt} onChange={(event) => setReceivedAt(event.target.value)} />
          </div>
          <div className="space-y-1">
            <label htmlFor="note" className="text-xs font-medium text-muted-foreground">
              Receiving note (optional)
            </label>
            <Input id="note" value={note} onChange={(event) => setNote(event.target.value)} placeholder={`e.g. invoice from ${supplierName}`} />
          </div>
        </CardContent>
      </Card>

      <Card id="stage-quantity" className="scroll-mt-32">
        <CardHeader className="flex-row items-center justify-between">
          <CardTitle className="text-base">2. What arrived</CardTitle>
          <Button type="button" variant="ghost" size="sm" onClick={fillRemaining}>
            Fill all with the remaining quantity
          </Button>
        </CardHeader>
        <CardContent className="space-y-3">
          {lines.length === 0 ? <p className="text-sm text-muted-foreground">This purchase has no lines.</p> : null}
          {lines.map((line) => {
            const row = rows.find((candidate) => candidate.id === line.id)!;
            const alreadyComplete = row.remaining <= 0;
            return (
              <div key={line.id} className="rounded-lg border p-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="truncate font-medium">{line.snapshotTitle}</p>
                    <p className="font-mono text-xs text-muted-foreground">
                      {line.snapshotSku}
                      {line.snapshotVariantLabel ? ` · ${line.snapshotVariantLabel}` : ''}
                    </p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      Ordered <span className="tabular-nums">{line.quantity}</span> · already received{' '}
                      <span className="tabular-nums">{line.receivedQuantity}</span>
                    </p>
                  </div>
                  <div className="flex flex-wrap items-end gap-2">
                    <div className="space-y-1">
                      <label htmlFor={`qty-${line.id}`} className="block text-xs font-medium text-muted-foreground">
                        Receiving now
                      </label>
                      <Input
                        id={`qty-${line.id}`}
                        inputMode="numeric"
                        className="w-24 tabular-nums"
                        value={entries[line.id]?.quantity ?? ''}
                        onChange={(event) => setEntry(line.id, { quantity: event.target.value.replace(/[^\d]/g, '') })}
                        disabled={alreadyComplete && !canOverReceive}
                      />
                    </div>
                    {showCosts ? (
                      <div className="space-y-1">
                        <label htmlFor={`cost-${line.id}`} className="block text-xs font-medium text-muted-foreground">
                          Actual unit cost
                        </label>
                        <Input
                          id={`cost-${line.id}`}
                          inputMode="decimal"
                          className="w-28 tabular-nums"
                          value={entries[line.id]?.cost ?? ''}
                          onChange={(event) => setEntry(line.id, { cost: event.target.value.replace(/[^\d.]/g, '') })}
                        />
                      </div>
                    ) : null}
                  </div>
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
                  <Badge variant={row.remaining > 0 ? 'secondary' : 'success'}>
                    Remaining {Math.max(row.remaining, 0)}
                  </Badge>
                  {row.over > 0 ? (
                    <Badge variant="warning">
                      {row.over} above the ordered quantity
                    </Badge>
                  ) : null}
                  {row.costError ? <span className="text-destructive">Enter a cost like 1234.50</span> : null}
                  {showCosts && row.requested > 0 ? (
                    <span className="text-muted-foreground">
                      Line value <span className="tabular-nums">{formatMoney(lineAmount(row.requested, row.cost || '0'))}</span>
                    </span>
                  ) : null}
                  {alreadyComplete ? <span className="text-muted-foreground">This line is fully received.</span> : null}
                </div>
              </div>
            );
          })}
        </CardContent>
      </Card>

      <div id="stage-review" className="scroll-mt-32 space-y-4">
      {hasOver ? (
        <Alert variant="warning">
          <AlertTriangle className="size-4" />
          <AlertTitle>Receiving more than was ordered</AlertTitle>
          <AlertDescription className="space-y-2">
            <p>
              This needs the over-receipt permission and a written reason. Extra units are tracked separately so the supplier can be billed for them.
            </p>
            <Textarea
              value={overReason}
              onChange={(event) => setOverReason(event.target.value)}
              placeholder="Why is more arriving than was ordered?"
              rows={2}
            />
          </AlertDescription>
        </Alert>
      ) : null}

      {error ? (
        <Alert variant="destructive">
          <AlertTriangle className="size-4" />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-muted/20 px-4 py-3">
        <div className="text-sm">
          <p className="font-medium">
            {totalQuantity} {totalQuantity === 1 ? 'unit' : 'units'} arriving
          </p>
          {showCosts ? <p className="text-xs text-muted-foreground">Goods value <span className="tabular-nums">{formatMoney(totalCost)}</span></p> : null}
        </div>
        <div className="flex items-center gap-2">
          <Button type="button" variant="ghost" onClick={() => router.back()} disabled={pending}>
            Cancel
          </Button>
          <Button type="submit" loading={pending} disabled={invalid || totalQuantity <= 0}>
            {pending ? null : <PackageCheck className="size-4" />} {pending ? 'Receiving…' : 'Receive goods'}
          </Button>
        </div>
      </div>
      </div>
    </form>
  );
}
