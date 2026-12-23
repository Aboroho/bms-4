import type { Metadata } from 'next';

import { PageHeader } from '@/components/shared/page-header';
import { SectionTabs } from '@/components/shared/section-tabs';
import { getPrintDocumentSettings } from '@/features/pos/server';
import { PriceTagsClient } from '@/features/pos/ui/components//price-tags-client';
import { can, requirePermission } from '@/lib/auth/authorize';

export const metadata: Metadata = { title: 'Price tags' };

export default async function PriceTagsPage() {
  const user = await requirePermission('price_tags.print');
  const settings = await getPrintDocumentSettings('price-tag');
  // The Settings tab is a settings control: it only exists for users who hold
  // the settings view permission, and the settings page re-checks it.
  const canViewSettings = user.isSuperAdmin || can(user, 'printing.settings.view');
  return (
    <div className="space-y-5">
      <PageHeader
        title="Price tags"
        description="Select product variants, set label quantities, preview, and print barcode price tags in one batch."
        breadcrumbs={[{ label: 'Catalog' }, { label: 'Price tags' }]}
      />
      <SectionTabs
        label="Price tag sections"
        items={[
          { href: '/price-tags', label: 'Price Tags' },
          ...(canViewSettings ? [{ href: '/catalogue/price-tags/setting', label: 'Settings' }] : []),
        ]}
      />
      <PriceTagsClient settings={settings} />
    </div>
  );
}
