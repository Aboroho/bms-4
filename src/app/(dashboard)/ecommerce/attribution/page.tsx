import type { Metadata } from 'next';
import { PageHeader } from '@/components/shared/page-header';
import { EcommerceAttributionCorrectionForm } from '@/features/ecommerce/ui/components//site-settings-forms';
import { listEcommerceSites } from '@/features/ecommerce/server';
import { requirePermission } from '@/lib/auth/authorize';


export const metadata: Metadata = { title: 'Ecommerce attribution corrections' };

export default async function EcommerceAttributionPage() {
  const user = await requirePermission('ecommerce.view', 'ecommerce.attribution.correct');
  const sites = await listEcommerceSites(user);
  return <div className="space-y-5">
    <PageHeader title="Ecommerce attribution corrections" description="Use only for a documented, authorized site-attribution correction. Source attribution is read from the database; clients cannot submit it." breadcrumbs={[{ label: 'Administration' }, { label: 'Ecommerce', href: '/ecommerce' }, { label: 'Attribution corrections' }]} />
    <EcommerceAttributionCorrectionForm sites={sites.map(({ id, name }) => ({ id, name }))} />
  </div>;
}
