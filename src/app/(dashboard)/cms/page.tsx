import type { Metadata } from 'next';
import Link from 'next/link';
import { PageHeader } from '@/components/shared/page-header';
import { Badge } from '@/components/ui/badge';
import { EmptyState } from '@/components/ui/empty-state';
import { listEcommerceSitesPage } from '@/features/ecommerce/server';
import { requirePermission } from '@/lib/auth/authorize';

export const metadata: Metadata = { title: 'Ecommerce CMS' };

/** Dedicated Ecommerce CMS — pick a site to manage (§2). */
export default async function CmsIndexPage() {
  const user = await requirePermission('ecommerce.view');
  const { sites } = await listEcommerceSitesPage(user, {});
  return <div className="space-y-5">
    <PageHeader title="Ecommerce CMS" description="Each storefront site has a dedicated management dashboard: identity, catalogue, stores, delivery, payments, pages, banners, reviews, customers and API access." breadcrumbs={[{ label: 'Administration' }, { label: 'Ecommerce CMS' }]} />
    {sites.length ? <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {sites.map((site) => <Link key={site.id} href={`/cms/${site.id}`} className="rounded-xl border p-4 transition hover:bg-muted/50">
        <div className="flex flex-wrap items-center gap-2"><strong>{site.name}</strong><Badge variant={site.isActive ? 'default' : 'secondary'}>{site.isActive ? 'Active' : 'Inactive'}</Badge></div>
        <p className="mt-1 text-sm text-muted-foreground">/{site.slug}</p>
        <p className="mt-2 text-xs text-muted-foreground">{site.storeCount} store(s) · COD {site.codEnabled ? 'on' : 'off'}</p>
      </Link>)}
    </div> : <EmptyState title="No Ecommerce sites yet" description="Create a storefront site under Ecommerce first, then manage it here." />}
  </div>;
}
