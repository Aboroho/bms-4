'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Boxes, PackageOpen, Plus, Trash2, Warehouse } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { formatDateTime } from '@/lib/dates';
import { generateIdempotencyKey } from '@/lib/utils';
import { mutateRackAction } from '@/features/inventory/rack-actions';
import type { RackMutationInput } from '@/features/inventory/rack-schemas';
import type { getRackWorkspace } from '@/features/inventory/racks';

type RackWorkspaceData = Awaited<ReturnType<typeof getRackWorkspace>>;
type RackMutation = (payload: Record<string, unknown>) => void;

const selectClassName = 'min-h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50';

/** Store-scoped racks and the pending physical put-away / pull-out tasks. */
export function RackWorkspace({
  data,
  canManage,
}: {
  data: RackWorkspaceData;
  canManage: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  const idempotencyKeys = React.useRef(new Map<string, string>());

  const runMutation: RackMutation = (payload) => {
    const scope = String(payload._keyScope ?? payload.operation ?? 'rack');
    const input = { ...payload };
    delete input._keyScope;
    let idempotencyKey = idempotencyKeys.current.get(scope);
    if (!idempotencyKey) {
      idempotencyKey = generateIdempotencyKey();
      idempotencyKeys.current.set(scope, idempotencyKey);
    }
    startTransition(async () => {
      const result = await mutateRackAction({ ...input, idempotencyKey } as RackMutationInput);
      if (result.ok) {
        idempotencyKeys.current.set(scope, generateIdempotencyKey());
        toast.success('Rack information saved.');
        router.refresh();
      } else {
        toast.error(result.error);
      }
    });
  };

  const totalRacks = data.racks.length;
  const pendingInUnits = data.pending.reduce((total, row) => total + row.pendingIn, 0);
  const pendingOutUnits = data.pending.reduce((total, row) => total + row.pendingOut, 0);

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Summary label="Racks" value={totalRacks} icon={<Warehouse className="size-4" />} />
        <Summary label="On hand" value={data.totalOnHand} icon={<Boxes className="size-4" />} />
        <Summary label="Rack-in pending" value={pendingInUnits} icon={<PackageOpen className="size-4" />} />
        <Summary label="Rack-out pending" value={pendingOutUnits} icon={<Trash2 className="size-4" />} />
      </div>

      {canManage ? <CreateRackForm storeId={data.store.id} disabled={pending} onSubmit={runMutation} /> : null}

      <section className="space-y-3" aria-labelledby="rack-list-title">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <h2 id="rack-list-title" className="text-lg font-semibold">Physical rack locations</h2>
            <p className="text-sm text-muted-foreground">Rack counts are separate from inventory buckets. Renumbering keeps stock attached to the same rack ID.</p>
          </div>
        </div>
        {data.racks.length ? (
          <div className="grid gap-3 xl:grid-cols-2">
            {data.racks.map((rack) => (
              <RackCard
                key={rack.id}
                rack={rack}
                items={data.items}
                canManage={canManage}
                disabled={pending}
                onSubmit={runMutation}
              />
            ))}
          </div>
        ) : (
          <Card>
            <EmptyState
              icon={Warehouse}
              title="No racks in this store yet"
              description={canManage ? 'Create a rack number to begin assigning physical On hand stock.' : 'Ask a manager to create this store’s rack locations.'}
            />
          </Card>
        )}
      </section>

      <section className="space-y-3" aria-labelledby="rack-tasks-title">
        <div>
          <h2 id="rack-tasks-title" className="text-lg font-semibold">Pending rack work</h2>
          <p className="text-sm text-muted-foreground">Inventory movements create these quantities automatically; completing a task changes rack values only, not inventory buckets.</p>
        </div>
        {data.pending.length ? (
          <div className="grid gap-3 lg:grid-cols-2">
            {data.pending.map((row) => (
              <PendingRackTask
                key={`${row.stockItemId}-${row.version}`}
                row={row}
                racks={data.racks}
                canManage={canManage}
                disabled={pending}
                onSubmit={runMutation}
              />
            ))}
          </div>
        ) : (
          <Card><EmptyState icon={PackageOpen} title="No rack work pending" description="New stock entering On hand or leaving On hand will appear here." /></Card>
        )}
      </section>
    </div>
  );
}

