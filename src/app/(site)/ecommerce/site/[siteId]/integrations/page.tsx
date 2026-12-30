import type { Metadata } from 'next';
import Link from 'next/link';
import { BookOpen, Wrench } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { EcommerceCredentialsPanel } from '@/features/ecommerce/ui/components/credentials-panel';
import { getEcommerceSiteAdmin } from '@/features/ecommerce/server';
import { SitePageHeader } from '@/features/ecommerce/ui/site-dashboard/site-page-header';
import { ecommerceSiteHref } from '@/features/ecommerce/ui/site-dashboard/site-nav-config';
import { can, requirePermission } from '@/lib/auth/authorize';
import { searchParamsRecordToURLSearchParams, setQueryParam, urlWithQuery } from '@/lib/url-params';

export const metadata: Metadata = { title: 'Ecommerce site · Integrations' };

/**
 * Integrations: API credentials and the two separate documentation products.
 *
 * The API consumer reference and the staff/manager documentation are deliberately
 * distinct pages with distinct audiences — they are never mixed into one
 * document.
 */
export default async function SiteIntegrationsPage({ params, searchParams }: { params: Promise<{ siteId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePermission('ecommerce.view');
  const { siteId } = await params;
  const query = await searchParams;
  const site = await getEcommerceSiteAdmin(user, siteId);
  const canManageKeys = user.isSuperAdmin || can(user, 'ecommerce.keys.manage');
  const canPlayground = user.isSuperAdmin || can(user, 'ecommerce.playground');
  const tab = query.tab === 'documentation' ? 'documentation' : 'credentials';
  const base = `/ecommerce/site/${site.id}/integrations`;
  // Tab hrefs keep every other query parameter and REPLACE the history entry:
  // this is view state of one page, not navigation between pages.
  const tabHref = (id: string) => urlWithQuery(base, setQueryParam(searchParamsRecordToURLSearchParams(query), 'tab', id));

  return <div>
    <SitePageHeader
      title="Integrations"
      description="API credentials for this site, its feed token, and the documentation for building and operating an integration."
      actions={canPlayground ? <Link className="rounded-md border px-3 py-2 text-sm hover:bg-muted" href={ecommerceSiteHref(site.id, 'playground')}>Open API playground</Link> : null}
    />
    <nav aria-label="Integration sections" className="mb-4 flex flex-wrap gap-2 text-sm">
      <Link href={tabHref('credentials')} replace scroll={false} aria-current={tab === 'credentials' ? 'page' : undefined} className={`rounded-md border px-3 py-1.5 ${tab === 'credentials' ? 'bg-muted font-medium' : 'hover:bg-muted'}`}>API credentials</Link>
      <Link href={tabHref('documentation')} replace scroll={false} aria-current={tab === 'documentation' ? 'page' : undefined} className={`rounded-md border px-3 py-1.5 ${tab === 'documentation' ? 'bg-muted font-medium' : 'hover:bg-muted'}`}>API documentation</Link>
    </nav>

    {tab === 'credentials' ? <div className="space-y-4">
      <EcommerceCredentialsPanel siteId={site.id} credentials={site.credentials} canManage={canManageKeys} />
      <Card>
        <CardHeader><CardTitle className="text-base">Before you create a credential</CardTitle></CardHeader>
        <CardContent className="space-y-2 text-sm text-muted-foreground">
          <p>A credential belongs to <strong className="text-foreground">{site.name}</strong> and to no other site. It cannot read or write another site’s data, whatever URL the storefront calls.</p>
          <p>Grant the narrowest set of scopes the integration needs: <code>read</code> for a catalogue-only storefront, <code>write</code> for a storefront server that creates orders, and <code>customer</code> only if you offer customer accounts. Never place a credential in browser code.</p>
          <p>The secret is displayed once. Copy it straight into the integration’s secret store — it cannot be shown again and support cannot recover it.</p>
          <div className="flex flex-wrap gap-2 pt-1">
            <Link className="rounded-md border px-3 py-2 hover:bg-muted" href={tabHref('documentation')} replace scroll={false}>Which scopes should I choose?</Link>
            <Link className="rounded-md border px-3 py-2 hover:bg-muted" href={ecommerceSiteHref(site.id, 'tracking')}>Tracking integrations</Link>
          </div>
        </CardContent>
      </Card>
    </div> : <div className="grid gap-4 lg:grid-cols-2">
      <Card>
        <CardHeader><CardTitle className="text-base">API reference — for developers</CardTitle></CardHeader>
        <CardContent className="space-y-3 text-sm text-muted-foreground">
          <p>Complete reference for building a storefront or integration against this API: getting started, authentication and scopes, every endpoint with its parameters, request and response schemas, examples, common behaviour, step-by-step integration guides and the error reference.</p>
          <p>It contains no internal implementation details and is sufficient to build an integration without access to this BMS installation.</p>
          <Link className="inline-flex items-center gap-2 rounded-md border px-3 py-2 text-foreground hover:bg-muted" href={ecommerceSiteHref(site.id, 'integrations/docs')}><BookOpen className="size-4" /> Open the API reference</Link>
        </CardContent>
      </Card>
      <Card>
        <CardHeader><CardTitle className="text-base">Managing the API — for staff</CardTitle></CardHeader>
        <CardContent className="space-y-3 text-sm text-muted-foreground">
          <p>How to operate the API for this site: what credentials are, creating and revoking them, choosing scopes, rotation and security practice, configuring tracking and payment integrations, using the playground safely and troubleshooting.</p>
          <p>This page contains the warnings about live credentials and state-changing requests. It is written for BMS staff, not for external developers.</p>
          <Link className="inline-flex items-center gap-2 rounded-md border px-3 py-2 text-foreground hover:bg-muted" href={ecommerceSiteHref(site.id, 'integrations/manage')}><Wrench className="size-4" /> Open the manager documentation</Link>
        </CardContent>
      </Card>
    </div>}
  </div>;
}
