'use client';
import { PreviewableImage } from '@/components/shared/image-preview';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { ArrowDownToLine, ChevronDown, Loader2, PackageOpen } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { generateIdempotencyKey } from '@/lib/utils';
import { applyRackInAction, applyRackOutAction } from '@/features/inventory/server/rack.actions';
import { useFlipLayout } from '@/features/inventory/ui/hooks/use-flip-layout';
import { RackSelect } from '@/features/inventory/ui/components/rack-select';
import type { PendingRackRow, RackOption } from '@/features/inventory/application/queries/rack-queries';

/** How long a completed card fades before it is removed from the list. */
const FADE_MS = 200;

/**
 * Rack-in and rack-out assignment workspace.
 *
 * Layout is a two-column grid where the viewport allows it and a single column
 * on a phone. Completing a pending task fades that card out, removes it from
 * local state, and FLIP-animates the survivors into their new positions — the
 * list never jumps because nothing waits on a page refresh. A partial
 * assignment keeps the card in place and updates its remaining quantity.
 *
 * Local state is authoritative once the user has assigned something: the
 * server action returns the new remaining quantity and pending version, so no
 * refresh is needed for correctness. A background `router.refresh()` still
 * runs to keep pagination honest, and its result is merged rather than
 * replacing the list, so an already-removed card cannot reappear or jump back.
 */
