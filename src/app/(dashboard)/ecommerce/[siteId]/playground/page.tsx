import { redirect } from 'next/navigation';

/** Obsolete route — merged into the consolidated Ecommerce site dashboard. */
export default async function LegacyEcommercePlaygroundRedirect({ params }: { params: Promise<{ siteId: string }> }) {
  const { siteId } = await params;
  redirect(`/ecommerce/site/${encodeURIComponent(siteId)}/playground`);
}