function Summary({ label, value, icon }: { label: string; value: number; icon: React.ReactNode }) {
  return (
    <Card className="min-w-0">
      <CardContent className="flex items-center gap-3 p-3 sm:p-4">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">{icon}</span>
        <span className="min-w-0">
          <span className="block text-xs text-muted-foreground">{label}</span>
          <span className="block truncate text-xl font-semibold tabular-nums">{value.toLocaleString()}</span>
        </span>
      </CardContent>
    </Card>
  );
}

function CreateRackForm({ storeId, disabled, onSubmit }: { storeId: string; disabled: boolean; onSubmit: RackMutation }) {
  const [number, setNumber] = React.useState('');
  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    onSubmit({ _keyScope: `create-${storeId}`, operation: 'CREATE', storeId, number });
  };

  return (
    <Card>
      <CardHeader className="pb-3"><CardTitle className="text-base">Add a rack</CardTitle></CardHeader>
      <CardContent>
        <form onSubmit={submit} className="flex flex-col gap-2 sm:flex-row sm:items-end">
          <div className="w-full space-y-1.5 sm:max-w-xs">
            <Label htmlFor="new-rack-number">Rack number</Label>
            <Input
              id="new-rack-number"
              type="text"
              inputMode="numeric"
              pattern="[1-9][0-9]*"
              placeholder="e.g. 1"
              value={number}
              onChange={(event) => setNumber(event.target.value)}
              required
              disabled={disabled}
            />
            <p className="text-xs text-muted-foreground">Use a positive whole number with no leading zeroes.</p>
          </div>
          <Button type="submit" disabled={disabled || !number.trim()}><Plus className="size-4" /> Add rack</Button>
        </form>
      </CardContent>
    </Card>
  );
}

