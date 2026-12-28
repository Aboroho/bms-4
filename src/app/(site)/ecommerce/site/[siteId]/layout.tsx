import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { ArrowLeft, ExternalLink, Globe, Store } from 'lucide-react';
import type { Metadata } from 'next';
import { getPermittedUser } from '@/lib/auth/session';
import { can } from '@/lib/auth/authorize';
import { getEcommerceSiteAdmin } from '@/features/ecommerce/server';
import { ECOMMERCE_SITE_NAV } from '@/features/ecommerce/ui/site-dashboard/site-nav-config';
import { SiteDashboardNav } from '@/features/ecommerce/ui/site-dashboard/site-dashboard-nav';
import { Badge } from '@/components/ui/badge';
import { NotFoundError } from '@/lib/errors';

/**
 * The Ecommerce site dashboard shell.
 *
 * This route group lives **outside** `(dashboard)` on purpose: it must not
 * inherit the BMS `AppShell`, the business navigation, the global store
 * selector, the staff cart drawer or any other unrelated dashboard UI. It has
 * its own shell, scoped to exactly one site.
 *
 * The site is resolved and authorized **on the server, on every request**
 * (`getEcommerceSiteAdmin` asserts `ecommerce.view` and refuses an unknown
 * site). A client-supplied `siteId` is never treated as proof of access, so a
 * tampered URL can never expose another site.
 */

/**
 * Site resolution and authorization below are per-request database reads,
 * so this segment renders dynamically on every request — never prerendered
 * at build time (which would query PostgreSQL during `next build`).
 */
export const dynamic = 'force-dynamic';

export const metadata: Metadata = { title: 'Ecommerce site' };

export default async function EcommerceSiteDashboardLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ siteId: string }>;
}) {
  const { siteId } = await params;
  const user = await getPermittedUser();
  if (!user.isSuperAdmin && !can(user, 'ecommerce.view')) redirect('/');

  // Server-side authorization for the selected site. An unknown or unauthorised
  // site id renders a 404 rather than any part of the dashboard.
  let site: Awaited<ReturnType<typeof getEcommerceSiteAdmin>>;
  try {
    site = await getEcommerceSiteAdmin(user, siteId);
  } catch (error) {
    if (error instanceof NotFoundError) notFound();
    throw error;
  }

  const base = `/ecommerce/site/${site.id}`;
  const orderStore = site.stores.find((store) => store.isOrderStore) ?? null;

  return (
    <div className="flex min-h-dvh flex-col bg-muted/30">
      <header className="sticky top-0 z-30 border-b bg-background">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
          <Link href="/ecommerce" className="inline-flex shrink-0 items-center gap-2 rounded-md border px-3 py-2 text-sm font-medium hover:bg-muted">
            <ArrowLeft className="size-4" /> Site directory
          </Link>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="truncate text-base font-semibold">{site.name}</h1>
              <Badge variant={site.isActive ? 'default' : 'secondary'}>{site.isActive ? 'Active' : 'Inactive'}</Badge>
              <span className="inline-flex items-center gap-1 text-xs text-muted-foreground"><Globe className="size-3" />{site.slug}</span>
            </div>
            <p className="mt-0.5 flex flex-wrap items-center gap-x-3 text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1"><Store className="size-3" />{orderStore ? `Order store: ${orderStore.name}` : 'No order-creation store'}</span>
              {site.publicBaseUrl
                ? <a className="inline-flex items-center gap-1 underline-offset-2 hover:underline" href={site.publicBaseUrl} target="_blank" rel="noopener noreferrer">{site.publicBaseUrl}<ExternalLink className="size-3" /></a>
                : <span>No storefront URL configured</span>}
            </p>
          </div>
        </div>
      </header>
      <div className="flex flex-1 flex-col gap-4 px-4 py-4 lg:flex-row lg:gap-6">
        <aside className="lg:w-56 lg:shrink-0">
          <SiteDashboardNav siteId={site.id} basePath={base} items={ECOMMERCE_SITE_NAV} />
        </aside>
        <main className="min-w-0 flex-1">{children}</main>
      </div>
    </div>
  );
}
