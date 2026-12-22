'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Boxes, ChevronDown, Loader2, Plus, Trash2, Warehouse } from 'lucide-react';
import { toast } from 'sonner';
import { Card, CardContent } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { generateIdempotencyKey } from '@/lib/utils';
import { mutateRackManagementAction, loadRackCardDetailsAction, loadVariantRackDetailsAction } from '@/features/inventory/server/rack.actions';
import type { RackManagementInput } from '@/features/inventory/schemas/rack.schema';
import type { RackSummaryRow, RackVariantSummary } from '@/features/inventory/application/queries/rack-queries';
import { can } from '@/lib/auth/authorize';

type Mutation = (scope: string, payload: Record<string, unknown>) => void;

export function RackListWorkspace({
  storeId,
  view,
  rows,
  canManage,
  canView,
}: {
  storeId: string;
  view: 'racks' | 'variants';
  rows: RackSummaryRow[] | RackVariantSummary[];
  canManage: boolean;
  canView: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  const keys = React.useRef(new Map<string, string>());
  const [newNumber, setNewNumber] = React.useState('');

  const runMutation: Mutation = (scope, payload) => {
    const idempotencyKey = keys.current.get(scope) ?? generateIdempotencyKey();
    keys.current.set(scope, idempotencyKey);
    startTransition(async () => {
      const result = await mutateRackManagementAction({ ...payload, idempotencyKey } as RackManagementInput);
      if (result.ok) {
        keys.current.set(scope, generateIdempotencyKey());
        toast.success('Rack saved.');
        router.refresh();
      } else {
        toast.error(result.error);
      }
    });
  };

  return (
    <div className="space-y-4">
      {view === 'racks' && canManage ? (
        <Card>
          <CardContent className="p-4">
            <form
              className="flex flex-col gap-2 sm:flex-row sm:items-end"
              onSubmit={(event) => {
                event.preventDefault();
                runMutation(`create-${storeId}`, { operation: 'CREATE', storeId, number: newNumber });
              }}
            >
              <div className="w-full space-y-1.5 sm:max-w-xs">
                <Label htmlFor="new-rack-number">New rack number</Label>
                <Input id="new-rack-number" type="text" inputMode="numeric" pattern="[1-9][0-9]*" value={newNumber} onChange={(event) => setNewNumber(event.target.value)} placeholder="e.g. 1" required disabled={pending} />
              </div>
              <Button type="submit" className="min-h-11" disabled={pending || !newNumber.trim()}>
                {pending ? <Loader2 className="size-4 animate-spin" /> : <Plus className="size-4" />} Create rack
              </Button>
            </form>
          </CardContent>
        </Card>
      ) : null}

      {rows.length === 0 ? (
        <Card>
          <EmptyState
            icon={view === 'racks' ? Warehouse : Boxes}
            title={view === 'racks' ? 'No racks found' : 'No rack variants found'}
            description={view === 'racks' ? (canManage ? 'Create the first rack for this store.' : 'No racks are set up for this store yet.') : 'Try another SKU or product name.'}
          />
        </Card>
      ) : view === 'racks' ? (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {(rows as RackSummaryRow[]).map((rack) => (
            <RackCard key={rack.id} rack={rack} storeId={storeId} canManage={canManage} canView={canView} disabled={pending} onSubmit={runMutation} />
          ))}
        </div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {(rows as RackVariantSummary[]).map((variant) => (
            <VariantCard key={variant.id} variant={variant} storeId={storeId} />
          ))}
        </div>
      )}
    </div>
  );
}

function RackCard({
  rack,
  storeId,
  canManage,
  canView,
  disabled,
  onSubmit,
}: {
  rack: RackSummaryRow;
  storeId: string;
  canManage: boolean;
  canView: boolean;
  disabled: boolean;
  onSubmit: Mutation;
}) {
  const [number, setNumber] = React.useState(String(rack.number));
  const [details, setDetails] = React.useState<Awaited<ReturnType<typeof loadRackCardDetailsAction>> | null>(null);
  const [loading, setLoading] = React.useState(false);
  React.useEffect(() => setNumber(String(rack.number)), [rack.number]);

  const toggleDetails = (event: React.SyntheticEvent<HTMLDetailsElement>) => {
    if (!event.currentTarget.open || details || loading) return;
    setLoading(true);
    void loadRackCardDetailsAction({ storeId, rackId: rack.id }).then((result) => {
      setDetails(result);
      setLoading(false);
      if (!result.ok) toast.error(result.error);
    });
  };

  return (
    <Card className="overflow-hidden">
      <CardContent className="space-y-3 p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="flex items-center gap-2 text-lg font-semibold"><Warehouse className="size-4 text-primary" /> Rack {rack.number}</h2>
            {canView ? <p className="mt-1 text-sm text-muted-foreground">{rack.totalItems.toLocaleString()} total items · {rack.totalVariants.toLocaleString()} variants</p> : null}
          </div>
          {canManage ? (
            <div className="flex shrink-0 items-center gap-1">
              <form
                className="flex items-center gap-1.5"
                onSubmit={(event) => {
                  event.preventDefault();
                  onSubmit(`renumber-${rack.id}`, { operation: 'RENUMBER', rackId: rack.id, number, expectedVersion: rack.version });
                }}
              >
                <Label htmlFor={`rack-number-${rack.id}`} className="sr-only">New rack number</Label>
                <Input id={`rack-number-${rack.id}`} value={number} inputMode="numeric" pattern="[1-9][0-9]*" className="h-10 w-20" aria-label={`New number for rack ${rack.number}`} onChange={(event) => setNumber(event.target.value)} disabled={disabled || rack.totalItems > 0} title={rack.totalItems > 0 ? 'Only empty racks can be renumbered.' : undefined} />
                <Button type="submit" variant="outline" className="min-h-10 px-2" disabled={disabled || rack.totalItems > 0 || !number.trim()}>Save</Button>
              </form>
              <Button
                type="button"
                variant="ghost"
                className="size-10 text-destructive hover:text-destructive"
                aria-label={`Delete rack ${rack.number}`}
                title={rack.totalItems > 0 ? 'Only empty racks can be deleted.' : 'Delete empty rack'}
                disabled={disabled || rack.totalItems > 0}
                onClick={() => {
                  if (window.confirm(`Delete rack ${rack.number}? Only an empty rack can be deleted.`)) {
                    onSubmit(`delete-${rack.id}`, { operation: 'DELETE', rackId: rack.id, expectedVersion: rack.version });
                  }
                }}
              ><Trash2 className="size-4" /></Button>
            </div>
          ) : null}
        </div>
        {canView ? (
          <details className="group border-t pt-2" onToggle={toggleDetails}>
            <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 rounded-md px-1 text-sm font-medium hover:bg-accent/50 [&::-webkit-details-marker]:hidden">
              <span>View variants in this rack</span>
              {loading ? <Loader2 className="size-4 animate-spin" /> : <ChevronDown className="size-4 transition-transform group-open:rotate-180" />}
            </summary>
            <div className="space-y-2 pb-1 pt-2">
              {details?.ok ? details.data.items.length ? details.data.items.map((item) => (
                <div key={item.stockItemId} className="flex items-center gap-2 rounded-lg border p-2">
                  {item.imageUrl ? <img src={item.imageUrl} alt="" className="size-11 shrink-0 rounded-md border object-cover" loading="lazy" /> : <span className="flex size-11 shrink-0 items-center justify-center rounded-md border bg-muted"><Boxes className="size-4 text-muted-foreground" /></span>}
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{item.sku}</p>
                    <p className="truncate text-xs text-muted-foreground">{item.title}{item.variantLabel ? ` · ${item.variantLabel}` : ''}</p>
                  </div>
                  <span className="shrink-0 text-sm font-semibold tabular-nums">× {item.quantity}</span>
                  <Button asChild size="sm" variant="outline" className="min-h-10 shrink-0 px-2">
                    <Link href={`/products/${item.productId}`}>View product</Link>
                  </Button>
                </div>
              )) : <p className="rounded-lg border border-dashed p-3 text-sm text-muted-foreground">This rack is empty.</p> : null}
              {details && !details.ok ? <p className="text-sm text-destructive">Could not load rack items.</p> : null}
            </div>
          </details>
        ) : null}
      </CardContent>
    </Card>
  );
}

function VariantCard({ variant, storeId }: { variant: RackVariantSummary; storeId: string }) {
  const [details, setDetails] = React.useState<Awaited<ReturnType<typeof loadVariantRackDetailsAction>> | null>(null);
  const [loading, setLoading] = React.useState(false);

  const toggleDetails = (event: React.SyntheticEvent<HTMLDetailsElement>) => {
    if (!event.currentTarget.open || details || loading) return;
    setLoading(true);
    void loadVariantRackDetailsAction({ storeId, stockItemId: variant.id }).then((result) => {
      setDetails(result);
      setLoading(false);
      if (!result.ok) toast.error(result.error);
    });
  };

  return (
    <Card className="overflow-hidden">
      <CardContent className="space-y-3 p-4">
        <div className="flex items-start gap-3">
          {variant.imageUrl ? <img src={variant.imageUrl} alt="" className="size-14 shrink-0 rounded-lg border object-cover" loading="lazy" /> : <span className="flex size-14 shrink-0 items-center justify-center rounded-lg border bg-muted"><Boxes className="size-5 text-muted-foreground" /></span>}
          <div className="min-w-0 flex-1">
            <p className="truncate font-mono text-sm font-semibold">{variant.sku}</p>
            <p className="mt-0.5 line-clamp-2 text-sm text-muted-foreground">{variant.title}{variant.variantLabel ? ` · ${variant.variantLabel}` : ''}</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="outline">On hand {variant.onHand}</Badge>
          <Badge variant="secondary">{variant.rackCount} {variant.rackCount === 1 ? 'rack' : 'racks'}</Badge>
          {variant.pendingIn > 0 ? <Badge className="border-warning/30 bg-warning/10 text-warning-foreground">Rack-in pending {variant.pendingIn}</Badge> : null}
          {variant.pendingOut > 0 ? <Badge className="border-warning/30 bg-warning/10 text-warning-foreground">Rack-out pending {variant.pendingOut}</Badge> : null}
        </div>
        <details className="group border-t pt-2" onToggle={toggleDetails}>
          <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 rounded-md px-1 text-sm font-medium hover:bg-accent/50 [&::-webkit-details-marker]:hidden">
            <span>Show rack quantities</span>
            {loading ? <Loader2 className="size-4 animate-spin" /> : <ChevronDown className="size-4 transition-transform group-open:rotate-180" />}
          </summary>
          <div className="space-y-2 pb-1 pt-2">
            {details?.ok ? details.data.racks.length ? details.data.racks.map((rack) => (
              <div key={rack.id} className="flex min-h-11 items-center justify-between rounded-lg border px-3 py-2 text-sm">
                <span>Rack {rack.number}</span><span className="font-semibold tabular-nums">{rack.quantity}</span>
              </div>
            )) : <p className="rounded-lg border border-dashed p-3 text-sm text-muted-foreground">No stock is currently assigned to a rack.</p> : null}
            {details && !details.ok ? <p className="text-sm text-destructive">Could not load rack quantities.</p> : null}
          </div>
        </details>
      </CardContent>
    </Card>
  );
}