export function RackPendingWorkspace({
  task,
  rows,
  racks,
  canRackIn,
  canRackOut,
}: {
  task: 'IN' | 'OUT';
  rows: PendingRackRow[];
  racks: RackOption[];
  canRackIn: boolean;
  canRackOut: boolean;
}) {
  const router = useRouter();
  const [removed, setRemoved] = React.useState<Set<string>>(() => new Set());
  const [overrides, setOverrides] = React.useState<Map<string, PendingRackRow>>(() => new Map());
  const [fading, setFading] = React.useState<Set<string>>(() => new Set());
  const fadeTimers = React.useRef(new Map<string, number>());
  const { register, reset } = useFlipLayout({ durationMs: 280 });

  const rowsSignature = rows.map((row) => `${row.stockItemId}:${row.version}`).join('|');
  const taskSignature = `${task}:${rowsSignature}`;
  React.useEffect(() => {
    reset();
    // A fresh page from the server supersedes local removals once the removed
    // items have genuinely gone; anything still listed stays removed.
    setRemoved((current) => {
      if (current.size === 0) return current;
      const present = new Set(rows.map((row) => row.stockItemId));
      const next = new Set([...current].filter((id) => present.has(id)));
      return next.size === current.size ? current : next;
    });
    setOverrides((current) => {
      if (current.size === 0) return current;
      const present = new Map(rows.map((row) => [row.stockItemId, row]));
      const next = new Map(current);
      for (const [id, override] of current) {
        const fresh = present.get(id);
        // The server has caught up — drop the local override.
        if (!fresh || fresh.version >= override.version) next.delete(id);
      }
      return next.size === current.size ? current : next;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [taskSignature]);

  React.useEffect(() => () => {
    for (const timer of fadeTimers.current.values()) window.clearTimeout(timer);
    fadeTimers.current.clear();
  }, []);

  const visibleRows = React.useMemo(
    () => rows
      .filter((row) => !removed.has(row.stockItemId))
      .map((row) => overrides.get(row.stockItemId) ?? row),
    [rows, removed, overrides],
  );

  const markCompleted = React.useCallback((stockItemId: string) => {
    setFading((current) => new Set(current).add(stockItemId));
    const timer = window.setTimeout(() => {
      fadeTimers.current.delete(stockItemId);
      setFading((current) => {
        const next = new Set(current);
        next.delete(stockItemId);
        return next;
      });
      setRemoved((current) => new Set(current).add(stockItemId));
    }, FADE_MS);
    fadeTimers.current.set(stockItemId, timer);
  }, []);

  const applyPartial = React.useCallback((next: PendingRackRow) => {
    setOverrides((current) => new Map(current).set(next.stockItemId, next));
  }, []);

  if (visibleRows.length === 0) {
    return (
      <Card>
        <CardContent className="p-6">
          <div className="mx-auto flex max-w-md flex-col items-center gap-2 text-center">
            <PackageOpen className="size-8 text-muted-foreground" />
            <h2 className="font-semibold">No pending rack-{task.toLowerCase()}</h2>
            <p className="text-sm text-muted-foreground">
              {task === 'IN' ? 'Stock waiting to be put away will appear here.' : 'Stock waiting to be taken out of a rack will appear here.'}
            </p>
          </div>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="grid grid-cols-1 gap-3 lg:grid-cols-2" data-testid="rack-assignment-grid">
      {visibleRows.map((row) => (
        <div
          key={row.stockItemId}
          ref={register(row.stockItemId)}
          data-pending-item={row.stockItemId}
          data-fading={fading.has(row.stockItemId) ? 'true' : undefined}
          className={`transition-opacity duration-200 ${fading.has(row.stockItemId) ? 'pointer-events-none opacity-40' : 'opacity-100'}`}
        >
          {task === 'IN' ? (
            <RackInCard
              row={row}
              racks={racks}
              canRackIn={canRackIn}
              onCompleted={() => markCompleted(row.stockItemId)}
              onPartial={applyPartial}
              onBackgroundRefresh={() => router.refresh()}
            />
          ) : (
            <RackOutCard
              row={row}
              canRackOut={canRackOut}
              onCompleted={() => markCompleted(row.stockItemId)}
              onPartial={applyPartial}
              onBackgroundRefresh={() => router.refresh()}
            />
          )}
        </div>
      ))}
    </div>
  );
}

type CardCallbacks = {
  onCompleted: () => void;
  onPartial: (next: PendingRackRow) => void;
  onBackgroundRefresh: () => void;
};

function RackInCard({ row, racks, canRackIn, onCompleted, onPartial, onBackgroundRefresh }: CardCallbacks & { row: PendingRackRow; racks: RackOption[]; canRackIn: boolean }) {
  const [rackId, setRackId] = React.useState('');
  const [quantity, setQuantity] = React.useState(String(row.pendingIn));
  const [pending, startTransition] = React.useTransition();

  React.useEffect(() => {
    setQuantity(String(row.pendingIn));
  }, [row.pendingIn]);

  const assign = (event: React.FormEvent) => {
    event.preventDefault();
    if (!rackId) return;
    const assigned = Number(quantity);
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
        if (result.code === 'CONFLICT' || result.code === 'VERSION_CONFLICT') onBackgroundRefresh();
        return;
      }
      toast.success(`Assigned ${result.data.quantity} to the rack.`);
      if (result.data.pendingRemaining === 0) {
        // Fully done: fade, remove, let the siblings reflow. No page refresh
        // is allowed to make the remaining cards jump.
        onCompleted();
      } else {
        // Partial: the card stays and shows what is still outstanding.
        onPartial({
          ...row,
          pendingIn: result.data.pendingRemaining,
          version: result.data.pendingVersion,
        });
        setRackId('');
      }
    });
    void assigned;
  };

  return (
    <Card className="h-full">
      <CardContent className="space-y-3 p-4">
        <ItemHeading row={row} />
        <div className="flex flex-wrap items-center gap-2">
          <Badge className="border-warning/40 bg-warning/10 text-warning-foreground">
            Rack-in pending <span className="ml-1 tabular-nums">{row.pendingIn}</span>
          </Badge>
        </div>
        {canRackIn ? racks.length ? (
          <form className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_7rem_auto] sm:items-end" onSubmit={assign}>
            <div className="space-y-1.5">
              <Label htmlFor={`rack-in-select-${row.stockItemId}`}>Rack</Label>
              <RackSelect
                id={`rack-in-select-${row.stockItemId}`}
                value={rackId}
                onChange={setRackId}
                options={racks}
                disabled={pending}
                ariaLabel={`Rack for ${row.sku}`}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`rack-in-qty-${row.stockItemId}`}>Quantity</Label>
              <Input id={`rack-in-qty-${row.stockItemId}`} type="number" inputMode="numeric" min="1" max={row.pendingIn} step="1" value={quantity} onChange={(event) => setQuantity(event.target.value)} disabled={pending} />
            </div>
            <Button type="submit" disabled={pending || !rackId || !Number(quantity) || Number(quantity) > row.pendingIn}>
              {pending ? <Loader2 className="size-4 animate-spin" /> : <ArrowDownToLine className="size-4" />} Assign
            </Button>
          </form>
        ) : <p className="text-sm text-muted-foreground">Add a rack before assigning stock.</p> : <p className="text-sm text-muted-foreground">You do not have permission to assign stock to racks.</p>}
      </CardContent>
    </Card>
  );
}

