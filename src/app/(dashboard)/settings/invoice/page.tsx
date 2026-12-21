import type { Metadata } from 'next';
import { requirePermission } from '@/lib/auth/session';
import { PageHeader } from '@/components/shared/page-header';
import { SectionTabs } from '@/components/shared/section-tabs';
import { getInvoiceSettings } from '@/features/pos/server';
import { InvoiceSettingsForm } from '@/features/pos/ui/components//invoice-settings-form';

export const metadata: Metadata = { title: 'Invoice settings' };

export default async function InvoiceSettingsPage() {
  await requirePermission('pos.settings');
  const settings = await getInvoiceSettings();
  return (
    <div className="space-y-5">
      <PageHeader
        title="Invoice printing settings"
        description="Configure thermal and normal invoices, courier label dimensions, margins, fonts, logo, and footer text."
        breadcrumbs={[{ label: 'Administration' }, { label: 'Invoice settings' }]}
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
      <InvoiceSettingsForm initial={settings} />
    </div>
  );
}
