import type { Metadata } from 'next';

import { PageHeader } from '@/components/shared/page-header';
import { SectionTabs } from '@/components/shared/section-tabs';
import { VariantLabelsClient } from '@/features/pos/ui/components/variant-labels-client';
import { getPrintDocumentSettings, listVariantLabelAttributeOptions } from '@/features/pos/server';
import { can, requirePermission } from '@/lib/auth/authorize';

export const metadata: Metadata = { title: 'Variant labels' };

/**
 * Variant label printing — up to three text rows per variant: the product's
 * base SKU plus ordered attribute values, and up to two independently chosen
 * attribute values (each optional). Reuses the price-tag permission
 * (`price_tags.print`): it covers printing catalogue labels. The Settings tab
 * is a settings control and only exists for users who hold the printing
 * settings view permission.
 */
export default async function VariantLabelsPage() {
  const user = await requirePermission('price_tags.print');
  const settings = await getPrintDocumentSettings('variant-label');
  const attributes = await listVariantLabelAttributeOptions();
  const canViewSettings = user.isSuperAdmin || can(user, 'printing.settings.view');

  return (
    <div className="space-y-5">
      <PageHeader
        title="Variant labels"
        description="Compose up to three text rows from the base SKU and real attribute values, select variants, and print."
        breadcrumbs={[{ label: 'Catalog' }, { label: 'Variant labels' }]}
      />
      <SectionTabs
        label="Variant label sections"
        items={[
          { href: '/variant-labels', label: 'Variant labels' },
          ...(canViewSettings ? [{ href: '/settings/printing?document=variant-label', label: 'Settings' }] : []),
        ]}
      />
      <VariantLabelsClient settings={settings} attributes={attributes} />
    </div>
  );
}
