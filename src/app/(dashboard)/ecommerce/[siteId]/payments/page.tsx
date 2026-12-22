import type { Metadata } from 'next';
import { PageHeader } from '@/components/shared/page-header';
import { EcommercePaymentSettingsForm } from '@/features/ecommerce/ui/components//site-settings-forms';
import { EcommerceSiteNav } from '@/features/ecommerce/ui/components//site-nav';
import { getEcommercePaymentSettings } from '@/features/ecommerce/server';
import { getEcommerceSiteAdmin } from '@/features/ecommerce/server';
import { can, requirePermission } from '@/lib/auth/authorize';


export const metadata: Metadata = { title: 'Ecommerce payment settings' };

type PageContext = { params: Promise<{ siteId: string }> };

export default async function EcommerceSitePaymentsPage({ params }: PageContext) {
  const user = await requirePermission('ecommerce.view', 'ecommerce.manage');
  const { siteId } = await params;
  const [site, settings] = await Promise.all([
    getEcommerceSiteAdmin(user, siteId),
    getEcommercePaymentSettings(user, siteId),
  ]);
  return <div className="space-y-5">
    <PageHeader title={`${site.name} · Payments`} description="Configure site-specific COD and bKash redirect checkout. Provider secrets are encrypted and never displayed." breadcrumbs={[{ label: 'Administration' }, { label: 'Ecommerce', href: '/ecommerce' }, { label: site.name, href: `/ecommerce/${site.id}` }, { label: 'Payments' }]} />
    <EcommerceSiteNav site={site} canManage={true} canKeys={user.isSuperAdmin || can(user, 'ecommerce.keys.manage')} canPlayground={user.isSuperAdmin || can(user, 'ecommerce.playground')} canTracking={user.isSuperAdmin || can(user, 'ecommerce.tracking.view')} canAnalytics={user.isSuperAdmin || can(user, 'ecommerce.analytics.view')} />
    <EcommercePaymentSettingsForm settings={settings} />
  </div>;
}
