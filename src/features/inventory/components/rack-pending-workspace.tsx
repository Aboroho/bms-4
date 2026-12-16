'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { ArrowDownToLine, ChevronDown, Loader2, PackageOpen, Sparkles } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { generateIdempotencyKey } from '@/lib/utils';
import { applyRackInAction, applyRackOutAction, applyRackOutPlanAction, createRackOutPlanAction } from '@/features/inventory/rack-actions';
import type { RackOutPlanInput } from '@/features/inventory/rack-schemas';
import type { PendingRackRow, RackOption } from '@/features/inventory/rack-queries';

const selectClass = 'min-h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-sm';
type Plan = Extract<Awaited<ReturnType<typeof createRackOutPlanAction>>, { ok: true }>['data'];

export function RackPendingWorkspace({
  storeId,
  task,
  rows,
  racks,
  canRackIn,
  canRackOut,
}: {
  storeId: string;
  task: 'IN' | 'OUT';
  rows: PendingRackRow[];
  racks: RackOption[];
  canRackIn: boolean;
  canRackOut: boolean;
}) {
  return (
    <div className="space-y-3">
      {rows.length === 0 ? (
        <Card><CardContent className="p-6"><div className="mx-auto flex max-w-md flex-col items-center gap-2 text-center"><PackageOpen className="size-8 text-muted-foreground" /><h2 className="font-semibold">No pending rack-{task.toLowerCase()}</h2><p className="text-sm text-muted-foreground">{task === 'IN' ? 'Stock entering On hand will appear here until it is put into a rack.' : 'Outgoing stock appears here until it is removed from its rack.'}</p></div></CardContent></Card>
      ) : task === 'IN' ? (
        <div className="space-y-3">{rows.map((row) => <RackInCard key={row.stockItemId} row={row} racks={racks} canRackIn={canRackIn} />)}</div>
      ) : (
        <div className="space-y-3">{rows.map((row) => <RackOutCard key={row.stockItemId} row={row} storeId={storeId} canRackOut={canRackOut} />)}</div>
      )}
    </div>
  );
}

function RackInCard({ row, racks, canRackIn }: { row: PendingRackRow; racks: RackOption[]; canRackIn: boolean }) {
  const router = useRouter();
  const [rackId, setRackId] = React.useState('');
  const [quantity, setQuantity] = React.useState(String(row.pendingIn));
  const [pending, startTransition] = React.useTransition();
  const [fading, setFading] = React.useState(false);

  React.useEffect(() => {
    setRackId('');
    setQuantity(String(row.pendingIn));
    setFading(false);
  }, [row.version, row.pendingIn]);

  const assign = (event: React.FormEvent) => {
    event.preventDefault();
    if (!rackId) return;
    startTransition(async () => {
      const result = await applyRackInAction({
        rackId,
        stockItemId: row.stockItemId,
        task: 'IN',
        quantity,
        expectedPendingVersion: row.version,
        idempotencyKey: generateIdempotencyKey(),
      });
      if (!result.ok) {
        toast.error(result.error);
        if (result.code === 'CONFLICT' || result.code === 'VERSION_CONFLICT') router.refresh();
        return;
      }
      toast.success(`Assigned ${result.data.quantity} unit(s) to the rack.`);
      if (result.data.pendingRemaining === 0) {
        setFading(true);
        window.setTimeout(() => router.refresh(), 250);
      } else router.refresh();
    });
  };

  return (
    <Card className={`transition-opacity duration-200 ${fading ? 'pointer-events-none opacity-0' : ''}`}>
      <CardContent className="space-y-3 p-4">
        <ItemHeading row={row} />
        <div className="flex flex-wrap items-center gap-2"><Badge variant="outline">Pending rack-in {row.pendingIn}</Badge></div>
        {canRackIn ? racks.length ? (
          <form className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_8rem_auto] sm:items-end" onSubmit={assign}>
            <div className="space-y-1.5">
              <Label htmlFor={`rack-in-select-${row.stockItemId}`}>Choose rack (no recommendation)</Label>
              <select id={`rack-in-select-${row.stockItemId}`} className={selectClass} value={rackId} onChange={(event) => setRackId(event.target.value)} disabled={pending} required>
                <option value="">Select a rack…</option>
                {racks.map((rack) => <option key={rack.id} value={rack.id}>Rack {rack.number}</option>)}
              </select>
            </div>
            <div className="space-y-1.5"><Label htmlFor={`rack-in-qty-${row.stockItemId}`}>Assign quantity</Label><Input id={`rack-in-qty-${row.stockItemId}`} type="number" inputMode="numeric" min="1" max={row.pendingIn} step="1" value={quantity} onChange={(event) => setQuantity(event.target.value)} disabled={pending} className="min-h-11" /></div>
            <Button type="submit" className="min-h-11" disabled={pending || !rackId || !Number(quantity) || Number(quantity) > row.pendingIn}>{pending ? <Loader2 className="size-4 animate-spin" /> : <ArrowDownToLine className="size-4" />} Assign</Button>
          </form>
        ) : <p className="text-sm text-muted-foreground">Create a rack before assigning incoming stock.</p> : <p className="text-sm text-muted-foreground">You can view this task, but do not have permission to move stock into racks.</p>}
      </CardContent>
    </Card>
  );
}

