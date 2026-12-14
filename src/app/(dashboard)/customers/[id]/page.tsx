import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Pencil, Phone, MapPin, ShoppingBag } from 'lucide-react';
import { requirePermission } from '@/lib/auth/session';
import { prisma } from '@/lib/db';
import { PageHeader } from '@/components/shared/page-header';
import { StatusBadge } from '@/components/shared/status-badge';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { getCustomer } from '@/features/customers/service';
import { CustomerStatusActions } from '@/features/customers/components/customer-status-actions';
import { DomainError } from '@/lib/errors';
import { formatPhone } from '@/lib/validation/phone';
import { formatDateTime } from '@/lib/dates';
import { formatMoney } from '@/lib/money';

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const customer = await prisma.customer.findUnique({ where: { id }, select: { name: true } });
  return { title: customer?.name ?? 'Customer' };
}

export default async function CustomerDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePermission('customers.view');
  const { id } = await params;
  let customer;
  try {
    customer = await getCustomer(id);
  } catch (error) {
    if (error instanceof DomainError && error.code === 'NOT_FOUND') notFound();
    throw error;
  }
  const orders = await prisma.order.findMany({
    where: { customerId: id },
    orderBy: { createdAt: 'desc' },
    take: 25,
    select: {
      id: true,
      code: true,
      derivedStatus: true,
      customerCollectable: true,
      createdAt: true,
      store: { select: { name: true } },
    },
  });
  const canEdit = user.isAdministrator || user.permissions.has('customers.edit');
  const canArchive = user.isAdministrator || user.permissions.has('customers.archive');
  const canRestore = user.isAdministrator || user.permissions.has('customers.restore');
  const canDelete = user.isAdministrator || user.permissions.has('customers.delete');

  return (
    <div className="space-y-5">
      <PageHeader
        title={customer.name}
        description={
          <span className="flex flex-wrap items-center gap-2 text-sm">
            <span className="font-mono text-xs">{customer.code}</span>
            <StatusBadge status={customer.status} />
            <span className="flex items-center gap-1 text-muted-foreground">
              <Phone className="size-3" /> {formatPhone(customer.primaryPhone)}
            </span>
            <Badge variant="outline">{customer.orderCount} orders</Badge>
          </span>
        }
        breadcrumbs={[{ label: 'Customers', href: '/customers' }, { label: customer.name }]}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {canEdit ? (
              <Button asChild size="sm">
                <Link href={`/customers/${customer.id}/edit`}>
                  <Pencil className="size-4" /> Edit
                </Link>
              </Button>
            ) : null}
            <CustomerStatusActions
              customer={{ id: customer.id, name: customer.name, status: customer.status }}
              hasOrders={customer.orderCount > 0}
              canArchive={canArchive}
              canRestore={canRestore}
              canDelete={canDelete}
            />
          </div>
        }
      />
      <div className="grid gap-4 lg:grid-cols-[320px_1fr]">
        <div className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Contact</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 text-sm">
              <p className="flex justify-between gap-3">
                <span className="text-muted-foreground">Primary</span>
                <span className="tabular-nums">{formatPhone(customer.primaryPhone)}</span>
              </p>
              <p className="flex justify-between gap-3">
                <span className="text-muted-foreground">Alternate</span>
                <span className="tabular-nums">{formatPhone(customer.altPhone)}</span>
              </p>
              <p className="flex justify-between gap-3">
                <span className="text-muted-foreground">Email</span>
                <span className="min-w-0 break-all text-right">{customer.email ?? '—'}</span>
              </p>
              <p className="flex justify-between gap-3">
                <span className="text-muted-foreground">Last order</span>
                <span>{customer.lastOrderAt ? formatDateTime(customer.lastOrderAt) : '—'}</span>
              </p>
              {customer.notes ? <p className="whitespace-pre-line rounded-md bg-muted/40 p-2 text-xs text-muted-foreground">{customer.notes}</p> : null}
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Addresses</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              {customer.addresses.length === 0 ? <p className="text-sm text-muted-foreground">No addresses saved.</p> : null}
              {customer.addresses.map((address) => (
                <div key={address.id} className="rounded-md border p-2 text-sm">
                  <p className="flex items-center gap-1.5 font-medium">
                    <MapPin className="size-3.5 text-muted-foreground" /> {address.label ?? 'Address'}
                    {address.isDefault ? <Badge variant="secondary">Default</Badge> : null}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {address.addressLine}, {address.upazila ? `${address.upazila}, ` : ''}
                    {address.district}
                  </p>
                </div>
              ))}
            </CardContent>
          </Card>
        </div>
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Order history</CardTitle>
          </CardHeader>
          <CardContent>
            {orders.length === 0 ? (
              <EmptyState icon={ShoppingBag} title="No orders yet" description="Orders placed for this customer will appear here." />
            ) : (
              <div className="divide-y">
                {orders.map((order) => (
                  <Link key={order.id} href={`/orders/${order.id}`} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-sm hover:bg-accent/40">
                    <div>
                      <p className="font-medium">{order.code}</p>
                      <p className="text-xs text-muted-foreground">
                        {order.store.name} · {formatDateTime(order.createdAt)}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <StatusBadge status={order.derivedStatus} />
                      <span className="tabular-nums">{formatMoney(order.customerCollectable)}</span>
                    </div>
                  </Link>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
