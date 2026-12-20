import type { Metadata } from 'next';
import Link from 'next/link';
import { ArrowLeft, ArrowRight } from 'lucide-react';
import { notFound } from 'next/navigation';
import { getStoreContext, requirePermission } from '@/lib/auth/session';
import { PageHeader } from '@/components/shared/page-header';
import { ResponsiveFilters, FilterField } from '@/components/shared/responsive-filters';
import { filterInputClass } from '@/components/shared/filters-bar';
import { Pagination } from '@/components/shared/pagination';
import { DataTable, type Column } from '@/components/shared/data-table-shell';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { BUCKET_LABELS } from '@/features/inventory/shared';
import { MOVEMENT_LABELS, getMovementContext, listMovements, movementActors, movementLineLink, type Movement } from '@/features/inventory/server';
import { getAvailabilityForStores, getInAirTotals } from '@/features/inventory/server';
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

function movementReference(row: Movement) {
  /*
   * Policy §2.2: from any movement open the document line that caused it. The
   * typed line foreign key is the link; the reference number stays as fallback.
   */
  const link = movementLineLink(row);
  if (link) {
    return (
      <Link href={link.href} className="font-mono text-xs underline-offset-2 hover:underline">
        {link.label}
      </Link>
    );
  }
  return row.referenceNumber
    ? <span className="font-mono text-xs">{row.referenceNumber}</span>
    : <span className="text-muted-foreground">—</span>;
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
  const perStoreLookup = canViewBalances ? await getAvailabilityForStores(scopedStores.map((store) => store.id), [variantId]) : null;
  const perStore = canViewBalances
    ? scopedStores.map((store) => ({ store, availability: perStoreLookup!.get(store.id, variantId) }))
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
  const canViewInventory = user.isAdministrator || user.permissions.has('inventory.view');
  const canViewProducts = user.isAdministrator || user.permissions.has('products.view');
  const backHref = canViewInventory ? '/inventory' : canViewProducts ? `/products/${context.productId}` : null;
  const backLabel = canViewInventory ? 'Inventory' : 'Product';
  const activeFilterCount = [storeId, bucket, movementType, actorId, includeReservations ? '1' : ''].filter(Boolean).length;
  const hasMovementFilters = Boolean(
    (requestedStoreId && requestedStoreId !== 'all') || bucket || movementType || actorId || includeReservations,
  );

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
  const columns: Column<Movement>[] = [
    {
      key: 'date',
      header: 'Date and time',
      cell: (row) => <span className="whitespace-nowrap text-xs tabular-nums text-muted-foreground">{formatDateTime(row.createdAt)}</span>,
    },
    {
      key: 'store',
      header: 'Store',
      hideOnMobile: true,
      hideInCompact: true,
      cell: (row) => <span className="text-sm">{movementStore(row)}</span>,
    },
    {
      key: 'type',
      header: 'Type',
      cell: (row) => <Badge variant="outline" className="whitespace-nowrap text-[10px]">{MOVEMENT_LABELS[row.movementType]}</Badge>,
    },
    {
      key: 'movement',
      header: 'Movement',
      cell: (row) => (
        <div className="flex flex-wrap items-center gap-1">
          <Badge variant="muted" className="text-[10px]">{BUCKET_LABELS[row.sourceBucket]}</Badge>
          <ArrowRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <Badge variant="muted" className="text-[10px]">{BUCKET_LABELS[row.destinationBucket]}</Badge>
        </div>
      ),
    },
    {
      key: 'quantity',
      header: 'Quantity',
      align: 'right',
      cell: (row) => (
        <span className="whitespace-nowrap font-medium tabular-nums">
          {row.quantity}
          {row.reversesMovementId ? <span className="ml-1 text-[10px] font-normal text-muted-foreground">reversal</span> : null}
        </span>
      ),
    },
    {
      key: 'reference',
      header: 'Reference',
      cell: movementReference,
    },
    {
      key: 'actor',
      header: 'User',
      hideOnMobile: true,
      hideInCompact: true,
      cell: (row) => <span className="text-sm">{row.isSystem ? 'System' : row.actorName ?? 'Staff'}</span>,
    },
    {
      key: 'reason',
      header: 'Reason or note',
      hideOnMobile: true,
      hideInCompact: true,
      cell: (row) => (
        <span className="block max-w-[260px] break-words text-xs text-muted-foreground" title={row.reason ?? ''}>
          {row.reason ?? '—'}
        </span>
      ),
    },
  ];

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

      <ResponsiveFilters defaultHeight={0.62}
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

      <DataTable
        columns={columns}
        rows={rows}
        compact
        compactLabel={(row) => `${MOVEMENT_LABELS[row.movementType]} at ${formatDateTime(row.createdAt)}`}
        getRowKey={(row) => row.id}
        mobileCard={(row) => (
          <div className="space-y-2">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 space-y-1">
                <p className="text-sm font-semibold">{MOVEMENT_LABELS[row.movementType]}</p>
                <p className="text-xs tabular-nums text-muted-foreground">{formatDateTime(row.createdAt)}</p>
              </div>
              <p className="shrink-0 text-right text-sm font-semibold tabular-nums">
                <span className="mr-1 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">Qty</span>
                {row.quantity}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1">
              <Badge variant="muted" className="text-[10px]">{BUCKET_LABELS[row.sourceBucket]}</Badge>
              <ArrowRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
              <Badge variant="muted" className="text-[10px]">{BUCKET_LABELS[row.destinationBucket]}</Badge>
              {row.reversesMovementId ? <Badge variant="outline" className="text-[10px]">Reversal</Badge> : null}
            </div>
            <div className="flex min-w-0 items-start justify-between gap-3 border-t border-border/70 pt-2 text-xs">
              <span className="min-w-0 truncate">
                <span className="mr-1 text-muted-foreground">Reference</span>
                {movementReference(row)}
              </span>
            </div>
          </div>
        )}
        emptyTitle={hasMovementFilters ? 'No movements match these filters' : 'No movements recorded'}
        emptyDescription={hasMovementFilters
          ? 'Try changing or clearing your filters to see more stock activity.'
          : 'Movements are read-only and append-only. New stock activity will appear here as it is recorded.'}
        emptyClearHref={hasMovementFilters ? `/inventory/variants/${variantId}/movements` : null}
      />

      <div className="flex items-center justify-between">
        <p className="text-xs text-muted-foreground">
          Movements are read-only and append-only. A mistake is corrected by reversing it or posting a new adjustment.
        </p>
      </div>
      <Pagination page={page} pageSize={PAGE_SIZE} total={total} makeHref={makeHref} />
    </div>
  );
}
