import Link from 'next/link';
import { PageHeader } from '@/components/shared/page-header';
import { cn } from '@/lib/utils';
import { RackStoreSelector, type RackStoreChoice } from '@/features/inventory/ui/components//rack-store-selector';

export type RackSectionKey = 'list' | 'transfer' | 'pending' | 'ready-parcel';

const SECTIONS: Array<{ key: RackSectionKey; label: string; href: string }> = [
  { key: 'list', label: 'Rack list', href: '/inventory/racks' },
  { key: 'transfer', label: 'Rack transfer', href: '/inventory/racks/transfer' },
  { key: 'pending', label: 'Pending rack assign', href: '/inventory/racks/pending' },
  { key: 'ready-parcel', label: 'Ready Parcel', href: '/inventory/racks/ready-parcel' },
];

export function RackPageHeader({
  title,
  description,
  breadcrumbs,
  active,
  stores,
  storeId,
  availableSections,
  hasUnsavedChanges,
}: {
  title: string;
  description: string;
  breadcrumbs?: Array<{ label: string; href?: string }>;
  active: RackSectionKey;
  stores: RackStoreChoice[];
  storeId: string;
  availableSections: RackSectionKey[];
  hasUnsavedChanges?: boolean;
}) {
  return (
    <div className="space-y-3">
      <PageHeader
        title={title}
        description={description}
        breadcrumbs={breadcrumbs ?? [{ label: 'Catalog', href: '/inventory' }, { label: 'Racks' }]}
        actions={<RackStoreSelector stores={stores} storeId={storeId} hasUnsavedChanges={hasUnsavedChanges} />}
      />
      <nav aria-label="Rack operations" className="flex gap-1 overflow-x-auto rounded-xl border bg-card p-1 scrollbar-thin">
        {SECTIONS.filter((section) => availableSections.includes(section.key)).map((section) => (
          <Link
            key={section.key}
            href={`${section.href}?store=${encodeURIComponent(storeId)}`}
            aria-current={active === section.key ? 'page' : undefined}
            className={cn(
              'inline-flex min-h-10 shrink-0 items-center rounded-lg px-3 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
              active === section.key ? 'bg-primary text-primary-foreground shadow-sm' : 'text-muted-foreground hover:bg-accent hover:text-foreground',
            )}
          >
            {section.label}
          </Link>
        ))}
      </nav>
    </div>
  );
}
