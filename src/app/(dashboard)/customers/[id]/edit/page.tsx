import type { Metadata } from 'next';

import { PageHeader } from '@/components/shared/page-header';
import { CustomerForm } from '@/features/customers/ui/components//customer-form';
import { getCustomer } from '@/features/customers/server';
import { loadOr404 } from '@/lib/not-found';
import { requirePermission } from '@/lib/auth/authorize';

export const metadata: Metadata = { title: 'Edit customer' };

export default async function EditCustomerPage({ params }: { params: Promise<{ id: string }> }) {
  await requirePermission('customers.edit');
  const { id } = await params;
  const customer = await loadOr404(() => getCustomer(id));
  return (
    <div className="space-y-5">
      <PageHeader title="Edit customer" description={customer.name} breadcrumbs={[{ label: 'Customers', href: '/customers' }, { label: customer.name, href: `/customers/${customer.id}` }, { label: 'Edit' }]} />
      <CustomerForm
        initial={{
          id: customer.id,
          name: customer.name,
          primaryPhone: customer.primaryPhone ?? '',
          altPhone: customer.altPhone ?? '',
          email: customer.email ?? '',
          notes: customer.notes ?? '',
          addresses: customer.addresses.map((address) => ({
            id: address.id,
            label: address.label ?? '',
            addressLine: address.addressLine,
            district: address.district,
            upazila: address.upazila ?? '',
            postCode: '',
            isDefault: address.isDefault,
          })),
        }}
      />
    </div>
  );
}
