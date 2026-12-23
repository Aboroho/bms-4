import type { Metadata } from 'next';

import { PageHeader } from '@/components/shared/page-header';
import { getPrintDocumentSettings } from '@/features/pos/server';
import { PriceTagSettingsWorkspace } from '@/features/pos/ui/components/printing/price-tag-settings-workspace';
import { can, requirePermission } from '@/lib/auth/authorize';

export const metadata: Metadata = { title: 'Price tag settings' };

/**
 * Price-tag configuration. Viewing requires `printing.settings.view`; saving
 * additionally requires `printing.settings.manage` — the workspace hides every
 * save/reset control without it and the save action enforces the same rule on
 * the server. Printing price tags keeps its own `price_tags.print` permission
 * on the /price-tags page. The global settings navigation deliberately stays
 * out of this page.
 */
export default async function PriceTagSettingsPage() {
  const user = await requirePermission('printing.settings.view');
  const settings = await getPrintDocumentSettings('price-tag');

  return (
    <div className="space-y-5">
      <PageHeader
        title="Price tag settings"
        description="Configure the price tag label: size, typography, printed fields, barcode and sheet layout. The same settings drive the Price tags page and every printed batch."
        breadcrumbs={[
          { label: 'Catalog' },
          { label: 'Price tags', href: '/price-tags' },
          { label: 'Settings' },
        ]}
      />
      <PriceTagSettingsWorkspace
        initialSettings={settings}
        canManage={user.isSuperAdmin || can(user, 'printing.settings.manage')}
      />
    </div>
  );
}
