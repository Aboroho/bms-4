import { redirect } from 'next/navigation';

/**
 * Obsolete route.
 *
 * The Ecommerce CMS site dashboard (`/cms/[siteId]`) and the legacy Ecommerce
 * site dashboard (`/ecommerce/[siteId]`) were merged into one canonical site
 * dashboard at `/ecommerce/site/[siteId]`.
 *
 * The destination layout resolves and authorizes the site on the server before
 * rendering anything, so this redirect cannot be used to reach a site the
 * caller is not permitted to see.
 */
export default async function CmsSiteRedirect({ params }: { params: Promise<{ siteId: string }> }) {
  const { siteId } = await params;
  redirect(`/ecommerce/site/${encodeURIComponent(siteId)}`);
}
