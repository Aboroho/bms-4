import type { Metadata } from 'next';
import { requirePermission } from '@/lib/auth/session';
import { getSettings } from '@/lib/settings';
import { PageHeader } from '@/components/shared/page-header';
import { SectionTabs } from '@/components/shared/section-tabs';
import { GeneralSettingsForm } from '@/features/settings/ui/components//general-settings-form';

export const metadata: Metadata = { title: 'General settings' };

export default async function GeneralSettingsPage() {
  const user = await requirePermission('settings.manage');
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
          { href: '/settings/delivery', label: 'Delivery' },
          { href: '/settings/catalog', label: 'Catalogue' },
          { href: '/settings/courier', label: 'Courier' },
          { href: '/settings/price-tags', label: 'Price tags' },
          { href: '/settings/invoice', label: 'Invoice' },
          { href: '/admin/users', label: 'Users' },
          { href: '/admin/roles', label: 'Roles' },
        ]}
      />
      <GeneralSettingsForm settings={settings} canManage={user.isAdministrator || user.permissions.has('settings.manage')} />
    </div>
  );
}
