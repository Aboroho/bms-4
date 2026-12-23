import type { Metadata } from 'next';

import { PageHeader } from '@/components/shared/page-header';
import { SectionTabs } from '@/components/shared/section-tabs';
import { getPrintingSettings } from '@/features/pos/server';
import { PRINT_DOCUMENTS, type PrintDocumentId } from '@/features/pos/schemas/printing-settings.schema';
import { PrintingWorkspace } from '@/features/pos/ui/components/printing/printing-workspace';
import { requirePermission } from '@/lib/auth/authorize';

export const metadata: Metadata = { title: 'Printing settings' };

function parseDocument(value: string | string[] | undefined): PrintDocumentId {
  const candidate = Array.isArray(value) ? value[0] : value;
  return candidate && (PRINT_DOCUMENTS as readonly string[]).includes(candidate) ? (candidate as PrintDocumentId) : 'thermal-invoice';
}

export default async function PrintingSettingsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requirePermission('printing.settings.view');
  const params = await searchParams;
  const settings = await getPrintingSettings();

  return (
    <div className="space-y-5">
      <PageHeader
        title="Printing settings"
        description="Choose a printable document, customize its layout, and check it against editable sample data before printing."
        breadcrumbs={[{ label: 'Administration' }, { label: 'Printing' }]}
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
      <PrintingWorkspace initialSettings={settings} initialDocument={parseDocument(params.document)} />
    </div>
  );
}