function RackOutCard({ row, canRackOut, onCompleted, onPartial, onBackgroundRefresh }: CardCallbacks & { row: PendingRackRow; canRackOut: boolean }) {
  const [expanded, setExpanded] = React.useState(false);
  const [rackId, setRackId] = React.useState('');
  const [quantity, setQuantity] = React.useState(String(Math.min(row.pendingOut, row.rackStocks[0]?.quantity ?? row.pendingOut)));
  const [pending, startTransition] = React.useTransition();
  const totalRackStock = row.rackStocks.reduce((total, rack) => total + rack.quantity, 0);
  const notYetRacked = Math.max(0, row.pendingOut - totalRackStock);
  const selectedRack = row.rackStocks.find((rack) => rack.rackId === rackId);
  const manualMax = Math.min(row.pendingOut, selectedRack?.quantity ?? 0);

  React.useEffect(() => {
    setQuantity(String(Math.min(row.pendingOut, row.rackStocks[0]?.quantity ?? row.pendingOut)));
  }, [row.pendingOut, row.rackStocks]);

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
        if (result.code === 'CONFLICT' || result.code === 'VERSION_CONFLICT') onBackgroundRefresh();
        return;
      }
      toast.success(`Removed ${result.data.quantity} from Rack ${selectedRack.rackNumber}.`);
      if (result.data.pendingRemaining === 0) {
        onCompleted();
      } else {
        const taken = result.data.quantity;
        // The card stays. Its remaining quantity drops, and the rack it came
        // from is credited locally so the next assignment in the same session
        // sees the right ceiling without a refresh.
        onPartial({
          ...row,
          pendingOut: result.data.pendingRemaining,
          version: result.data.pendingVersion,
          rackStocks: row.rackStocks
            .map((rack) => rack.rackId === selectedRack.rackId
              ? { ...rack, quantity: Math.max(0, rack.quantity - taken), version: rack.version + 1 }
              : rack)
            .filter((rack) => rack.quantity > 0),
        });
        setRackId('');
        setExpanded(true);
      }
    });
  };

  return (
    <Card className="h-full overflow-hidden">
      <CardContent className="p-0">
        <button type="button" className="flex min-h-16 w-full items-center gap-3 p-4 text-left hover:bg-accent/30" aria-expanded={expanded} onClick={() => setExpanded((value) => !value)}>
          <ItemImage row={row} />
          <span className="min-w-0 flex-1"><span className="block truncate font-mono text-sm font-semibold">{row.sku}</span><span className="block truncate text-xs text-muted-foreground">{row.title}{row.variantLabel ? ` · ${row.variantLabel}` : ''}</span></span>
          <span className="shrink-0 text-right">
            <span className="block font-semibold tabular-nums">{row.pendingOut}</span>
            <span className="text-xs text-muted-foreground">pending out</span>
          </span>
          <ChevronDown className={`size-4 shrink-0 transition-transform ${expanded ? 'rotate-180' : ''}`} aria-hidden="true" />
        </button>
        {notYetRacked > 0 ? <div className="mx-4 mb-3"><Badge className="border-warning/40 bg-warning/10 text-warning-foreground">{notYetRacked} not yet in a rack</Badge></div> : null}
        {expanded ? (
          <div className="space-y-4 border-t p-4">
            {canRackOut ? (
              <form className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_7rem_auto] sm:items-end" onSubmit={outManually}>
                <div className="space-y-1.5">
                  <Label htmlFor={`rack-out-select-${row.stockItemId}`}>Source rack</Label>
                  <RackSelect
                    id={`rack-out-select-${row.stockItemId}`}
                    value={rackId}
                    onChange={(nextId) => {
                      setRackId(nextId);
                      // Picking a source rack still pre-fills the quantity with
                      // what that rack actually holds, capped by what is pending.
                      const choice = row.rackStocks.find((rack) => rack.rackId === nextId);
                      setQuantity(String(Math.min(row.pendingOut, choice?.quantity ?? row.pendingOut)));
                    }}
                    options={row.rackStocks.map((rack) => ({ id: rack.rackId, number: rack.rackNumber, hint: `${rack.quantity} available` }))}
                    disabled={pending || row.rackStocks.length === 0}
                    ariaLabel={`Source rack for ${row.sku}`}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor={`rack-out-qty-${row.stockItemId}`}>Quantity</Label>
                  <Input id={`rack-out-qty-${row.stockItemId}`} type="number" inputMode="numeric" min="1" max={manualMax || undefined} step="1" value={quantity} onChange={(event) => setQuantity(event.target.value)} disabled={pending || !selectedRack} />
                </div>
                <Button type="submit" variant="outline" disabled={pending || !selectedRack || !Number(quantity) || Number(quantity) > manualMax}>
                  {pending ? <Loader2 className="size-4 animate-spin" /> : <ArrowDownToLine className="size-4" />} Remove
                </Button>
              </form>
            ) : <p className="text-sm text-muted-foreground">You do not have permission to remove stock from racks.</p>}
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
  return (
    <PreviewableImage
      src={row.imageUrl}
      alt={`${row.title} image`}
      className="size-12 shrink-0 rounded-lg"
      placeholder={<PackageOpen className="size-5 text-muted-foreground" />}
    />
  );
}
