import { redirect } from 'next/navigation';

/** Obsolete route — API credentials moved to Integrations in the site dashboard. */
export default async function CmsApiRedirect({ params }: { params: Promise<{ siteId: string }> }) {
  const { siteId } = await params;
  redirect(`/ecommerce/site/${encodeURIComponent(siteId)}/integrations`);
}
