import type { Metadata } from 'next';
import Link from 'next/link';
import { PageHeader } from '@/components/shared/page-header';
import { Button } from '@/components/ui/button';
import { EcommerceSiteList } from '@/features/ecommerce/ui/components//site-list';
import { listEcommerceSitesPage } from '@/features/ecommerce/server';
import { requirePermission } from '@/lib/auth/session';

export const metadata: Metadata = { title: 'Ecommerce sites' };

type SearchParams = Record<string, string | string[] | undefined>;

export default async function EcommerceSitesPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const [user, params] = await Promise.all([requirePermission('ecommerce.view'), searchParams]);
  const query = typeof params.q === 'string' ? params.q : '';
  const statusValue = typeof params.status === 'string' ? params.status : 'all';
  const status = statusValue === 'active' || statusValue === 'inactive' ? statusValue : 'all';
  const parsedPage = typeof params.page === 'string' ? Number(params.page) : 1;
  const page = Number.isSafeInteger(parsedPage) && parsedPage > 0 ? parsedPage : 1;
  const listing = await listEcommerceSitesPage(user, { query, status, page });
  return <div className="space-y-5">
    <PageHeader
      title="Ecommerce"
      description="Manage isolated storefront sites, site-bound API credentials, catalogue visibility, fulfilment stores and tracking. Select a site before changing its settings."
      breadcrumbs={[{ label: 'Administration' }, { label: 'Ecommerce' }]}
      actions={<div className="flex flex-wrap gap-2"><Button asChild variant="outline"><Link href="/ecommerce/docs">API documentation</Link></Button>{user.isAdministrator || user.permissions.has('ecommerce.attribution.correct') ? <Button asChild variant="outline"><Link href="/ecommerce/attribution">Attribution corrections</Link></Button> : null}</div>}
    />
    <EcommerceSiteList
      sites={listing.sites}
      canManage={user.isAdministrator || user.permissions.has('ecommerce.manage')}
      query={listing.query}
      status={listing.status}
      page={listing.page}
      pageCount={listing.pageCount}
      total={listing.total}
    />
  </div>;
}
