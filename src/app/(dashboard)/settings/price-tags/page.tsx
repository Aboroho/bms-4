import type { Metadata } from 'next';
import { requirePermission } from '@/lib/auth/session';
import { PageHeader } from '@/components/shared/page-header';
import { SectionTabs } from '@/components/shared/section-tabs';
import { getPriceTagSettings } from '@/features/pos/server';
import { PriceTagSettingsForm } from '@/features/pos/ui/components//price-tag-settings-form';

export const metadata: Metadata = { title: 'Price tag settings' };

export default async function PriceTagSettingsPage() {
  await requirePermission('pos.settings');
  const settings = await getPriceTagSettings();
  return (
    <div className="space-y-5">
      <PageHeader
        title="Price tag settings"
        description="Configure label size, barcode size, margins, and sheet layout for printed price tags."
        breadcrumbs={[{ label: 'Administration' }, { label: 'Price tag settings' }]}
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
      <PriceTagSettingsForm initial={settings} />
    </div>
  );
}
