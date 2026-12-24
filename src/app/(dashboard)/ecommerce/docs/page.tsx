import type { Metadata } from 'next';
import { PageHeader } from '@/components/shared/page-header';
import { EcommerceApiDocs } from '@/features/ecommerce/ui/components/api-docs';
import { requirePermission } from '@/lib/auth/authorize';

export const metadata: Metadata = { title: 'Ecommerce API documentation' };

/**
 * The API consumer reference, reachable from the site directory for convenience.
 * The canonical location is a site dashboard's Integrations → API documentation;
 * both render the same component, generated from the single route contract, so
 * there is no second hand-written copy to keep in step.
 */
export default async function EcommerceDocsPage() {
  await requirePermission('ecommerce.view');
  return <div className="space-y-5">
    <PageHeader
      title="Ecommerce API documentation"
      description="Reference for building a storefront against the Ecommerce API: authentication, scopes, every endpoint with its schemas and examples, integration guides and the error reference. Staff guidance on managing credentials is on each site’s Integrations page."
      breadcrumbs={[{ label: 'Administration' }, { label: 'Ecommerce', href: '/ecommerce' }, { label: 'API reference' }]}
    />
    <EcommerceApiDocs backHref="/ecommerce" />
  </div>;
}
