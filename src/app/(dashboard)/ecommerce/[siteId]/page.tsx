import { redirect } from 'next/navigation';

/**
 * Obsolete route.
 *
 * `/ecommerce/[siteId]` was the legacy Ecommerce site dashboard and duplicated
 * `/cms/[siteId]`. Both are now one canonical dashboard at
 * `/ecommerce/site/[siteId]`, which resolves and authorizes the site on the server
 * before rendering anything.
 */
export default async function LegacyEcommerceSiteRedirect({ params }: { params: Promise<{ siteId: string }> }) {
  const { siteId } = await params;
  redirect(`/ecommerce/site/${encodeURIComponent(siteId)}`);
}