function RackCard({
  rack,
  items,
  canManage,
  disabled,
  onSubmit,
}: {
  rack: RackWorkspaceData['racks'][number];
  items: RackWorkspaceData['items'];
  canManage: boolean;
  disabled: boolean;
  onSubmit: RackMutation;
}) {
  const [number, setNumber] = React.useState(String(rack.number));
  const [selectedItemId, setSelectedItemId] = React.useState('');
  const [newQuantity, setNewQuantity] = React.useState('1');
  const itemById = React.useMemo(() => new Map(items.map((item) => [item.id, item])), [items]);

  React.useEffect(() => setNumber(String(rack.number)), [rack.number]);

  const stockByItem = new Map(rack.stockRows.map((row) => [row.stockItemId, row]));
  const submitSetStock = (event: React.FormEvent<HTMLFormElement>, stockItemId: string, quantity: string, version: number) => {
    event.preventDefault();
    onSubmit({
      _keyScope: `set-stock-${rack.id}-${stockItemId}`,
      operation: 'SET_STOCK',
      rackId: rack.id,
      stockItemId,
      quantity,
      expectedVersion: version,
    });
  };

  return (
    <Card>
      <CardHeader className="gap-3 pb-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <CardTitle className="flex items-center gap-2 text-base"><Warehouse className="size-4 text-primary" /> Rack {rack.number}</CardTitle>
          <p className="mt-1 text-xs text-muted-foreground">Updated {formatDateTime(rack.updatedAt)}{rack.updatedByName ? ` · ${rack.updatedByName}` : ''}</p>
        </div>
        {canManage ? (
          <div className="flex flex-wrap gap-2">
            <form
              className="flex items-center gap-1.5"
              onSubmit={(event) => {
                event.preventDefault();
                onSubmit({ _keyScope: `renumber-${rack.id}`, operation: 'RENUMBER', rackId: rack.id, number, expectedVersion: rack.version });
              }}
            >
              <Label htmlFor={`rack-number-${rack.id}`} className="sr-only">New number for rack {rack.number}</Label>
              <Input
                id={`rack-number-${rack.id}`}
                type="text"
                inputMode="numeric"
                pattern="[1-9][0-9]*"
                value={number}
                onChange={(event) => setNumber(event.target.value)}
                className="h-9 w-20"
                aria-label={`New number for rack ${rack.number}`}
                disabled={disabled}
              />
              <Button type="submit" variant="outline" size="sm" disabled={disabled || !number.trim()}>Renumber</Button>
            </form>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="text-destructive hover:text-destructive"
              disabled={disabled}
              onClick={() => {
                if (window.confirm(`Delete rack ${rack.number}? It must be empty.`)) {
                  onSubmit({ _keyScope: `delete-${rack.id}`, operation: 'DELETE', rackId: rack.id, expectedVersion: rack.version });
                }
              }}
              aria-label={`Delete rack ${rack.number}`}
              title="Delete only when empty"
            >
              <Trash2 className="size-4" />
            </Button>
          </div>
        ) : null}
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="space-y-2">
          {rack.stockRows.filter((row) => row.quantity > 0).length ? (
            rack.stockRows.filter((row) => row.quantity > 0).map((row) => {
              const onHand = itemById.get(row.stockItemId)?.onHand ?? 0;
              return (
                <form
                  key={`${row.id}-${row.version}`}
                  onSubmit={(event) => submitSetStock(event, row.stockItemId, (event.currentTarget.elements.namedItem('quantity') as HTMLInputElement).value, row.version)}
                  className="grid grid-cols-[minmax(0,1fr)_6.25rem_auto] items-center gap-2 rounded-lg border p-2"
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">{row.stockItem.title}{row.stockItem.variantLabel ? ` · ${row.stockItem.variantLabel}` : ''}</p>
                    <p className="truncate text-xs text-muted-foreground">{row.stockItem.sku} · On hand {onHand}</p>
                  </div>
                  {canManage ? (
                    <>
                      <Label htmlFor={`stock-${row.id}`} className="sr-only">Rack quantity for {row.stockItem.title}</Label>
                      <Input id={`stock-${row.id}`} name="quantity" type="number" min="0" step="1" defaultValue={row.quantity} className="h-9 text-right tabular-nums" disabled={disabled} />
                      <Button type="submit" variant="outline" size="sm" disabled={disabled}>Set</Button>
                    </>
                  ) : <span className="text-right font-semibold tabular-nums">{row.quantity}</span>}
                </form>
              );
            })
          ) : (
            <p className="rounded-lg border border-dashed px-3 py-4 text-sm text-muted-foreground">This rack is empty.</p>
          )}
        </div>

        {canManage ? (
          <form
            className="grid gap-2 border-t pt-3 sm:grid-cols-[minmax(0,1fr)_6.25rem_auto] sm:items-end"
            onSubmit={(event) => {
              const existing = stockByItem.get(selectedItemId);
              submitSetStock(event, selectedItemId, newQuantity, existing?.version ?? 0);
            }}
          >
            <div className="space-y-1.5">
              <Label htmlFor={`add-item-${rack.id}`}>Assign or set item count</Label>
              <select
                id={`add-item-${rack.id}`}
                className={selectClassName}
                value={selectedItemId}
                onChange={(event) => {
                  const id = event.target.value;
                  setSelectedItemId(id);
                  setNewQuantity(String(stockByItem.get(id)?.quantity ?? 1));
                }}
                disabled={disabled}
                required
              >
                <option value="">Choose an item…</option>
                {items.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.title}{item.variantLabel ? ` · ${item.variantLabel}` : ''} · {item.sku} · On hand {item.onHand}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`add-qty-${rack.id}`}>Units in rack</Label>
              <Input id={`add-qty-${rack.id}`} type="number" inputMode="numeric" min="0" step="1" value={newQuantity} onChange={(event) => setNewQuantity(event.target.value)} disabled={disabled} required />
            </div>
            <Button type="submit" variant="outline" disabled={disabled || !selectedItemId}>Save count</Button>
          </form>
        ) : null}
      </CardContent>
    </Card>
  );
}

