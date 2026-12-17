import type { Metadata } from 'next';
import Link from 'next/link';
import { requirePermission, getStoreContext } from '@/lib/auth/session';
import { prisma } from '@/lib/db';
import { getOrderWarnings, getInventoryWarnings } from '@/lib/warnings';
import { needsCourierSetup, isCourierDemoAllowed } from '@/integrations/courier';
import { Info } from 'lucide-react';
import { PageHeader } from '@/components/shared/page-header';
import { MobileCreateFab } from '@/components/shared/mobile-create-fab';
import { StatCard } from '@/components/shared/stat-card';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { StatusBadge } from '@/components/shared/status-badge';
import { formatDateTime } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { AlertTriangle, Package, ShoppingBag, Truck, Wallet } from 'lucide-react';

export const metadata: Metadata = { title: 'Overview' };

export default async function OverviewPage() {
  const user = await requirePermission('orders.view');
  const context = await getStoreContext();
  const storeIds = context.isAllStores ? null : [context.activeStoreId];

  const scope = storeIds ? { storeId: { in: storeIds } } : {};
  const [newOrders, toDispatch, awaitingSettlement, products, recentOrders, warnings, inventoryWarnings, courierUnconfigured] = await Promise.all([
    prisma.order.count({ where: { ...scope, status: { in: ['PENDING', 'ON_HOLD', 'PRE_ORDER', 'CONFIRMED', 'READY_TO_DISPATCH', 'PACKAGED'] } } }),
    prisma.order.count({ where: { ...scope, status: { in: ['CONFIRMED', 'READY_TO_DISPATCH', 'PACKAGED'] } } }),
    prisma.order.count({ where: { ...scope, courierStatus: { in: ['BOOKED', 'IN_TRANSIT', 'DELIVERED'] }, settlementStatus: { notIn: ['SETTLED', 'NOT_APPLICABLE'] } } }),
    prisma.product.count({ where: { archivedAt: null } }),
    prisma.order.findMany({
      where: scope,
      orderBy: { createdAt: 'desc' },
      take: 8,
      select: {
        id: true,
        code: true,
        customerName: true,
        customerCollectable: true,
        status: true,
        courierStatus: true,
        settlementStatus: true,
        createdAt: true,
        store: { select: { name: true } },
      },
    }),
    getOrderWarnings(storeIds),
    getInventoryWarnings(storeIds),
    needsCourierSetup(),
  ]);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Overview"
        description={`Operational snapshot for ${context.isAllStores ? 'all stores' : context.stores.find((s) => s.id === context.activeStoreId)?.name ?? 'your store'} · ${formatDateTime(new Date())}`}
        actions={
          user.permissions.has('orders.create') || user.isAdministrator ? (
            <Button asChild className="hidden md:inline-flex">
              <Link href="/orders/new">
                <ShoppingBag className="size-4" /> New order
              </Link>
            </Button>
          ) : undefined
        }
      />

      {courierUnconfigured && !isCourierDemoAllowed() ? (
        <Alert>
          <Info />
          <AlertTitle>No courier is configured</AlertTitle>
          <AlertDescription>
            Parcels cannot be booked until a courier account is active.
            {user.isAdministrator || user.permissions.has('settings.manage') ? (
              <>
                {' '}
                <Link href="/settings/courier" className="underline underline-offset-2">
                  Add courier credentials
                </Link>
              </>
            ) : (
              ' Ask an administrator to add courier credentials.'
            )}
          </AlertDescription>
        </Alert>
      ) : null}

      {warnings.length > 0 || inventoryWarnings.length > 0 ? (
        <div className="space-y-2">
          {[...warnings, ...inventoryWarnings].map((warning) => (
            <Alert key={warning.code} variant={warning.severity === 'CRITICAL' ? 'destructive' : 'warning'}>
              <AlertTriangle />
              <AlertTitle>
                {warning.label} · {warning.count}
              </AlertTitle>
              <AlertDescription>
                <Link href={warning.href} className="underline underline-offset-2">
                  Review now
                </Link>
              </AlertDescription>
            </Alert>
          ))}
        </div>
      ) : null}

      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <StatCard label="Active orders" value={newOrders} hint="Pending, on hold, pre-order, confirmed, ready or packaged" icon={ShoppingBag} href="/orders" />
        <StatCard label="Ready to dispatch" value={toDispatch} hint="Confirmed, ready or packaged for courier" icon={Truck} href="/orders?status=CONFIRMED&status=READY_TO_DISPATCH&status=PACKAGED" tone={toDispatch > 0 ? 'info' : 'default'} />
        <StatCard label="Awaiting settlement" value={awaitingSettlement} hint="Delivered but not yet paid by courier" icon={Wallet} href="/orders?settlement=UNSETTLED" tone={awaitingSettlement > 0 ? 'warning' : 'default'} />
        <StatCard label="Active products" value={products} hint="Non-archived catalogue items" icon={Package} href="/products" />
      </div>

      <Card>
        <CardHeader className="flex-row items-center justify-between space-y-0">
          <CardTitle className="text-base">Recent orders</CardTitle>
          <Button asChild variant="outline" size="sm">
            <Link href="/orders">View all</Link>
          </Button>
        </CardHeader>
        <CardContent className="space-y-2">
          {recentOrders.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">No orders yet. Create your first order to get started.</p>
          ) : (
            recentOrders.map((order) => (
              <Link
                key={order.id}
                href={`/orders/${order.id}`}
                className="flex flex-col gap-2 rounded-lg border p-3 text-sm transition-colors hover:bg-accent/50 active:bg-accent/60"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-medium leading-tight">{order.code}</p>
                    <p className="mt-0.5 truncate text-xs text-muted-foreground">{order.customerName}</p>
                  </div>
                  <Badge variant="outline" className="shrink-0 tabular-nums">{formatMoney(order.customerCollectable)}</Badge>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <StatusBadge status={order.status} />
                  <StatusBadge status={order.courierStatus} />
                </div>
                <p className="text-[11px] text-muted-foreground">
                  {order.store.name} · {formatDateTime(order.createdAt)}
                </p>
              </Link>
            ))
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Quick links</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-2">
          {[
            { href: '/orders/new', label: 'Create order', permission: 'orders.create' },
            { href: '/products/new', label: 'Add product', permission: 'products.create' },
            { href: '/purchases/new', label: 'Record purchase', permission: 'purchases.create' },
            { href: '/inventory', label: 'Stock levels', permission: 'inventory.view' },
            { href: '/payments', label: 'Reconcile payments', permission: 'payments.view' },
            { href: '/reports', label: 'Reports', permission: 'reports.view' },
          ]
            .filter((link) => user.isAdministrator || user.permissions.has(link.permission as never))
            .map((link) => (
              <Button key={link.href} asChild variant="outline" size="sm">
                <Link href={link.href}>{link.label}</Link>
              </Button>
            ))}
        </CardContent>
      </Card>
      <MobileCreateFab
        label="Create order"
        items={user.isAdministrator || user.permissions.has('orders.create') ? [{ href: '/orders/new', label: 'Create order' }] : []}
      />
    </div>
  );
}
