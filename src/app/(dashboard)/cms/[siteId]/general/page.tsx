import type { Metadata } from 'next';
import { CmsIdentityForm } from '@/features/ecommerce/ui/cms/identity-form';
import { EcommerceConfigForm } from '@/features/ecommerce/ui/components/site-settings-forms';
import { getEcommerceSiteAdmin } from '@/features/ecommerce/server';
import { can, requirePermission } from '@/lib/auth/authorize';

export const metadata: Metadata = { title: 'Ecommerce CMS · General' };

type PageContext = { params: Promise<{ siteId: string }> };

/** Site identity, domain, general settings and pre-order messaging (§2/§3). */
export default async function CmsGeneralPage({ params }: PageContext) {
  const user = await requirePermission('ecommerce.view');
  const { siteId } = await params;
  const site = await getEcommerceSiteAdmin(user, siteId);
  const canManage = user.isSuperAdmin || can(user, 'ecommerce.manage');
  return <div className="space-y-5">
    <CmsIdentityForm site={site} canManage={canManage} />
    {canManage ? <EcommerceConfigForm site={site} /> : null}
  </div>;
}