function PendingRackTask({
  row,
  racks,
  canManage,
  disabled,
  onSubmit,
}: {
  row: RackWorkspaceData['pending'][number];
  racks: RackWorkspaceData['racks'];
  canManage: boolean;
  disabled: boolean;
  onSubmit: RackMutation;
}) {
  const [rackId, setRackId] = React.useState(racks[0]?.id ?? '');
  const [inQuantity, setInQuantity] = React.useState(String(row.pendingIn || 1));
  const [outQuantity, setOutQuantity] = React.useState(String(row.pendingOut || 1));
  const selectedRack = racks.find((rack) => rack.id === rackId);
  const stock = selectedRack?.stockRows.find((item) => item.stockItemId === row.stockItemId);
  const maxOut = Math.min(row.pendingOut, stock?.quantity ?? 0);

  React.useEffect(() => {
    if (maxOut > 0 && Number(outQuantity) > maxOut) setOutQuantity(String(maxOut));
  }, [maxOut, outQuantity]);

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base">{row.stockItem.title}{row.stockItem.variantLabel ? ` · ${row.stockItem.variantLabel}` : ''}</CardTitle>
        <p className="text-xs text-muted-foreground">{row.stockItem.sku} · Pending rack-in {row.pendingIn} · Pending rack-out {row.pendingOut}</p>
      </CardHeader>
      <CardContent className="space-y-3">
        {canManage && racks.length ? (
          <>
            <div className="space-y-1.5">
              <Label htmlFor={`task-rack-${row.stockItemId}`}>Rack</Label>
              <select id={`task-rack-${row.stockItemId}`} className={selectClassName} value={rackId} onChange={(event) => setRackId(event.target.value)} disabled={disabled}>
                {racks.map((rack) => (
                  <option key={rack.id} value={rack.id}>Rack {rack.number} · {rack.stockRows.find((item) => item.stockItemId === row.stockItemId)?.quantity ?? 0} units</option>
                ))}
              </select>
            </div>
            {row.pendingIn > 0 ? (
              <form
                className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_7rem_auto] sm:items-end"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (!selectedRack) return;
                  onSubmit({
                    _keyScope: `task-in-${row.stockItemId}-${selectedRack.id}`,
                    operation: 'APPLY_TASK',
                    rackId: selectedRack.id,
                    stockItemId: row.stockItemId,
                    task: 'IN',
                    quantity: inQuantity,
                    expectedStockVersion: stock?.version ?? 0,
                    expectedPendingVersion: row.version,
                  });
                }}
              >
                <p className="text-sm text-muted-foreground">Put received On hand units into the selected rack.</p>
                <div className="space-y-1"><Label htmlFor={`in-qty-${row.stockItemId}`}>Put away</Label><Input id={`in-qty-${row.stockItemId}`} type="number" inputMode="numeric" min="1" max={row.pendingIn} step="1" value={inQuantity} onChange={(event) => setInQuantity(event.target.value)} disabled={disabled} /></div>
                <Button type="submit" size="sm" disabled={disabled || !selectedRack}>Put away</Button>
              </form>
            ) : null}
            {row.pendingOut > 0 ? (
              <form
                className="grid gap-2 border-t pt-3 sm:grid-cols-[minmax(0,1fr)_7rem_auto] sm:items-end"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (!selectedRack) return;
                  onSubmit({
                    _keyScope: `task-out-${row.stockItemId}-${selectedRack.id}`,
                    operation: 'APPLY_TASK',
                    rackId: selectedRack.id,
                    stockItemId: row.stockItemId,
                    task: 'OUT',
                    quantity: outQuantity,
                    expectedStockVersion: stock?.version ?? 0,
                    expectedPendingVersion: row.version,
                  });
                }}
              >
                <p className="text-sm text-muted-foreground">Pull stock out of the selected rack. {maxOut ? `${maxOut} can be removed here.` : 'This rack has no units to remove.'}</p>
                <div className="space-y-1"><Label htmlFor={`out-qty-${row.stockItemId}`}>Pull out</Label><Input id={`out-qty-${row.stockItemId}`} type="number" inputMode="numeric" min="1" max={maxOut || undefined} step="1" value={outQuantity} onChange={(event) => setOutQuantity(event.target.value)} disabled={disabled || maxOut === 0} /></div>
                <Button type="submit" size="sm" variant="outline" disabled={disabled || !selectedRack || maxOut === 0}>Pull out</Button>
              </form>
            ) : null}
          </>
        ) : (
          <p className="text-sm text-muted-foreground">{canManage ? 'Create a rack before completing this task.' : 'A rack manager can complete this task.'}</p>
        )}
      </CardContent>
    </Card>
  );
}
