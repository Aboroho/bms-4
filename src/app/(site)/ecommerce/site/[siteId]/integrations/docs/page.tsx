import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { requirePermission } from '@/lib/auth/authorize';
import { getEcommerceSiteAdmin } from '@/features/ecommerce/application/queries/site-admin-queries';
import { EcommerceApiUserDocs } from '@/features/ecommerce/ui/docs/api-user-docs';

export const metadata: Metadata = { title: 'Ecommerce API reference' };

/**
 * The **API consumer reference**. Written for external storefront and
 * integration developers; it deliberately contains no internal implementation
 * details and no BMS staff guidance. Staff documentation lives on a separate
 * page under `integrations/manage`.
 */
export default async function EcommerceApiReferencePage({ params }: { params: Promise<{ siteId: string }> }) {
  const user = await requirePermission('ecommerce.view');
  const { siteId } = await params;
  try {
    await getEcommerceSiteAdmin(user, siteId);
  } catch {
    notFound();
  }
  return <EcommerceApiUserDocs
    backHref={`/ecommerce/site/${siteId}/integrations?tab=documentation`}
    openApiUrl="/api/ecommerce/v1/openapi.json"
  />;
}
