import type { Metadata } from 'next';
import Link from 'next/link';
import { Boxes, Package } from 'lucide-react';
import { requirePermission, getStoreContext } from '@/lib/auth/session';
import { prisma } from '@/lib/db';
import { PageHeader } from '@/components/shared/page-header';
import { FiltersBar, filterInputClass } from '@/components/shared/filters-bar';
import { Pagination } from '@/components/shared/pagination';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { EmptyState } from '@/components/ui/empty-state';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { formatMoney } from '@/lib/money';
import { formatDateTime } from '@/lib/dates';

export const metadata: Metadata = { title: 'Inventory' };

const PAGE_SIZE = 30;

export default async function InventoryPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePermission('inventory.view');
  const context = await getStoreContext();
  const params = await searchParams;
  const first = (key: string) => (Array.isArray(params[key]) ? params[key]?.[0] : params[key]) ?? '';
  const q = first('q');
  const status = first('status') || 'ALL';
  const page = Math.max(1, Number(first('page') || 1));

  if (context.isAllStores) {
    // Store-scoped inventory: administrators pick a store in the header switcher.
    return (
      <div className="space-y-4">
        <PageHeader title="Inventory" description="Inventory is tracked per store. Select a store from the header to view balances." breadcrumbs={[{ label: 'Catalog' }, { label: 'Inventory' }]} />
        <EmptyState
          icon={Boxes}
          title="Choose a store to view inventory"
          description="Use the store switcher in the top bar. Opening an aggregate view would hide which location holds each unit, so the app keeps stock store-scoped."
        />
      </div>
    );
  }

  const showCosts = user.isAdministrator || user.permissions.has('costs.view');
  const where = {
    stockItem: {
      isActive: true,
      ...(q ? { OR: [{ sku: { contains: q } }, { title: { contains: q } }, { variantLabel: { contains: q } }] } : {}),
    },
    ...(status === 'NEGATIVE'
      ? { OR: [{ onHand: { lt: 0 } }, { damaged: { lt: 0 } }, { pendingInspection: { lt: 0 } }] }
      : status === 'OUT'
        ? { onHand: { lte: 0 } }
        : {}),
  };
  const [balances, total] = await Promise.all([
    prisma.inventoryStockBalance.findMany({
      where: { storeId: context.activeStoreId, ...where },
      skip: (page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
      orderBy: { stockItem: { title: 'asc' } },
      select: {
        id: true,
        onHand: true,
        reserved: true,
        damaged: true,
        pendingInspection: true,
        updatedAt: true,
        stockItem: {
          select: { id: true, sku: true, title: true, variantLabel: true, sellingPrice: true, imageUrl: true, productId: true, product: { select: { purchaseCost: true } } },
        },
      },
    }),
    prisma.inventoryStockBalance.count({ where: { storeId: context.activeStoreId, ...where } }),
  ]);
  const storeName = context.stores.find((store) => store.id === context.activeStoreId)?.name ?? 'Store';
  const totals = balances.reduce(
    (acc, balance) => ({
      onHand: acc.onHand + balance.onHand,
      reserved: acc.reserved + balance.reserved,
      damaged: acc.damaged + balance.damaged,
      pending: acc.pending + balance.pendingInspection,
    }),
    { onHand: 0, reserved: 0, damaged: 0, pending: 0 },
  );

  const makeHref = (nextPage: number) => {
    const search = new URLSearchParams();
    if (q) search.set('q', q);
    if (status !== 'ALL') search.set('status', status);
    search.set('page', String(nextPage));
    return `/inventory?${search.toString()}`;
  };

  return (
    <div className="space-y-4">
      <PageHeader
        title="Inventory"
        description={`${storeName} · available = on hand − reserved. Damaged and inspection stock are held separately from sellable stock.`}
        breadcrumbs={[{ label: 'Catalog' }, { label: 'Inventory' }]}
        actions={
          <>
            <Button asChild variant="outline" size="sm">
              <Link href="/inventory/adjustments">Adjustments</Link>
            </Button>
            <Button asChild variant="outline" size="sm">
              <Link href="/transfers">Transfers</Link>
            </Button>
            {user.isAdministrator || user.permissions.has('inventory.adjust') ? (
              <Button asChild size="sm">
                <Link href="/inventory/adjustments/new">New adjustment</Link>
              </Button>
            ) : null}
          </>
        }
      />

      <div className="grid gap-3 sm:grid-cols-4">
        {[
          { label: 'On hand (this page)', value: totals.onHand },
          { label: 'Reserved', value: totals.reserved },
          { label: 'Pending inspection', value: totals.pending },
          { label: 'Damaged', value: totals.damaged },
        ].map((stat) => (
          <div key={stat.label} className="rounded-xl border bg-card p-3">
            <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{stat.label}</p>
            <p className="mt-1 text-xl font-semibold tabular-nums">{stat.value}</p>
          </div>
        ))}
      </div>

      <FiltersBar>
        <form method="get" action="/inventory" className="flex flex-1 flex-wrap items-end gap-2">
          <div className="space-y-1">
            <label htmlFor="q" className="text-xs font-medium text-muted-foreground">
              Search
            </label>
            <input id="q" name="q" defaultValue={q} placeholder="SKU or title" className={`${filterInputClass()} w-[220px]`} />
          </div>
          <div className="space-y-1">
            <label htmlFor="status" className="text-xs font-medium text-muted-foreground">
              Show
            </label>
            <select id="status" name="status" defaultValue={status} className={filterInputClass()}>
              <option value="ALL">All balances</option>
              <option value="OUT">Out of stock</option>
              <option value="NEGATIVE">Negative balances</option>
            </select>
          </div>
          <Button type="submit" size="sm" variant="secondary">
            Apply
          </Button>
        </form>
      </FiltersBar>

      {balances.length === 0 ? (
        <EmptyState
          icon={Package}
          title="No stock records"
          description="Stock balances appear after a purchase is received, a transfer arrives, or an adjustment is made."
          action={
            <Button asChild size="sm" variant="outline">
              <Link href="/purchases/new">Record a purchase</Link>
            </Button>
          }
        />
      ) : (
        <div className="overflow-hidden rounded-xl border bg-card">
          <Table>
            <TableHeader>
              <TableRow className="bg-muted/40 hover:bg-muted/40">
                <TableHead>Item</TableHead>
                <TableHead className="text-right">On hand</TableHead>
                <TableHead className="text-right">Reserved</TableHead>
                <TableHead className="text-right">Available</TableHead>
                <TableHead className="text-right">Inspection</TableHead>
                <TableHead className="text-right">Damaged</TableHead>
                {showCosts ? <TableHead className="text-right">Cost value</TableHead> : null}
                <TableHead className="text-right">Updated</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {balances.map((balance) => {
                const available = balance.onHand - balance.reserved;
                return (
                  <TableRow key={balance.id}>
                    <TableCell>
                      <Link href={`/products/${balance.stockItem.productId}`} className="flex min-w-0 items-center gap-2 hover:underline">
                        {balance.stockItem.imageUrl ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={balance.stockItem.imageUrl} alt="" className="size-8 rounded border object-cover" />
                        ) : (
                          <span className="flex size-8 items-center justify-center rounded border bg-muted text-muted-foreground">
                            <Package className="size-3.5" />
                          </span>
                        )}
                        <span className="min-w-0">
                          <span className="block truncate text-sm font-medium">
                            {balance.stockItem.title}
                            {balance.stockItem.variantLabel ? <span className="text-muted-foreground"> · {balance.stockItem.variantLabel}</span> : null}
                          </span>
                          <span className="block font-mono text-xs text-muted-foreground">{balance.stockItem.sku}</span>
                        </span>
                      </Link>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {balance.onHand}
                      {available < 0 ? (
                        <Badge variant="destructive" className="ml-1">
                          negative
                        </Badge>
                      ) : null}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{balance.reserved}</TableCell>
                    <TableCell className="text-right tabular-nums">{available}</TableCell>
                    <TableCell className="text-right tabular-nums">{balance.pendingInspection}</TableCell>
                    <TableCell className="text-right tabular-nums">{balance.damaged}</TableCell>
                    {showCosts ? (
                      <TableCell className="text-right tabular-nums">
                        {balance.stockItem.product.purchaseCost ? formatMoney(balance.stockItem.product.purchaseCost.mul(Math.max(balance.onHand, 0))) : '—'}
                      </TableCell>
                    ) : null}
                    <TableCell className="text-right text-xs text-muted-foreground">{formatDateTime(balance.updatedAt)}</TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
          <div className="border-t px-4 py-3">
            <Pagination page={page} pageSize={PAGE_SIZE} total={total} makeHref={makeHref} />
          </div>
        </div>
      )}
      {!showCosts ? <p className="text-xs text-muted-foreground">Cost values are hidden for your role.</p> : null}
    </div>
  );
}
