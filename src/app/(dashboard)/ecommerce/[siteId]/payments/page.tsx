import type { Metadata } from 'next';
import { PageHeader } from '@/components/shared/page-header';
import { EcommercePaymentSettingsForm } from '@/features/ecommerce/ui/components//site-settings-forms';
import { EcommerceSiteNav } from '@/features/ecommerce/ui/components//site-nav';
import { getEcommercePaymentSettings } from '@/features/ecommerce/server';
import { getEcommerceSiteAdmin } from '@/features/ecommerce/server';
import { requirePermission } from '@/lib/auth/session';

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
    <EcommerceSiteNav site={site} canManage={true} canKeys={user.isAdministrator || user.permissions.has('ecommerce.keys.manage')} canPlayground={user.isAdministrator || user.permissions.has('ecommerce.playground')} canTracking={user.isAdministrator || user.permissions.has('ecommerce.tracking.view')} canAnalytics={user.isAdministrator || user.permissions.has('ecommerce.analytics.view')} />
    <EcommercePaymentSettingsForm settings={settings} />
  </div>;
}
