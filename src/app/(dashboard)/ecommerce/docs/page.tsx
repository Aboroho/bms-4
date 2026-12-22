import type { Metadata } from 'next';
import { PageHeader } from '@/components/shared/page-header';
import { EcommerceApiDocs } from '@/features/ecommerce/ui/components//api-docs';
import { requirePermission } from '@/lib/auth/authorize';


export const metadata: Metadata = { title: 'Ecommerce API documentation' };

export default async function EcommerceDocsPage() {
  await requirePermission('ecommerce.view');
  return <div className="space-y-5">
    <PageHeader title="Ecommerce API documentation" description="Readable route reference, authentication rules, checkout examples, environment requirements and operational limits." breadcrumbs={[{ label: 'Administration' }, { label: 'Ecommerce', href: '/ecommerce' }, { label: 'API docs' }]} />
    <EcommerceApiDocs />
  </div>;
}
