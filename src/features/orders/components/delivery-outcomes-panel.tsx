'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { PackageCheck, RotateCcw, Truck } from 'lucide-react';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { recordDeliveryOutcomesAction } from '@/features/orders/actions';

export type DeliveryOutcomeLine = {
  id: string;
  productTitle: string;
  variantLabel: string | null;
  sku: string;
  quantity: number;
  status: string;
  returnedQuantity: number;
  restockedQuantity: number;
  damagedQuantity: number;
};

type Draft = { delivered: string; returning: string };

function outcomeSummary(lines: DeliveryOutcomeLine[]) {
  return lines.reduce(
    (summary, line) => {
      if (line.status === 'DISPATCHED') summary.dispatched += line.quantity;
      if (line.status === 'DELIVERED') summary.delivered += line.quantity;
      const processing = line.status === 'RETURN_PROCESSING'
        ? Math.max(0, line.returnedQuantity - line.restockedQuantity - line.damagedQuantity)
        : 0;
      summary.returnProcessing += processing;
      summary.returned += line.restockedQuantity;
      summary.damaged += line.damagedQuantity || (line.status === 'DAMAGED' ? line.quantity : 0);
      return summary;
    },
    { dispatched: 0, delivered: 0, returnProcessing: 0, returned: 0, damaged: 0 },
  );
}

