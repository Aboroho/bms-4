import type { Metadata } from 'next';

import { PageHeader } from '@/components/shared/page-header';
import { CustomerForm } from '@/features/customers/ui/components//customer-form';
import { can, requirePermission } from '@/lib/auth/authorize';

export const metadata: Metadata = { title: 'New customer' };

export default async function NewCustomerPage() {
  await requirePermission('customers.create');
  return (
    <div className="space-y-5">
      <PageHeader title="New customer" breadcrumbs={[{ label: 'Customers', href: '/customers' }, { label: 'New' }]} description="Phones are not unique — two people can share a number." />
      <CustomerForm initial={null} />
    </div>
  );
}
