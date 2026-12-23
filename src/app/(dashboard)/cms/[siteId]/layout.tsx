import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Badge } from '@/components/ui/badge';
import { CmsNav } from '@/features/ecommerce/ui/cms/cms-nav';
import { getEcommerceSiteAdmin } from '@/features/ecommerce/server';
import { requirePermission } from '@/lib/auth/authorize';
import { NotFoundError } from '@/lib/errors';

/**
 * Dedicated Ecommerce CMS dashboard shell (§2): its own layout, navigation and
 * site context. Every page inside is scoped to this site id — the site is
 * loaded with the caller's permission first, so another site's URL never
 * exposes data (no IDOR via URL ids).
 */
export default async function CmsSiteLayout({ children, params }: { children: React.ReactNode; params: Promise<{ siteId: string }> }) {
  const user = await requirePermission('ecommerce.view');
  const { siteId } = await params;
  let site: Awaited<ReturnType<typeof getEcommerceSiteAdmin>>;
  try {
    site = await getEcommerceSiteAdmin(user, siteId);
  } catch (error) {
    if (error instanceof NotFoundError) notFound();
    throw error;
  }
  return <div className="space-y-5">
    <div className="rounded-xl border bg-card p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-semibold">{site.name}</h1>
            <Badge variant={site.isActive ? 'default' : 'secondary'}>{site.isActive ? 'Active' : 'Inactive'}</Badge>
          </div>
          <p className="mt-1 text-sm text-muted-foreground">Ecommerce CMS · /{site.slug}{site.publicBaseUrl ? <> · <span className="break-all">{site.publicBaseUrl}</span></> : null}</p>
        </div>
        <div className="flex flex-wrap gap-2 text-sm">
          <Link className="rounded-md border px-3 py-2 hover:bg-muted" href="/cms">All sites</Link>
          <Link className="rounded-md border px-3 py-2 hover:bg-muted" href={`/ecommerce/${site.id}`}>Classic admin</Link>
        </div>
      </div>
    </div>
    <CmsNav site={{ id: site.id, name: site.name, slug: site.slug, isActive: site.isActive }} />
    {children}
  </div>;
}
