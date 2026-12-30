import type { Metadata } from 'next';
import Link from 'next/link';
import { CmsBannersManager, type AdminBannerRow } from '@/features/ecommerce/ui/cms/banners-manager';
import { CmsPagesManager, type AdminPageRow } from '@/features/ecommerce/ui/cms/pages-manager';
import { getEcommerceSiteAdmin, listEcommerceBannersAdmin, listEcommercePagesAdmin } from '@/features/ecommerce/server';
import { SitePageHeader } from '@/features/ecommerce/ui/site-dashboard/site-page-header';
import { ECOMMERCE_SITE_TABS } from '@/features/ecommerce/ui/site-dashboard/site-nav-config';
import { can, requirePermission } from '@/lib/auth/authorize';
import { searchParamsRecordToURLSearchParams, setQueryParam, urlWithQuery } from '@/lib/url-params';

export const metadata: Metadata = { title: 'Ecommerce site · Content' };

/**
 * Content: pages and banners are closely related submodules of one page rather
 * than two sidebar entries. Both are site-scoped and both are served by the
 * public content API for this site only.
 */
export default async function SiteContentPage({ params, searchParams }: { params: Promise<{ siteId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePermission('ecommerce.view');
  const { siteId } = await params;
  const query = await searchParams;
  const canManage = user.isSuperAdmin || can(user, 'ecommerce.manage');
  const [site, pages, banners] = await Promise.all([
    getEcommerceSiteAdmin(user, siteId),
    listEcommercePagesAdmin(user, siteId),
    listEcommerceBannersAdmin(user, siteId),
  ]);
  const pageRows: AdminPageRow[] = pages.map((page) => ({
    id: page.id, slug: page.slug, title: page.title, content: page.content,
    seoTitle: page.seoTitle, seoDescription: page.seoDescription,
    isPublished: page.isPublished, publishedAt: page.publishedAt, updatedAt: page.updatedAt,
  }));
  const bannerRows: AdminBannerRow[] = banners.map((banner) => ({
    id: banner.id, title: banner.title, description: banner.description, imageUrl: banner.imageUrl,
    mobileImageUrl: banner.mobileImageUrl, altText: banner.altText, ctaText: banner.ctaText,
    ctaUrl: banner.ctaUrl, placement: banner.placement, sortOrder: banner.sortOrder,
    isActive: banner.isActive, startsAt: banner.startsAt, endsAt: banner.endsAt,
  }));
  const tabs = ECOMMERCE_SITE_TABS.content;
  const active = tabs.some((tab) => tab.id === query.tab) ? (query.tab as string) : 'pages';
  const base = `/ecommerce/site/${site.id}/content`;
  // Tab hrefs keep every other query parameter and REPLACE the history entry:
  // the tab is view state of one page, not a navigation between pages. The
  // server decides which panel to render from the query, so the change must go
  // through the router (never history.replaceState alone).
  const tabHref = (id: string) => urlWithQuery(base, setQueryParam(searchParamsRecordToURLSearchParams(query), 'tab', id));

  return <div>
    <SitePageHeader title="Content" description="Static pages and promotional banners served to this site’s storefront." />
    <nav aria-label="Content sections" className="mb-4 flex flex-wrap gap-2 text-sm">
      {tabs.map((tab) => <Link key={tab.id} href={tabHref(tab.id)} replace scroll={false} aria-current={active === tab.id ? 'page' : undefined} className={`rounded-md border px-3 py-1.5 ${active === tab.id ? 'bg-muted font-medium' : 'hover:bg-muted'}`}>{tab.label}</Link>)}
    </nav>
    {active === 'pages'
      ? <CmsPagesManager siteId={site.id} pages={pageRows} canManage={canManage} />
      : <CmsBannersManager siteId={site.id} banners={bannerRows} canManage={canManage} />}
  </div>;
}
