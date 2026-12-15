import type { Metadata } from 'next';
import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import { notFound } from 'next/navigation';
import { getStoreContext, requirePermission } from '@/lib/auth/session';
import { PageHeader } from '@/components/shared/page-header';
import { ResponsiveFilters, FilterField } from '@/components/shared/responsive-filters';
import { filterInputClass } from '@/components/shared/filters-bar';
import { Pagination } from '@/components/shared/pagination';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { BUCKET_LABELS, MOVEMENT_LABELS, getMovementContext, listMovements, movementActors, movementLineLink } from '@/features/inventory/movements';
import { getAvailability, getInAirTotals } from '@/features/inventory/service';
import { formatDateTime } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { cn } from '@/lib/utils';

export const metadata: Metadata = { title: 'Movement history' };

const PAGE_SIZE = 50;

const MOVEMENT_TYPES = Object.keys(MOVEMENT_LABELS) as Array<keyof typeof MOVEMENT_LABELS>;

/** Resolve the store a movement happened at (destination wins, then source). */
function movementStore(row: { sourceStore: { name: string } | null; destinationStore: { name: string } | null }): string {
  return row.destinationStore?.name ?? row.sourceStore?.name ?? 'Business-wide';
}

export default async function VariantMovementsPage({
  params,
  searchParams,
}: {
  params: Promise<{ variantId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requirePermission('inventory.movements.view');
  const { variantId } = await params;
  const search = await searchParams;
  const first = (key: string) => (Array.isArray(search[key]) ? search[key]?.[0] : search[key]) ?? '';

  const context = await getMovementContext(variantId).catch(() => null);
  if (!context) notFound();
  const storeContext = await getStoreContext();
  const availableStores = storeContext.stores;
  const requestedStoreId = first('store');
  const requestedStoreIsVisible = availableStores.some((store) => store.id === requestedStoreId);
  if (requestedStoreId && requestedStoreId !== 'all' && !requestedStoreIsVisible) notFound();
  if (!storeContext.isAllStores && !storeContext.activeStoreId) notFound();

  const storeId = requestedStoreId && requestedStoreId !== 'all'
    ? requestedStoreId
    : storeContext.isAllStores
      ? ''
      : storeContext.activeStoreId;
  const scopedStores = storeId
    ? availableStores.filter((store) => store.id === storeId)
    : availableStores;
  const canViewBalances = user.isAdministrator || user.permissions.has('inventory.view');
  const bucket = first('bucket');
  const movementType = first('type');
  const actorId = first('actor');
  const includeReservations = first('reservations') === '1';
  const page = Math.max(1, Number(first('page') || 1));

  const visibleStoreIds = scopedStores.map((store) => store.id);
  const allStoreScope = storeId ? undefined : visibleStoreIds;
  const [{ rows, total }, actors, inAirTotals] = await Promise.all([
    listMovements({ stockItemId: variantId, storeId: storeId || null, storeIds: allStoreScope, bucket: bucket || null, movementType: movementType || null, actorId: actorId || null, page, pageSize: PAGE_SIZE }),
    movementActors(variantId, storeId || null, allStoreScope),
    // With no single store selected, limit these totals to stores visible to this user.
    canViewBalances
      ? getInAirTotals([variantId], storeId || null, allStoreScope)
      : Promise.resolve(new Map<string, { inAir: number; lostInAir: number }>()),
  ]);
  const perStore = canViewBalances
    ? await Promise.all(scopedStores.map(async (store) => ({ store, availability: (await getAvailability(store.id, [variantId])).get(variantId)! })))
    : [];
  const balances = inAirTotals.get(variantId) ?? { inAir: 0, lostInAir: 0 };
  const visiblePerStore = perStore;
  const availabilityTotals = visiblePerStore.reduce(
    (totals, entry) => ({
      onHand: totals.onHand + (entry.availability?.onHand ?? 0),
      booked: totals.booked + (entry.availability?.booked ?? 0),
      available: totals.available + (entry.availability?.available ?? 0),
      damaged: totals.damaged + (entry.availability?.damaged ?? 0),
      incomingTransit: totals.incomingTransit + (entry.availability?.incomingTransit ?? 0),
      outgoingTransit: totals.outgoingTransit + (entry.availability?.outgoingTransit ?? 0),
      complete: totals.complete + (entry.availability?.complete ?? 0),
      lost: totals.lost + (entry.availability?.lost ?? 0),
    }),
    { onHand: 0, booked: 0, available: 0, damaged: 0, incomingTransit: 0, outgoingTransit: 0, complete: 0, lost: 0 },
  );
  const showCosts = user.isAdministrator || user.permissions.has('costs.view') || user.permissions.has('inventory.cost.view');
  const canExport = user.isAdministrator || user.permissions.has('reports.export');
  const canViewInventory = user.isAdministrator || user.permissions.has('inventory.view');
  const canViewProducts = user.isAdministrator || user.permissions.has('products.view');
  const backHref = canViewInventory ? '/inventory' : canViewProducts ? `/products/${context.productId}` : null;
  const backLabel = canViewInventory ? 'Inventory' : 'Product';
  const activeFilterCount = [storeId, bucket, movementType, actorId, includeReservations ? '1' : ''].filter(Boolean).length;

  const makeHref = (nextPage: number) => {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries({ store: storeId, bucket, type: movementType, actor: actorId })) {
      if (value) query.set(key, value);
    }
    if (includeReservations) query.set('reservations', '1');
    query.set('page', String(nextPage));
    return `/inventory/variants/${variantId}/movements?${query.toString()}`;
  };

  const cards = canViewBalances ? [
    { label: 'On hand', value: availabilityTotals.onHand },
    { label: 'Booked', value: availabilityTotals.booked },
    { label: 'Available', value: availabilityTotals.available },
    { label: 'Damaged', value: availabilityTotals.damaged },
    { label: 'Incoming transit', value: availabilityTotals.incomingTransit },
    { label: 'Outgoing transit', value: availabilityTotals.outgoingTransit },
    { label: 'Complete', value: availabilityTotals.complete },
    { label: 'Lost', value: availabilityTotals.lost },
    { label: 'In air', value: balances.inAir },
    { label: 'Lost in air', value: balances.lostInAir },
  ] : [];

  return (
    <div className="space-y-4">
      <PageHeader
        title={context.productTitle}
        description={
          <span className="flex flex-wrap items-center gap-2 text-sm">
            <span className="font-mono">{context.sku}</span>
            {context.variantLabel ? <span className="text-muted-foreground">· {context.variantLabel}</span> : null}
            {context.attributes.map((attribute) => (
              <Badge key={attribute} variant="outline" className="text-[10px]">
                {attribute}
              </Badge>
            ))}
            {showCosts ? <span className="text-muted-foreground">· Current unit cost {context.unitCost ? formatMoney(context.unitCost) : '—'}</span> : null}
          </span>
        }
        breadcrumbs={[
          ...(canViewInventory ? [{ label: 'Inventory', href: '/inventory' }] : []),
          canViewProducts
            ? { label: context.productTitle, href: `/products/${context.productId}` }
            : { label: context.productTitle },
          { label: 'Movements' },
        ]}
        actions={
          backHref ? (
            <Button asChild variant="outline" size="sm">
              <Link href={backHref}>
                <ArrowLeft className="size-4" /> {backLabel}
              </Link>
            </Button>
          ) : undefined
        }
      />

      {cards.length > 0 ? (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
          {cards.map((card) => (
            <div key={card.label} className="rounded-xl border bg-card p-3">
              <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{card.label}</p>
              <p className={cn('mt-1 text-xl font-semibold tabular-nums', card.label === 'Available' && card.value < 0 ? 'text-destructive' : '')}>
                {card.value}
              </p>
            </div>
          ))}
        </div>
      ) : null}

      <ResponsiveFilters
        action={`/inventory/variants/${variantId}/movements`}
        activeCount={activeFilterCount}
        clearHref={`/inventory/variants/${variantId}/movements`}
        title="Filter movements"
        description="Narrow the ledger by store, bucket, type or user."
      >
        <FilterField label="Store">
          <select id="store" name="store" defaultValue={storeId} className={`${filterInputClass()} w-full`}>
            {storeContext.isAllStores ? <option value="">All stores</option> : null}
            {availableStores.map((store) => (
              <option key={store.id} value={store.id}>{store.name}</option>
            ))}
          </select>
        </FilterField>
        <FilterField label="Bucket">
          <select id="bucket" name="bucket" defaultValue={bucket} className={`${filterInputClass()} w-full`}>
            <option value="">All buckets</option>
            {Object.entries(BUCKET_LABELS).map(([value, label]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </select>
        </FilterField>
        <FilterField label="Movement type">
          <select id="type" name="type" defaultValue={movementType} className={`${filterInputClass()} w-full`}>
            <option value="">All types</option>
            {MOVEMENT_TYPES.map((value) => (
              <option key={value} value={value}>{MOVEMENT_LABELS[value]}</option>
            ))}
          </select>
        </FilterField>
        <FilterField label="User">
          <select id="actor" name="actor" defaultValue={actorId} className={`${filterInputClass()} w-full`}>
            <option value="">Anyone</option>
            {actors.map((actor) => (
              <option key={actor.id} value={actor.id}>{actor.name}</option>
            ))}
          </select>
        </FilterField>
        <label className="flex items-start gap-3 rounded-lg border bg-muted/20 p-3 text-sm">
          <input type="checkbox" name="reservations" value="1" defaultChecked={includeReservations} className="mt-0.5 size-4 rounded border-input" />
          <span>
            <span className="font-medium">Highlight order movements</span>
            <span className="mt-0.5 block text-xs text-muted-foreground">Reservations are ordinary ledger rows now, so this only tightens the type filter.</span>
          </span>
        </label>
      </ResponsiveFilters>

      <div className="overflow-x-auto rounded-xl border bg-card">
        <Table>
          <TableHeader>
            <TableRow className="bg-muted/40 hover:bg-muted/40">
              <TableHead className="pl-3">Date and time</TableHead>
              <TableHead>Store</TableHead>
              <TableHead>Type</TableHead>
              <TableHead>Movement</TableHead>
              <TableHead className="text-right">Quantity</TableHead>
              <TableHead>Reference</TableHead>
              <TableHead>User</TableHead>
              <TableHead>Reason or note</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={8} className="py-8 text-center text-sm text-muted-foreground">
                  No movements match these filters.
                </TableCell>
              </TableRow>
            ) : (
              rows.map((row) => (
                <TableRow key={row.id}>
                  <TableCell className="pl-3 text-xs tabular-nums">{formatDateTime(row.createdAt)}</TableCell>
                  <TableCell className="text-sm">{movementStore(row)}</TableCell>
                  <TableCell className="text-sm">{MOVEMENT_LABELS[row.movementType]}</TableCell>
                  <TableCell>
                    <div className="flex flex-wrap items-center gap-1">
                      <Badge variant="muted" className="text-[10px]">{BUCKET_LABELS[row.sourceBucket]}</Badge>
                      <span className="text-muted-foreground">→</span>
                      <Badge variant="muted" className="text-[10px]">{BUCKET_LABELS[row.destinationBucket]}</Badge>
                    </div>
                  </TableCell>
                  <TableCell className="text-right font-medium tabular-nums">
                    {row.quantity}
                    {row.reversesMovementId ? <span className="ml-1 text-[10px] text-muted-foreground">reversal</span> : null}
                  </TableCell>
                  <TableCell className="text-sm">
                    {(() => {
                      /*
                       * Policy §2.2: from any movement open the document line that
                       * caused it. The typed line foreign key is the link; the
                       * reference number stays as the fallback for older rows.
                       */
                      const link = movementLineLink(row);
                      if (link) {
                        return (
                          <Link href={link.href} className="font-mono text-xs underline-offset-2 hover:underline">
                            {link.label}
                          </Link>
                        );
                      }
                      return row.referenceNumber ? <span className="font-mono text-xs">{row.referenceNumber}</span> : <span className="text-muted-foreground">—</span>;
                    })()}
                  </TableCell>
                  <TableCell className="text-sm">{row.isSystem ? 'System' : row.actorName ?? 'Staff'}</TableCell>
                  <TableCell className="max-w-[260px] break-words text-xs text-muted-foreground" title={row.reason ?? ''}>
                    {row.reason ?? '—'}
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>

      <div className="flex items-center justify-between">
        <p className="text-xs text-muted-foreground">
          Movements are read-only and append-only. A mistake is corrected by reversing it or posting a new adjustment.
        </p>
        {canExport ? (
          <Button asChild size="sm" variant="outline">
            <Link href={`/reports/export?report=movements&stockItemId=${variantId}`}>Export CSV</Link>
          </Button>
        ) : null}
      </div>
      <Pagination page={page} pageSize={PAGE_SIZE} total={total} makeHref={makeHref} />
    </div>
  );
}
