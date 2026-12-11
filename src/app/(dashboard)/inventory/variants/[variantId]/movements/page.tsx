import type { Metadata } from 'next';
import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import { notFound } from 'next/navigation';
import { requirePermission } from '@/lib/auth/session';
import { PageHeader } from '@/components/shared/page-header';
import { FiltersBar, filterInputClass } from '@/components/shared/filters-bar';
import { Pagination } from '@/components/shared/pagination';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { BUCKET_LABELS, MOVEMENT_LABELS, getMovementContext, listMovements, movementActors, movementStoreOptions } from '@/features/inventory/movements';
import { formatDateTime } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { cn } from '@/lib/utils';

export const metadata: Metadata = { title: 'Movement history' };

const PAGE_SIZE = 50;

const MOVEMENT_TYPES = Object.keys(MOVEMENT_LABELS) as Array<keyof typeof MOVEMENT_LABELS>;

export default async function VariantMovementsPage({
  params,
  searchParams,
}: {
  params: Promise<{ variantId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requirePermission('inventory.view');
  const { variantId } = await params;
  const search = await searchParams;
  const first = (key: string) => (Array.isArray(search[key]) ? search[key]?.[0] : search[key]) ?? '';

  const context = await getMovementContext(variantId).catch(() => null);
  if (!context) notFound();

  const storeId = first('store');
  const bucket = first('bucket');
  const movementType = first('type');
  const from = first('from');
  const to = first('to');
  const actorId = first('actor');
  const includeReservations = first('reservations') === '1';
  const page = Math.max(1, Number(first('page') || 1));

  const [{ rows, total }, actors, stores] = await Promise.all([
    listMovements({ stockItemId: variantId, storeId, bucket, movementType, from, to, actorId, includeReservations, page, pageSize: PAGE_SIZE }),
    movementActors(variantId),
    movementStoreOptions(),
  ]);

  const showCosts = user.isAdministrator || user.permissions.has('costs.view');
  const canExport = user.isAdministrator || user.permissions.has('reports.export');

  const makeHref = (nextPage: number) => {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries({ store: storeId, bucket, type: movementType, from, to, actor: actorId })) {
      if (value) query.set(key, value);
    }
    if (includeReservations) query.set('reservations', '1');
    query.set('page', String(nextPage));
    return `/inventory/variants/${variantId}/movements?${query.toString()}`;
  };

  const cards = [
    { label: 'On-hand', value: context.balances.onHand },
    { label: 'Reserved', value: context.balances.reserved },
    { label: 'Available', value: context.balances.available },
    { label: 'Pending Inspection', value: context.balances.pendingInspection },
    { label: 'Damaged', value: context.balances.damaged },
    { label: 'In Transit', value: context.balances.inTransit },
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
            {showCosts ? (
              <span className="text-muted-foreground">
                · Purchase cost {context.purchaseCost ? formatMoney(context.purchaseCost) : '—'} · Average cost{' '}
                {context.averageCost ? formatMoney(context.averageCost) : '—'}
              </span>
            ) : null}
          </span>
        }
        breadcrumbs={[
          { label: 'Inventory', href: '/inventory' },
          { label: context.productTitle, href: `/products/${context.productId}` },
          { label: 'Movements' },
        ]}
        actions={
          <Button asChild variant="outline" size="sm">
            <Link href="/inventory">
              <ArrowLeft className="size-4" /> Inventory
            </Link>
          </Button>
        }
      />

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

      <FiltersBar>
        <form method="get" action={`/inventory/variants/${variantId}/movements`} className="flex flex-1 flex-wrap items-end gap-2">
          <div className="space-y-1">
            <label htmlFor="store" className="text-xs font-medium text-muted-foreground">
              Store
            </label>
            <select id="store" name="store" defaultValue={storeId} className={filterInputClass()}>
              <option value="">All stores</option>
              {stores.map((store) => (
                <option key={store.id} value={store.id}>
                  {store.name}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <label htmlFor="bucket" className="text-xs font-medium text-muted-foreground">
              Bucket
            </label>
            <select id="bucket" name="bucket" defaultValue={bucket} className={filterInputClass()}>
              <option value="">All buckets</option>
              {Object.entries(BUCKET_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <label htmlFor="type" className="text-xs font-medium text-muted-foreground">
              Movement type
            </label>
            <select id="type" name="type" defaultValue={movementType} className={filterInputClass()}>
              <option value="">All types</option>
              {MOVEMENT_TYPES.map((value) => (
                <option key={value} value={value}>
                  {MOVEMENT_LABELS[value]}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <label htmlFor="from" className="text-xs font-medium text-muted-foreground">
              From
            </label>
            <input id="from" name="from" type="date" defaultValue={from} className={filterInputClass()} />
          </div>
          <div className="space-y-1">
            <label htmlFor="to" className="text-xs font-medium text-muted-foreground">
              To
            </label>
            <input id="to" name="to" type="date" defaultValue={to} className={filterInputClass()} />
          </div>
          <div className="space-y-1">
            <label htmlFor="actor" className="text-xs font-medium text-muted-foreground">
              User
            </label>
            <select id="actor" name="actor" defaultValue={actorId} className={filterInputClass()}>
              <option value="">Anyone</option>
              {actors.map((actor) => (
                <option key={actor.actorId} value={actor.actorId}>
                  {actor.actorName ?? actor.actorId}
                </option>
              ))}
            </select>
          </div>
          <label className="flex items-center gap-2 text-xs">
            <input type="checkbox" name="reservations" value="1" defaultChecked={includeReservations} className="size-4" />
            Show reservation events
          </label>
          <Button type="submit" size="sm" variant="secondary">
            Apply
          </Button>
        </form>
      </FiltersBar>

      <div className="overflow-hidden rounded-xl border bg-card">
        <Table>
          <TableHeader>
            <TableRow className="bg-muted/40 hover:bg-muted/40">
              <TableHead className="pl-3">Date and time</TableHead>
              <TableHead>Store</TableHead>
              <TableHead>Type</TableHead>
              <TableHead>Bucket</TableHead>
              <TableHead className="text-right">Quantity</TableHead>
              <TableHead className="text-right">Balance after</TableHead>
              <TableHead>Reference</TableHead>
              <TableHead>User</TableHead>
              <TableHead>Reason or note</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={9} className="py-8 text-center text-sm text-muted-foreground">
                  No movements match these filters.
                </TableCell>
              </TableRow>
            ) : (
              rows.map((row) => (
                <TableRow key={row.id}>
                  <TableCell className="pl-3 text-xs tabular-nums">{formatDateTime(row.createdAt)}</TableCell>
                  <TableCell className="text-sm">{row.store.name}</TableCell>
                  <TableCell className="text-sm">{MOVEMENT_LABELS[row.movementType]}</TableCell>
                  <TableCell>
                    <Badge variant="muted" className="text-[10px]">
                      {BUCKET_LABELS[row.bucket]}
                    </Badge>
                  </TableCell>
                  <TableCell className={cn('text-right font-medium tabular-nums', row.quantity > 0 ? 'text-success' : 'text-destructive')}>
                    {row.quantity > 0 ? `+${row.quantity}` : row.quantity}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{row.balanceAfter}</TableCell>
                  <TableCell className="text-sm">
                    {row.href && row.referenceNumber ? (
                      <Link href={row.href} className="underline-offset-2 hover:underline">
                        {row.referenceNumber}
                      </Link>
                    ) : (
                      <span className="text-muted-foreground">{row.referenceNumber ?? '—'}</span>
                    )}
                  </TableCell>
                  <TableCell className="text-sm">{row.actorName ?? 'System'}</TableCell>
                  <TableCell className="max-w-[260px] break-words text-xs text-muted-foreground" title={row.reason ?? row.note ?? ''}>
                    {row.reason ?? row.note ?? '—'}
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>

      <div className="flex items-center justify-between">
        <p className="text-xs text-muted-foreground">
          Movements are read-only. A mistake is corrected with a new adjustment. {canExport ? 'Use the export below for the current filters.' : ''}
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
