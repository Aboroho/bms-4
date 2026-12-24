'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { ExternalLink, Plus } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { createEcommerceSiteAction, updateEcommerceSiteAction } from '@/features/ecommerce/server/actions';
import type { SiteSummary } from '@/features/ecommerce/ui/components/admin-shared';
import { actionError, SectionCard } from '@/features/ecommerce/ui/components/admin-shared';
import { can } from '@/lib/auth/authorize';

/** Public site directory table for the Ecommerce dashboard home. */
export function EcommerceSiteList({ sites, canManage, query, status, page, pageCount, total }: {
  sites: SiteSummary[];
  canManage: boolean;
  query: string;
  status: 'all' | 'active' | 'inactive';
  page: number;
  pageCount: number;
  total: number;
}) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  const [name, setName] = React.useState('');
  const [slug, setSlug] = React.useState('');
  const [url, setUrl] = React.useState('');
  const create = (event: React.FormEvent) => {
    event.preventDefault();
    startTransition(async () => {
      const result = await createEcommerceSiteAction({ name, slug, publicBaseUrl: url || null });
      if (!result.ok) { toast.error(actionError(result)); return; }
      toast.success(`Storefront "${result.data.name}" created. Use “Manage site” to configure it.`);
      // Creating a site returns the user to the site directory — never to a
      // second, duplicate site-management dashboard.
      setName('');
      setSlug('');
      setUrl('');
      router.push('/ecommerce');
      router.refresh();
    });
  };
  const pageHref = (targetPage: number) => {
    const params = new URLSearchParams();
    if (query) params.set('q', query);
    if (status !== 'all') params.set('status', status);
    params.set('page', String(targetPage));
    return `/ecommerce?${params.toString()}`;
  };
  const toggleSite = (site: SiteSummary) => {
    const confirmation = site.isActive
      ? `Deactivate "${site.name}"? Storefront API access will stop, but site configuration, credentials, attribution and existing orders will be retained. You can reactivate it later.`
      : `Reactivate "${site.name}"? Its site-bound API credentials will work again and the public storefront can accept requests.`;
    if (!window.confirm(confirmation)) return;
    startTransition(async () => {
      const result = await updateEcommerceSiteAction({ siteId: site.id, isActive: !site.isActive });
      if (!result.ok) { toast.error(actionError(result)); return; }
      toast.success(`Storefront "${site.name}" ${site.isActive ? 'deactivated' : 'reactivated'}.`);
      router.refresh();
    });
  };

  return <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
    <div className="space-y-3">
      <SectionCard title="Storefront sites" description="Search and filter the site directory. “Manage site” opens that site’s own dashboard in a new tab. Deactivation is reversible and retains site history.">
        <form action="/ecommerce" method="get" className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_150px_auto]">
          <div className="space-y-1"><Label htmlFor="ecommerce-site-search">Search sites</Label><Input id="ecommerce-site-search" name="q" defaultValue={query} maxLength={100} placeholder="Name, slug or storefront URL" /></div>
          <div className="space-y-1"><Label htmlFor="ecommerce-site-status">Status</Label><select id="ecommerce-site-status" name="status" defaultValue={status} className="h-10 w-full rounded-md border bg-background px-3 text-sm"><option value="all">All sites</option><option value="active">Active</option><option value="inactive">Inactive</option></select></div>
          <div className="flex items-end"><Button type="submit" variant="outline">Search</Button></div>
        </form>
        <p className="mt-3 text-xs text-muted-foreground" aria-live="polite">{total} site(s) · page {page} of {Math.max(pageCount, 1)}</p>
      </SectionCard>
      {sites.length ? sites.map((site) => <div key={site.id} className="flex flex-wrap items-start justify-between gap-3 rounded-xl border bg-card p-4 transition hover:border-primary/50 hover:shadow-sm">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><h2 className="font-semibold">{site.name}</h2><Badge variant={site.isActive ? 'default' : 'secondary'}>{site.isActive ? 'Active' : 'Inactive'}</Badge></div><p className="mt-1 text-sm text-muted-foreground">/{site.slug}{site.publicBaseUrl ? ` · ${site.publicBaseUrl}` : ''}</p></div>
            <span className="text-xs text-muted-foreground">{site.catalogMode === 'SELECTED' ? 'Selected catalogue' : 'All active products'} · COD {site.codEnabled ? 'on' : 'off'}</span>
          </div>
          <div className="mt-3 flex flex-wrap gap-4 text-xs text-muted-foreground"><span>{site.storeCount} store(s)</span><span>{site.credentialCount} credential(s)</span><span>Created {new Date(site.createdAt).toLocaleDateString()}</span></div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {/* The site dashboard is a separate application surface, so it opens in
              a new tab through a real link with an explicit opener policy. */}
          <Button asChild size="sm">
            <Link href={`/ecommerce/site/${site.id}`} target="_blank" rel="noopener noreferrer">
              Manage site <ExternalLink className="ml-2 size-4" />
            </Link>
          </Button>
          {canManage ? <Button type="button" size="sm" variant={site.isActive ? 'outline' : 'secondary'} onClick={() => toggleSite(site)} disabled={pending}>{site.isActive ? 'Deactivate' : 'Reactivate'}</Button> : null}
        </div>
      </div>) : <div className="rounded-xl border border-dashed p-8 text-center text-sm text-muted-foreground">{query || status !== 'all' ? 'No sites match these filters.' : 'No Ecommerce sites yet. Create a site to start configuring an isolated storefront.'}</div>}
      {pageCount > 1 ? <nav aria-label="Ecommerce site pages" className="flex items-center justify-between gap-3 rounded-xl border p-3">
        {page > 1 ? <Button asChild variant="outline" size="sm"><Link href={pageHref(page - 1)}>Previous</Link></Button> : <Button variant="outline" size="sm" disabled>Previous</Button>}
        <span className="text-sm text-muted-foreground">Page {page} of {pageCount}</span>
        {page < pageCount ? <Button asChild variant="outline" size="sm"><Link href={pageHref(page + 1)}>Next</Link></Button> : <Button variant="outline" size="sm" disabled>Next</Button>}
      </nav> : null}
    </div>
    {canManage ? <SectionCard title="Create storefront" description="Each storefront has its own API credentials, catalogue rules, fulfilment stores, and shipping configuration.">
      <form onSubmit={create} className="space-y-3">
        <div className="space-y-1"><Label htmlFor="ecommerce-site-name">Site name</Label><Input id="ecommerce-site-name" required minLength={2} maxLength={150} value={name} onChange={(event) => setName(event.target.value)} placeholder="Main online store" /></div>
        <div className="space-y-1"><Label htmlFor="ecommerce-site-slug">Site slug</Label><Input id="ecommerce-site-slug" required maxLength={100} pattern="[a-z0-9]+(-[a-z0-9]+)*" value={slug} onChange={(event) => setSlug(event.target.value)} placeholder="main-online-store" /><p className="text-xs text-muted-foreground">Lowercase letters, numbers and hyphens.</p></div>
        <div className="space-y-1"><Label htmlFor="ecommerce-site-url">Public storefront URL (optional during setup)</Label><Input id="ecommerce-site-url" type="url" value={url} onChange={(event) => setUrl(event.target.value)} placeholder="https://shop.example.com" /></div>
        <Button type="submit" disabled={pending}><Plus className="mr-2 size-4" />Create site</Button>
      </form>
    </SectionCard> : null}
  </div>;
}
