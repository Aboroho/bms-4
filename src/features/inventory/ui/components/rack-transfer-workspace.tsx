'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowDown, ArrowLeft, ArrowLeftRight, ArrowRight, ArrowUp, Loader2, PackageOpen, Search } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { generateIdempotencyKey } from '@/lib/utils';
import { loadRackTransferItemsAction, transferRackStockAction } from '@/features/inventory/server/rack.actions';
import { RackPageHeader, type RackSectionKey } from '@/features/inventory/ui/components//rack-page-header';
import type { RackOption, RackTransferItem } from '@/features/inventory/application/queries/rack-queries';
import type { RackStoreChoice } from '@/features/inventory/ui/components//rack-store-selector';
import { stageRackTransferMove } from '@/features/inventory/domain/policies/rack.policy';
import { can } from '@/lib/auth/authorize';

type StagedMove = {
  stockItemId: string;
  sku: string;
  title: string;
  variantLabel: string | null;
  imageUrl: string | null;
  netQuantity: number;
  expectedRackAQuantity: number;
  expectedRackAVersion: number;
  expectedRackBQuantity: number;
  expectedRackBVersion: number;
};

type TransferPageResult = Awaited<ReturnType<typeof loadRackTransferItemsAction>>;
const PAGE_SIZE = 20;