function RackOutCard({ row, storeId, canRackOut }: { row: PendingRackRow; storeId: string; canRackOut: boolean }) {
  const router = useRouter();
  const [expanded, setExpanded] = React.useState(false);
  const [rackId, setRackId] = React.useState('');
  const [quantity, setQuantity] = React.useState(String(Math.min(row.pendingOut, row.rackStocks[0]?.quantity ?? row.pendingOut)));
  const [plan, setPlan] = React.useState<Plan | null>(null);
  const [pending, startTransition] = React.useTransition();
  const [fading, setFading] = React.useState(false);
  const totalRackStock = row.rackStocks.reduce((total, rack) => total + rack.quantity, 0);
  const notYetRacked = Math.max(0, row.pendingOut - totalRackStock);
  const selectedRack = row.rackStocks.find((rack) => rack.rackId === rackId);
  const manualMax = Math.min(row.pendingOut, selectedRack?.quantity ?? 0);

  React.useEffect(() => {
    setRackId('');
    setQuantity(String(Math.min(row.pendingOut, row.rackStocks[0]?.quantity ?? row.pendingOut)));
    setPlan(null);
    setFading(false);
  }, [row.version, row.pendingOut, row.rackStocks]);

  const generatePlan = () => {
    startTransition(async () => {
      const result = await createRackOutPlanAction({ storeId, stockItemId: row.stockItemId, expectedPendingVersion: row.version, expectedPendingOut: row.pendingOut });
      if (!result.ok) {
        toast.error(result.error);
        if (result.code === 'CONFLICT' || result.code === 'VERSION_CONFLICT') router.refresh();
        return;
      }
      setPlan(result.data);
    });
  };

  const outManually = (event: React.FormEvent) => {
    event.preventDefault();
    if (!selectedRack || !canRackOut) return;
    startTransition(async () => {
      const result = await applyRackOutAction({
        rackId: selectedRack.rackId,
        stockItemId: row.stockItemId,
        task: 'OUT',
        quantity,
        expectedStockVersion: selectedRack.version,
        expectedPendingVersion: row.version,
        idempotencyKey: generateIdempotencyKey(),
      });
      if (!result.ok) {
        toast.error(result.error);
        if (result.code === 'CONFLICT' || result.code === 'VERSION_CONFLICT') router.refresh();
        return;
      }
      toast.success(`Removed ${result.data.quantity} unit(s) from Rack ${selectedRack.rackNumber}.`);
      if (result.data.pendingRemaining === 0) {
        setFading(true);
        window.setTimeout(() => router.refresh(), 250);
      } else router.refresh();
    });
  };

  const outAll = () => {
    if (!plan || plan.rows.length === 0) return;
    startTransition(async () => {
      const result = await applyRackOutPlanAction({
        storeId,
        stockItemId: row.stockItemId,
        expectedPendingVersion: plan.expectedPendingVersion,
        expectedPendingOut: plan.expectedPendingOut,
        rows: plan.rows.map(({ rackId: plannedRackId, quantity: plannedQuantity, expectedRackQuantity, expectedStockVersion }) => ({
          rackId: plannedRackId,
          quantity: plannedQuantity,
          expectedRackQuantity,
          expectedStockVersion,
        })),
        idempotencyKey: generateIdempotencyKey(),
      } as RackOutPlanInput);
      if (!result.ok) {
        toast.error(result.error);
        setPlan(null);
        if (result.code === 'CONFLICT' || result.code === 'VERSION_CONFLICT') router.refresh();
        return;
      }
      toast.success(`Removed ${result.data.applied} unit(s) using the saved pick plan.`);
      setPlan(null);
      if (result.data.pendingOutRemaining === 0) {
        setFading(true);
        window.setTimeout(() => router.refresh(), 250);
      } else router.refresh();
    });
  };

  return (
    <Card className={`overflow-hidden transition-opacity duration-200 ${fading ? 'pointer-events-none opacity-0' : ''}`}>
      <CardContent className="p-0">
        <button type="button" className="flex min-h-16 w-full items-center gap-3 p-4 text-left hover:bg-accent/30" aria-expanded={expanded} onClick={() => setExpanded((value) => !value)}>
          <ItemImage row={row} />
          <span className="min-w-0 flex-1"><span className="block truncate font-mono text-sm font-semibold">{row.sku}</span><span className="block truncate text-xs text-muted-foreground">{row.title}{row.variantLabel ? ` · ${row.variantLabel}` : ''}</span></span>
          <span className="shrink-0 text-right"><span className="block font-semibold tabular-nums">{row.pendingOut}</span><span className="text-[11px] text-muted-foreground">pending out</span></span>
          <ChevronDown className={`size-4 shrink-0 transition-transform ${expanded ? 'rotate-180' : ''}`} aria-hidden="true" />
        </button>
        {notYetRacked > 0 ? <div className="mx-4 mb-3"><Badge className="border-warning/40 bg-warning/10 text-warning-foreground">{notYetRacked} not yet racked</Badge></div> : null}
        {expanded ? (
          <div className="space-y-4 border-t p-4">
            {canRackOut ? (
              <>
                <form className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_8rem_auto] sm:items-end" onSubmit={outManually}>
                  <div className="space-y-1.5">
                    <Label htmlFor={`rack-out-select-${row.stockItemId}`}>Choose source rack</Label>
                    <select id={`rack-out-select-${row.stockItemId}`} className={selectClass} value={rackId} onChange={(event) => { setRackId(event.target.value); const choice = row.rackStocks.find((rack) => rack.rackId === event.target.value); setQuantity(String(Math.min(row.pendingOut, choice?.quantity ?? row.pendingOut))); }} disabled={pending || row.rackStocks.length === 0}>
                      <option value="">Select a rack…</option>
                      {row.rackStocks.map((rack) => <option key={rack.rackId} value={rack.rackId}>Rack {rack.rackNumber} · {rack.quantity} units</option>)}
                    </select>
                  </div>
                  <div className="space-y-1.5"><Label htmlFor={`rack-out-qty-${row.stockItemId}`}>Out quantity</Label><Input id={`rack-out-qty-${row.stockItemId}`} type="number" inputMode="numeric" min="1" max={manualMax || undefined} step="1" value={quantity} onChange={(event) => setQuantity(event.target.value)} disabled={pending || !selectedRack} className="min-h-11" /></div>
                  <Button type="submit" variant="outline" className="min-h-11" disabled={pending || !selectedRack || !Number(quantity) || Number(quantity) > manualMax}>{pending ? <Loader2 className="size-4 animate-spin" /> : <ArrowDownToLine className="size-4" />} Out</Button>
                </form>
                <div className="rounded-xl border border-primary/20 bg-primary/5 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div><p className="flex items-center gap-1.5 text-sm font-semibold"><Sparkles className="size-4 text-primary" /> Default out</p><p className="mt-1 text-xs text-muted-foreground">Plan once by lowest rack quantity, then rack number. The plan will not be recalculated.</p></div>
                    {!plan ? <Button type="button" variant="outline" className="min-h-11" onClick={generatePlan} disabled={pending}>{pending ? <Loader2 className="size-4 animate-spin" /> : null} Generate plan</Button> : null}
                  </div>
                  {plan ? (
                    <div className="mt-3 space-y-3">
                      {plan.rows.length ? <ol className="space-y-2" aria-label="Fixed rack out plan">{plan.rows.map((plannedRow, index) => <li key={`${plannedRow.rackId}-${index}`} className="flex min-h-11 items-center justify-between rounded-lg border bg-background px-3 py-2 text-sm"><span>Rack {plannedRow.rackNumber}</span><span className="font-semibold tabular-nums">{plannedRow.quantity} unit(s)</span></li>)}</ol> : <p className="text-sm text-muted-foreground">No rack stock is available for this pending quantity.</p>}
                      {plan.shortfall > 0 ? <p className="text-sm font-medium text-warning-foreground">{plan.shortfall} not yet racked; put it away before it can be removed.</p> : null}
                      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                        <Button type="button" variant="ghost" className="min-h-11" onClick={() => setPlan(null)} disabled={pending}>Cancel plan</Button>
                        <Button type="button" className="min-h-11" onClick={outAll} disabled={pending || plan.rows.length === 0}>{pending ? <Loader2 className="size-4 animate-spin" /> : null} Out all ({plan.planned})</Button>
                      </div>
                    </div>
                  ) : null}
                </div>
              </>
            ) : <p className="text-sm text-muted-foreground">You can view this task, but do not have permission to remove stock from racks.</p>}
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

function ItemHeading({ row }: { row: PendingRackRow }) {
  return <div className="flex items-center gap-3"><ItemImage row={row} /><div className="min-w-0"><p className="truncate font-mono text-sm font-semibold">{row.sku}</p><p className="truncate text-xs text-muted-foreground">{row.title}{row.variantLabel ? ` · ${row.variantLabel}` : ''}</p></div></div>;
}

function ItemImage({ row }: { row: PendingRackRow }) {
  return row.imageUrl ? <img src={row.imageUrl} alt="" className="size-12 shrink-0 rounded-lg border object-cover" loading="lazy" /> : <span className="flex size-12 shrink-0 items-center justify-center rounded-lg border bg-muted"><PackageOpen className="size-5 text-muted-foreground" /></span>;
}
