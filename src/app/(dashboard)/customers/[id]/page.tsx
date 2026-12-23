import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Pencil, Phone, MapPin, ShoppingBag, ShoppingCart } from 'lucide-react';

import { PageHeader } from '@/components/shared/page-header';
import { StatusBadge } from '@/components/shared/status-badge';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { getCustomer, getCustomerTitle } from '@/features/customers/server';
import { getCustomerOrderSummaries } from '@/features/orders/server';
import {
  communicationStoreIdsFor,
  customerCommunicationHistory,
  customerIdentities,
  linkableIdentities,
} from '@/features/communications/server';
import { CommunicationHistoryList } from '@/features/communications/ui/components/communication-history';
import { CustomerIdentityControls } from '@/features/communications/ui/components/customer-identity-controls';
import { CustomerStatusActions } from '@/features/customers/ui/components//customer-status-actions';
import { DomainError } from '@/lib/errors';
import { formatPhone } from '@/lib/validation/phone';
import { formatDateTime } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { can, requirePermission } from '@/lib/auth/authorize';

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const title = await getCustomerTitle(id);
  return { title: title ?? 'Customer' };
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
  const orders = await getCustomerOrderSummaries(id);
  /*
   * Communication history is a per-store read: the customer is global, but
   * conversations are returned only from the stores where this user holds
   * communications.history.view — the active store alone never decides.
   */
  const [communication, identities] = await Promise.all([
    customerCommunicationHistory(user, id),
    customerIdentities(user, id),
  ]);
  const identityManageStoreIds = await communicationStoreIdsFor(user, 'communications.identity.manage');
  const canManageIdentities = communication.canManageIdentities && identityManageStoreIds.length > 0;
  const identityLinkOptions = canManageIdentities ? await linkableIdentities(user) : [];
  const canEdit = user.isSuperAdmin || can(user, 'customers.edit');
  const canArchive = user.isSuperAdmin || can(user, 'customers.archive');
  const canRestore = user.isSuperAdmin || can(user, 'customers.restore');
  const canDelete = user.isSuperAdmin || can(user, 'customers.delete');
  // "Create order" only for users who may create orders; the link carries the
  // opaque customer id — never customer PII in the URL.
  const canCreateOrder = user.isSuperAdmin || can(user, 'orders.create');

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
            {canCreateOrder ? (
              <Button asChild size="sm">
                <Link href={`/orders/new?customerId=${customer.id}`} data-testid="customer-create-order">
                  <ShoppingCart className="size-4" /> Create order
                </Link>
              </Button>
            ) : null}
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
        <div className="space-y-4">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Communication history</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <CommunicationHistoryList
              conversations={communication.conversations}
              openChatFrom={`/customers/${id}`}
              emptyDescription="Messenger and Instagram conversations linked to this customer will appear here once messages are captured and the customer identity is linked."
            />
            {canManageIdentities ? (
              <CustomerIdentityControls customerId={customer.id} identities={identities} linkable={identityLinkOptions} />
            ) : identities.length > 0 ? (
              <p className="border-t pt-3 text-xs text-muted-foreground">
                {identities.length} linked Messenger/Instagram identit{identities.length === 1 ? 'y' : 'ies'}.
              </p>
            ) : null}
          </CardContent>
        </Card>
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
                      <StatusBadge status={order.status} />
                      <span className="tabular-nums">{formatMoney(order.collectable?.amount ?? 0)}</span>
                    </div>
                  </Link>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
        </div>
      </div>
    </div>
  );
}
