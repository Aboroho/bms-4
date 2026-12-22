import type { Metadata } from 'next';

import { PageHeader } from '@/components/shared/page-header';
import { getPrintDocumentSettings } from '@/features/pos/server';
import { PriceTagsClient } from '@/features/pos/ui/components//price-tags-client';
import { requirePermission } from '@/lib/auth/authorize';

export const metadata: Metadata = { title: 'Price tags' };

export default async function PriceTagsPage() {
  await requirePermission('price_tags.print');
  const settings = await getPrintDocumentSettings('price-tag');
  return (
    <div className="space-y-5">
      <PageHeader
        title="Price tags"
        description="Select product variants, set label quantities, preview, and print barcode price tags in one batch."
        breadcrumbs={[{ label: 'Catalog' }, { label: 'Price tags' }]}
      />
      <PriceTagsClient settings={settings} />
    </div>
  );
}