export function RackTransferWorkspace({
  store,
  stores,
  availableSections,
  racks,
  initialRackAId,
  initialRackBId,
  initialRows,
  initialTotal,
  initialQuery,
  initialPage,
}: {
  store: RackStoreChoice;
  stores: RackStoreChoice[];
  availableSections: RackSectionKey[];
  racks: RackOption[];
  initialRackAId: string;
  initialRackBId: string;
  initialRows: RackTransferItem[];
  initialTotal: number;
  initialQuery: string;
  initialPage: number;
}) {
  const router = useRouter();
  const [rackAId, setRackAId] = React.useState(initialRackAId);
  const [rackBId, setRackBId] = React.useState(initialRackBId);
  const [rows, setRows] = React.useState(initialRows);
  const [total, setTotal] = React.useState(initialTotal);
  const [query, setQuery] = React.useState(initialQuery);
  const [page, setPage] = React.useState(initialPage);
  const [searchDraft, setSearchDraft] = React.useState(initialQuery);
  const [staged, setStaged] = React.useState<Map<string, StagedMove>>(() => new Map());
  const [amounts, setAmounts] = React.useState<Record<string, string>>({});
  const [loading, setLoading] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const idempotencyKey = React.useRef(generateIdempotencyKey());
  const hasUnsavedChanges = staged.size > 0;
  const rackA = racks.find((rack) => rack.id === rackAId);
  const rackB = racks.find((rack) => rack.id === rackBId);

  const loadPage = React.useCallback(async (next: { rackAId: string; rackBId: string; q: string; page: number }) => {
    if (!next.rackAId || !next.rackBId || next.rackAId === next.rackBId) {
      setRows([]);
      setTotal(0);
      return;
    }
    setLoading(true);
    const result: TransferPageResult = await loadRackTransferItemsAction({ storeId: store.id, ...next, pageSize: PAGE_SIZE });
    setLoading(false);
    if (!result.ok) {
      toast.error(result.error);
      setRows([]);
      setTotal(0);
      return;
    }
    setRows(result.data.rows);
    setTotal(result.data.total);
    setRackAId(next.rackAId);
    setRackBId(next.rackBId);
    setQuery(next.q);
    setSearchDraft(next.q);
    setPage(next.page);
    setAmounts({});
  }, [store.id]);

  React.useEffect(() => {
    const unsaved = () => staged.size > 0;
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (!unsaved()) return;
      event.preventDefault();
      event.returnValue = '';
    };
    const guardNavigation = (event: MouseEvent) => {
      if (!unsaved()) return;
      const target = event.target instanceof Element ? event.target.closest('a[href]') : null;
      if (!(target instanceof HTMLAnchorElement)) return;
      if (target.origin !== window.location.origin || target.pathname === window.location.pathname) return;
      if (!window.confirm('You have unsaved rack transfers. Leave this page and discard them?')) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    };
    window.addEventListener('beforeunload', beforeUnload);
    document.addEventListener('click', guardNavigation, true);
    return () => {
      window.removeEventListener('beforeunload', beforeUnload);
      document.removeEventListener('click', guardNavigation, true);
    };
  }, [staged]);

  const handleRackChange = (side: 'A' | 'B', nextId: string) => {
    const other = side === 'A' ? rackBId : rackAId;
    if (nextId === other) {
      toast.error('Choose two different racks.');
      return;
    }
    if (staged.size > 0 && !window.confirm('Discard the staged moves and change the rack pair?')) return;
    setStaged(new Map());
    const nextA = side === 'A' ? nextId : rackAId;
    const nextB = side === 'B' ? nextId : rackBId;
    setRackAId(nextA);
    setRackBId(nextB);
    setQuery('');
    setSearchDraft('');
    setPage(1);
    void loadPage({ rackAId: nextA, rackBId: nextB, q: '', page: 1 });
  };

  const stageMove = (row: RackTransferItem, direction: 'A_TO_B' | 'B_TO_A') => {
    const amount = Number(amounts[row.stockItemId] ?? '');
    const existing = staged.get(row.stockItemId);
    const current = existing?.netQuantity ?? 0;
    const rackAQuantity = existing?.expectedRackAQuantity ?? row.quantityA;
    const rackBQuantity = existing?.expectedRackBQuantity ?? row.quantityB;
    const next = stageRackTransferMove(current, direction, amount, rackAQuantity, rackBQuantity);
    if (!next.ok) {
      toast.error(next.error);
      return;
    }
    setStaged((currentStaged) => {
      const nextStaged = new Map(currentStaged);
      if (next.netQuantity === 0) nextStaged.delete(row.stockItemId);
      else nextStaged.set(row.stockItemId, {
        stockItemId: row.stockItemId,
        sku: row.sku,
        title: row.title,
        variantLabel: row.variantLabel,
        imageUrl: row.imageUrl,
        netQuantity: next.netQuantity,
        expectedRackAQuantity: existing?.expectedRackAQuantity ?? row.quantityA,
        expectedRackAVersion: existing?.expectedRackAVersion ?? row.versionA,
        expectedRackBQuantity: existing?.expectedRackBQuantity ?? row.quantityB,
        expectedRackBVersion: existing?.expectedRackBVersion ?? row.versionB,
      });
      return nextStaged;
    });
    setAmounts((currentAmounts) => ({ ...currentAmounts, [row.stockItemId]: '' }));
  };

  const saveMoves = async () => {
    const moves = [...staged.values()].map((move) => ({
      stockItemId: move.stockItemId,
      fromRackId: move.netQuantity > 0 ? rackAId : rackBId,
      toRackId: move.netQuantity > 0 ? rackBId : rackAId,
      quantity: Math.abs(move.netQuantity),
      expectedRackAQuantity: move.expectedRackAQuantity,
      expectedRackAVersion: move.expectedRackAVersion,
      expectedRackBQuantity: move.expectedRackBQuantity,
      expectedRackBVersion: move.expectedRackBVersion,
    }));
    if (moves.length === 0) return;
    setSaving(true);
    const result = await transferRackStockAction({ storeId: store.id, rackAId, rackBId, moves, idempotencyKey: idempotencyKey.current });
    setSaving(false);
    if (!result.ok) {
      toast.error(`${result.error} Staged moves were cleared so you can review the refreshed quantities.`);
      setStaged(new Map());
      await loadPage({ rackAId, rackBId, q: query, page });
      return;
    }
    idempotencyKey.current = generateIdempotencyKey();
    setStaged(new Map());
    toast.success(`Moved ${result.data.movedUnits} unit(s) across ${result.data.movedVariants} variant(s).`);
    await loadPage({ rackAId, rackBId, q: query, page });
    router.refresh();
  };

  return (
    <div className="space-y-4">
      <RackPageHeader
        title="Rack transfer"
        description={`${store.name} · move stock between two racks.`}
        active="transfer"
        stores={stores}
        storeId={store.id}
        availableSections={availableSections}
        hasUnsavedChanges={hasUnsavedChanges}
      />

      {racks.length < 2 ? (
        <Card><CardContent className="p-6 text-center"><PackageOpen className="mx-auto size-8 text-muted-foreground" /><h2 className="mt-2 font-semibold">Two racks are needed</h2><p className="mt-1 text-sm text-muted-foreground">Add two racks before transferring stock.</p><Button asChild variant="outline" className="mt-4 min-h-11"><Link href={`/inventory/racks?store=${encodeURIComponent(store.id)}`}>Open rack list</Link></Button></CardContent></Card>
      ) : (
        <>
          <Card><CardContent className="grid gap-3 p-4 sm:grid-cols-2">
            <div className="space-y-1.5"><Label htmlFor="rack-transfer-a">Rack A</Label><select id="rack-transfer-a" value={rackAId} onChange={(event) => handleRackChange('A', event.target.value)} disabled={loading || saving} className="min-h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-sm">{racks.filter((rack) => rack.id !== rackBId).map((rack) => <option key={rack.id} value={rack.id}>Rack {rack.number}</option>)}</select></div>
            <div className="space-y-1.5"><Label htmlFor="rack-transfer-b">Rack B</Label><select id="rack-transfer-b" value={rackBId} onChange={(event) => handleRackChange('B', event.target.value)} disabled={loading || saving} className="min-h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-sm">{racks.filter((rack) => rack.id !== rackAId).map((rack) => <option key={rack.id} value={rack.id}>Rack {rack.number}</option>)}</select></div>
          </CardContent></Card>

          <form className="flex flex-col gap-2 sm:flex-row" onSubmit={(event) => { event.preventDefault(); void loadPage({ rackAId, rackBId, q: searchDraft.trim(), page: 1 }); }}>
            <label htmlFor="rack-transfer-search" className="sr-only">Search items by SKU or name</label>
            <Input id="rack-transfer-search" value={searchDraft} onChange={(event) => setSearchDraft(event.target.value)} placeholder="Search SKU or variant name" className="min-h-11" />
            <Button type="submit" variant="outline" className="min-h-11" disabled={loading}><Search className="size-4" /> Search</Button>
          </form>

          {hasUnsavedChanges ? (
            <Card className="border-primary/30 bg-primary/5"><CardContent className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center">
              <div className="min-w-0 flex-1"><p className="font-semibold">{staged.size} staged variant move(s)</p><p className="text-sm text-muted-foreground">Not saved yet.</p><ul className="mt-2 flex flex-wrap gap-2">{[...staged.values()].map((move) => <li key={move.stockItemId}><Badge variant="secondary">{move.sku}: {move.netQuantity > 0 ? `${rackA?.number} → ${rackB?.number}` : `${rackB?.number} → ${rackA?.number}`} · {Math.abs(move.netQuantity)}</Badge></li>)}</ul></div>
              <div className="flex shrink-0 gap-2"><Button type="button" variant="outline" className="min-h-11" onClick={() => { if (window.confirm('Discard all staged rack moves?')) setStaged(new Map()); }} disabled={saving}>Discard</Button><Button type="button" className="min-h-11" onClick={() => void saveMoves()} disabled={saving}>{saving ? <Loader2 className="size-4 animate-spin" /> : <ArrowLeftRight className="size-4" />} Save all</Button></div>
            </CardContent></Card>
          ) : null}

          {loading ? <div className="flex min-h-24 items-center justify-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" /> Loading rack stock…</div> : rows.length === 0 ? (
            <Card><CardContent className="p-6 text-center"><PackageOpen className="mx-auto size-8 text-muted-foreground" /><h2 className="mt-2 font-semibold">No stock in these racks</h2><p className="mt-1 text-sm text-muted-foreground">Only items held in either rack are listed.</p></CardContent></Card>
          ) : (
            <div className="space-y-3">
              {rows.map((row) => {
                const stagedMove = staged.get(row.stockItemId);
                const net = stagedMove?.netQuantity ?? 0;
                const snapshotA = stagedMove?.expectedRackAQuantity ?? row.quantityA;
                const snapshotB = stagedMove?.expectedRackBQuantity ?? row.quantityB;
                const isStale = Boolean(stagedMove && (
                  stagedMove.expectedRackAQuantity !== row.quantityA || stagedMove.expectedRackAVersion !== row.versionA ||
                  stagedMove.expectedRackBQuantity !== row.quantityB || stagedMove.expectedRackBVersion !== row.versionB
                ));
                const effectiveA = snapshotA - net;
                const effectiveB = snapshotB + net;
                return (
                  <Card key={row.stockItemId}>
                    <CardContent className="space-y-3 p-4">
                      <div className="flex items-center gap-3">
                        {row.imageUrl ? <img src={row.imageUrl} alt="" className="size-12 shrink-0 rounded-lg border object-cover" loading="lazy" /> : <span className="size-12 shrink-0 rounded-lg border bg-muted" aria-hidden="true" />}
                        <div className="min-w-0"><p className="truncate font-mono text-sm font-semibold">{row.sku}</p><p className="truncate text-xs text-muted-foreground">{row.title}{row.variantLabel ? ` · ${row.variantLabel}` : ''}</p></div>
                        {net !== 0 ? <Badge variant="secondary">Staged {net > 0 ? `+${net} to B` : `${Math.abs(net)} to A`}</Badge> : null}
                        {isStale ? <Badge variant="destructive">Stale snapshot · discard and refresh</Badge> : null}
                      </div>
                      <div className="grid gap-2 md:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] md:items-end">
                        <div className="grid grid-cols-[minmax(0,1fr)_6rem] items-end gap-2 rounded-xl border p-3">
                          <div><p className="text-xs text-muted-foreground">Rack {rackA?.number}</p><p className="mt-1 text-xl font-semibold tabular-nums text-success">{effectiveA}</p></div>
                          <div className="space-y-1"><Label htmlFor={`transfer-a-${row.stockItemId}`} className="text-xs">Move to B</Label><Input id={`transfer-a-${row.stockItemId}`} type="number" inputMode="numeric" min="1" max={Math.max(0, effectiveA)} value={amounts[row.stockItemId] ?? ''} onChange={(event) => setAmounts((current) => ({ ...current, [row.stockItemId]: event.target.value }))} className="min-h-11 text-right tabular-nums" disabled={saving || isStale || effectiveA <= 0} /></div>
                        </div>
                        {/*
                          The arrow always points the way stock actually travels
                          on screen. Below `md` the two rack blocks are stacked
                          (Rack A above Rack B), so A → B is down and B → A is
                          up. From `md` they sit side by side (A left, B right),
                          so the same moves read as right and left. The icons
                          are swapped by breakpoint rather than rotated, so the
                          visible direction always matches the layout.
                        */}
                        <div className="flex justify-center gap-2 md:flex-col">
                          <Button type="button" variant="outline" className="min-h-11 min-w-11" aria-label={`Move ${row.sku} from Rack ${rackA?.number} to Rack ${rackB?.number}`} onClick={() => stageMove(row, 'A_TO_B')} disabled={saving || isStale || effectiveA <= 0}>
                            <ArrowDown className="size-4 md:hidden" aria-hidden="true" />
                            <ArrowRight className="hidden size-4 md:block" aria-hidden="true" />
                          </Button>
                          <Button type="button" variant="outline" className="min-h-11 min-w-11" aria-label={`Move ${row.sku} from Rack ${rackB?.number} to Rack ${rackA?.number}`} onClick={() => stageMove(row, 'B_TO_A')} disabled={saving || isStale || effectiveB <= 0}>
                            <ArrowUp className="size-4 md:hidden" aria-hidden="true" />
                            <ArrowLeft className="hidden size-4 md:block" aria-hidden="true" />
                          </Button>
                        </div>
                        <div className="grid grid-cols-[minmax(0,1fr)_6rem] items-end gap-2 rounded-xl border p-3">
                          <div><p className="text-xs text-muted-foreground">Rack {rackB?.number}</p><p className="mt-1 text-xl font-semibold tabular-nums text-success">{effectiveB}</p></div>
                          <div className="space-y-1"><Label htmlFor={`transfer-b-${row.stockItemId}`} className="text-xs">Move to A</Label><Input id={`transfer-b-${row.stockItemId}`} type="number" inputMode="numeric" min="1" max={Math.max(0, effectiveB)} value={amounts[row.stockItemId] ?? ''} onChange={(event) => setAmounts((current) => ({ ...current, [row.stockItemId]: event.target.value }))} className="min-h-11 text-right tabular-nums" disabled={saving || isStale || effectiveB <= 0} /></div>
                        </div>
                      </div>
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          )}
          {total > 0 ? <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-card px-3 py-2"><p className="text-xs text-muted-foreground">Showing {Math.min((page - 1) * PAGE_SIZE + 1, total)}–{Math.min(page * PAGE_SIZE, total)} of {total} variants</p><div className="flex items-center gap-2"><Button type="button" variant="outline" className="min-h-10" disabled={loading || page <= 1} onClick={() => void loadPage({ rackAId, rackBId, q: query, page: page - 1 })}>Previous</Button><span className="text-xs tabular-nums">Page {page} of {Math.max(1, Math.ceil(total / PAGE_SIZE))}</span><Button type="button" variant="outline" className="min-h-10" disabled={loading || page >= Math.ceil(total / PAGE_SIZE)} onClick={() => void loadPage({ rackAId, rackBId, q: query, page: page + 1 })}>Next</Button></div></div> : null}
        </>
      )}
    </div>
  );
}
