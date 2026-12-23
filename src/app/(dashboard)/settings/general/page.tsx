import type { Metadata } from 'next';

import { getSettings } from '@/lib/settings';
import { PageHeader } from '@/components/shared/page-header';
import { SectionTabs } from '@/components/shared/section-tabs';
import { GeneralSettingsForm } from '@/features/settings/ui/components//general-settings-form';
import { can, requirePermission } from '@/lib/auth/authorize';

export const metadata: Metadata = { title: 'General settings' };

export default async function GeneralSettingsPage() {
  const user = await requirePermission('business.settings.view');
  const settings = await getSettings();

  return (
    <div className="space-y-5">
      <PageHeader
        title="General settings"
        description="Business identity, display formats and the thresholds behind low-stock and stale-order warnings."
        breadcrumbs={[{ label: 'Administration' }, { label: 'General settings' }]}
      />
      <SectionTabs
        label="Settings sections"
        items={[
          { href: '/settings/general', label: 'General' },
          { href: '/order/delivery_charge', label: 'Delivery' },
          { href: '/catalogue/setting', label: 'Catalogue' },
          { href: '/settings/courier', label: 'Courier' },
          { href: '/settings/printing', label: 'Printing' },
          { href: '/admin/users', label: 'Users' },
          { href: '/admin/roles', label: 'Roles' },
        ]}
      />
      <GeneralSettingsForm settings={settings} canManage={user.isSuperAdmin || can(user, 'business.settings.manage')} />
    </div>
  );
}
