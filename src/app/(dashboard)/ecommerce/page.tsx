import type { Metadata } from 'next';
import Link from 'next/link';
import { PageHeader } from '@/components/shared/page-header';
import { Button } from '@/components/ui/button';
import { EcommerceSiteList } from '@/features/ecommerce/components/admin';
import { listEcommerceSites } from '@/features/ecommerce/service';
import { requirePermission } from '@/lib/auth/session';

export const metadata: Metadata = { title: 'Ecommerce sites' };

export default async function EcommerceSitesPage() {
  const user = await requirePermission('ecommerce.view');
  const sites = await listEcommerceSites(user);
  return <div className="space-y-5">
    <PageHeader
      title="Ecommerce"
      description="Manage isolated storefront sites, site-bound API credentials, catalogue visibility, fulfilment stores and tracking. Select a site before changing its settings."
      breadcrumbs={[{ label: 'Administration' }, { label: 'Ecommerce' }]}
      actions={<Button asChild variant="outline"><Link href="/ecommerce/docs">API documentation</Link></Button>}
    />
    <EcommerceSiteList sites={sites} canManage={user.isAdministrator || user.permissions.has('ecommerce.manage')} />
  </div>;
}