export function DeliveryOutcomesPanel({
  orderId,
  version,
  lines,
  canRecordDelivery,
  canStartReturn,
}: {
  orderId: string;
  version: number;
  lines: DeliveryOutcomeLine[];
  canRecordDelivery: boolean;
  canStartReturn: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [pending, startTransition] = React.useTransition();
  const [draft, setDraft] = React.useState<Record<string, Draft>>({});
  const [reason, setReason] = React.useState('');
  const dispatchedLines = lines.filter((line) => line.status === 'DISPATCHED');
  const awaitingDispatch = lines.some((line) => ['PENDING', 'PRE_ORDER', 'ON_HOLD', 'CONFIRMED', 'READY_TO_DISPATCH'].includes(line.status));
  const summary = outcomeSummary(lines);

  const openWorkflow = () => {
    setDraft(Object.fromEntries(dispatchedLines.map((line) => [line.id, { delivered: '0', returning: '0' }])));
    setReason('');
    setOpen(true);
  };

  const allocations = dispatchedLines.map((line) => ({
    orderLineId: line.id,
    deliveredQuantity: canRecordDelivery ? Number(draft[line.id]?.delivered ?? 0) : 0,
    returnProcessingQuantity: canStartReturn ? Number(draft[line.id]?.returning ?? 0) : 0,
  }));
  const hasAllocations = allocations.some((allocation) => allocation.deliveredQuantity + allocation.returnProcessingQuantity > 0);
  const quantitiesValid = dispatchedLines.every((line) => {
    const allocation = allocations.find((entry) => entry.orderLineId === line.id)!;
    const delivered = allocation.deliveredQuantity;
    const returning = allocation.returnProcessingQuantity;
    return Number.isInteger(delivered) && delivered >= 0 && Number.isInteger(returning) && returning >= 0 && delivered + returning <= line.quantity;
  });

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!hasAllocations || !quantitiesValid) return;
    startTransition(async () => {
      const result = await recordDeliveryOutcomesAction({
        orderId,
        expectedVersion: version,
        idempotencyKey: crypto.randomUUID(),
        reason: reason.trim() || null,
        allocations: allocations.filter((allocation) => allocation.deliveredQuantity + allocation.returnProcessingQuantity > 0),
      });
      if (result.ok) {
        toast.success(`${result.data.delivered} delivered · ${result.data.returnProcessing} in return processing.`);
        setOpen(false);
        router.refresh();
      } else {
        toast.error(result.error);
      }
    });
  };

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex flex-wrap items-center gap-2 text-base">
          <Truck className="size-4" /> Delivery outcomes
          {canRecordDelivery || canStartReturn ? (
            <Button size="sm" className="ml-auto" onClick={openWorkflow} disabled={pending || dispatchedLines.length === 0}>
              <PackageCheck className="size-3.5" /> Record Delivery / Return
            </Button>
          ) : null}
        </CardTitle>
        <CardDescription>Internal order status, courier status, and quantity outcomes remain separate records.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
          <OutcomeCount label="Dispatched" value={summary.dispatched} icon={<Truck className="size-3.5" />} />
          <OutcomeCount label="Delivered" value={summary.delivered} icon={<PackageCheck className="size-3.5" />} />
          <OutcomeCount label="Return processing" value={summary.returnProcessing} icon={<RotateCcw className="size-3.5" />} />
          <OutcomeCount label="Returned / restocked" value={summary.returned} />
          <OutcomeCount label="Damaged" value={summary.damaged} />
        </div>
        {dispatchedLines.length === 0 ? (
          <p className="rounded-md border bg-muted/20 p-3 text-center text-xs text-muted-foreground">
            {awaitingDispatch
              ? 'No dispatched quantities are available yet. Record dispatch first, then allocate the courier-reported delivery or return outcomes.'
              : 'No dispatched quantities remain to allocate.'}
          </p>
        ) : (
          <ul className="divide-y rounded-lg border">
            {dispatchedLines.map((line) => (
              <li key={line.id} className="flex flex-wrap items-center justify-between gap-2 p-2.5 text-sm">
                <div className="min-w-0">
                  <p className="break-words font-medium">{line.productTitle}{line.variantLabel ? <span className="text-muted-foreground"> · {line.variantLabel}</span> : null}</p>
                  <p className="font-mono text-xs text-muted-foreground">{line.sku}</p>
                </div>
                <Badge variant="outline">{line.quantity} dispatched</Badge>
              </li>
            ))}
          </ul>
        )}
      </CardContent>

      <ResponsiveDialog
        open={open}
        onOpenChange={setOpen}
        title="Record Delivery / Return"
        description="Allocate each dispatched quantity once. Return Processing is expected back; it does not restock until goods are physically marked as returned."
        maxWidth="max-w-2xl"
        contentClassName="py-0"
        footer={
          <>
            <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={pending}>Cancel</Button>
            <Button type="submit" form="delivery-outcomes-form" loading={pending} disabled={!hasAllocations || !quantitiesValid}>
              Record outcomes
            </Button>
          </>
        }
      >
        <form id="delivery-outcomes-form" onSubmit={submit} className="space-y-3 py-4">
          {dispatchedLines.map((line) => {
            const lineDraft = draft[line.id] ?? { delivered: '0', returning: '0' };
            const delivered = canRecordDelivery ? Number(lineDraft.delivered) || 0 : 0;
            const returning = canStartReturn ? Number(lineDraft.returning) || 0 : 0;
            const remaining = Math.max(0, line.quantity - delivered - returning);
            return (
              <div key={line.id} className="space-y-2 rounded-lg border p-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="break-words text-sm font-medium">{line.productTitle}{line.variantLabel ? <span className="text-muted-foreground"> · {line.variantLabel}</span> : null}</p>
                    <p className="font-mono text-[11px] text-muted-foreground">{line.sku} · {line.quantity} remaining</p>
                  </div>
                  <Badge variant="muted">Unallocated {remaining}</Badge>
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  {canRecordDelivery ? (
                    <div className="space-y-1">
                      <Label htmlFor={`delivered-${line.id}`} className="text-xs">Delivered quantity</Label>
                      <Input
                        id={`delivered-${line.id}`}
                        type="number"
                        min={0}
                        max={line.quantity}
                        step={1}
                        inputMode="numeric"
                        value={lineDraft.delivered}
                        onChange={(event) => setDraft((current) => ({ ...current, [line.id]: { ...lineDraft, delivered: event.target.value } }))}
                      />
                    </div>
                  ) : null}
                  {canStartReturn ? (
                    <div className="space-y-1">
                      <Label htmlFor={`returning-${line.id}`} className="text-xs">Return processing quantity</Label>
                      <Input
                        id={`returning-${line.id}`}
                        type="number"
                        min={0}
                        max={line.quantity}
                        step={1}
                        inputMode="numeric"
                        value={lineDraft.returning}
                        onChange={(event) => setDraft((current) => ({ ...current, [line.id]: { ...lineDraft, returning: event.target.value } }))}
                      />
                    </div>
                  ) : null}
                </div>
                {delivered + returning > line.quantity ? (
                  <p className="text-xs text-destructive">The combined outcome cannot exceed {line.quantity} units.</p>
                ) : null}
              </div>
            );
          })}
          {canStartReturn ? (
            <div className="space-y-1.5">
              <Label htmlFor="delivery-outcome-reason">Reason or note (optional)</Label>
              <Textarea id="delivery-outcome-reason" value={reason} onChange={(event) => setReason(event.target.value)} maxLength={500} rows={2} placeholder="Courier return note, delivery details, etc." />
            </div>
          ) : null}
          <p className="rounded-md border border-info/30 bg-info/5 p-2.5 text-xs text-muted-foreground">
            Unallocated quantities remain Dispatched. Return Processing creates an expected return only; use <strong>Mark as Returned</strong> when goods physically arrive to add them to sellable or damaged stock.
          </p>
        </form>
      </ResponsiveDialog>
    </Card>
  );
}

function OutcomeCount({ label, value, icon }: { label: string; value: number; icon?: React.ReactNode }) {
  return (
    <div className="rounded-md border bg-muted/20 px-2.5 py-2">
      <p className="flex items-center gap-1 text-[11px] text-muted-foreground">{icon}{label}</p>
      <p className="mt-0.5 text-lg font-semibold tabular-nums">{value}</p>
    </div>
  );
}
