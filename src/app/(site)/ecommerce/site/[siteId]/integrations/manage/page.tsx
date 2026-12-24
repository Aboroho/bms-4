import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { requirePermission } from '@/lib/auth/authorize';
import { getEcommerceSiteAdmin } from '@/features/ecommerce/application/queries/site-admin-queries';
import { EcommerceApiManagerDocs } from '@/features/ecommerce/ui/docs/api-manager-docs';

export const metadata: Metadata = { title: 'Managing the Ecommerce API' };

/**
 * The **API manager documentation**. Written for BMS staff and site
 * administrators who issue credentials and configure integrations. It is a
 * separate product from the consumer reference under `integrations/docs` — the
 * two audiences are never mixed into one document.
 */
export default async function EcommerceApiManagerDocsPage({ params }: { params: Promise<{ siteId: string }> }) {
  const user = await requirePermission('ecommerce.view');
  const { siteId } = await params;
  try {
    await getEcommerceSiteAdmin(user, siteId);
  } catch {
    notFound();
  }
  return <EcommerceApiManagerDocs
    backHref={`/ecommerce/site/${siteId}/integrations?tab=documentation`}
    userDocsHref={`/ecommerce/site/${siteId}/integrations/docs`}
    playgroundHref={`/ecommerce/site/${siteId}/playground`}
  />;
}
