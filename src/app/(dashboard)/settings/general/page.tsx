import type { Metadata } from 'next';
import { requirePermission } from '@/lib/auth/session';
import { getSettings } from '@/lib/settings';
import { PageHeader } from '@/components/shared/page-header';
import { GeneralSettingsForm } from '@/features/settings/components/general-settings-form';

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
      <GeneralSettingsForm settings={settings} canManage={user.isAdministrator || user.permissions.has('settings.manage')} />
    </div>
  );
}
