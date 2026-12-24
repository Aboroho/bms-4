import type { Metadata } from 'next';
import Link from 'next/link';
import { PageHeader } from '@/components/shared/page-header';
import { Button } from '@/components/ui/button';
import { EcommerceSiteList } from '@/features/ecommerce/ui/components//site-list';
import { listEcommerceSitesPage } from '@/features/ecommerce/server';
import { can, requirePermission } from '@/lib/auth/authorize';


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
      description="Create and find storefront sites. Each site has its own dashboard — open it with “Manage site”, which opens in a new tab and covers catalogue, stores, delivery, payments, content, SEO, reviews, customers, integrations, tracking, analytics and the API playground for that site only."
      breadcrumbs={[{ label: 'Administration' }, { label: 'Ecommerce' }]}
      actions={<div className="flex flex-wrap gap-2"><Button asChild variant="outline"><Link href="/ecommerce/docs">API documentation</Link></Button>{user.isSuperAdmin || can(user, 'ecommerce.attribution.correct') ? <Button asChild variant="outline"><Link href="/ecommerce/attribution">Attribution corrections</Link></Button> : null}</div>}
    />
    <EcommerceSiteList
      sites={listing.sites}
      canManage={user.isSuperAdmin || can(user, 'ecommerce.manage')}
      query={listing.query}
      status={listing.status}
      page={listing.page}
      pageCount={listing.pageCount}
      total={listing.total}
    />
  </div>;
}
