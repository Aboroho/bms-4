import type { Metadata } from 'next';
import { requirePermission } from '@/lib/auth/session';
import { PageHeader } from '@/components/shared/page-header';
import { getPriceTagSettings } from '@/features/pos/application/queries';
import { PriceTagsClient } from '@/features/pos/ui/components//price-tags-client';

export const metadata: Metadata = { title: 'Price tags' };

export default async function PriceTagsPage() {
  await requirePermission('price_tags.print');
  const settings = await getPriceTagSettings();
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
