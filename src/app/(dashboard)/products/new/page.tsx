import type { Metadata } from 'next';

import { PageHeader } from '@/components/shared/page-header';
import { ProductForm } from '@/features/catalogue/ui/components/product-form';
import { getCatalogueOptions } from '@/features/catalogue/server';
import { canEditCosts } from '@/features/catalogue/shared';
import { can, requirePermission } from '@/lib/auth/authorize';
import { getStoreContext } from '@/lib/auth/session';
import { ProductDraftLoader } from '@/features/catalogue/ui/components/product-draft-loader';

export const metadata: Metadata = { title: 'New product' };

export default async function NewProductPage({ searchParams }: { searchParams: Promise<{ category?: string; draft?: string }> }) {
  const user = await requirePermission('products.create');
  const context = await getStoreContext();
  const { categories, brands, attributes } = await getCatalogueOptions();
  const params = await searchParams;
  const initial = {
    title: '',
    baseSku: '',
    productType: 'REGULAR' as const,
    categoryId: params.category && categories.some((c) => c.id === params.category) ? params.category : '',
    brandId: '',
    shortDescription: '',
    description: '',
    sellingPrice: '',
    discountPrice: '',
    lowStockThreshold: '',
    isFeatured: false,
    seoTitle: '',
    seoDescription: '',
    attributeIds: [] as string[],
    attributeValueSelection: {},
    variants: [],
    images: [],
    // Editing a cost needs `costs.edit`; seeing it is a separate permission.
    canEditCost: canEditCosts(user),
    canCreate: user.isSuperAdmin || can(user, 'products.create'),
    canManageAttributes: user.isSuperAdmin || can(user, 'catalog.attributes.manage'),
    canManageSizeGuide: user.isSuperAdmin || can(user, 'catalog.categories.manage'),
    userId: user.id,
  };
  const catalogue = {
    categories,
    brands,
    attributes: attributes.map((attribute) => ({ id: attribute.id, name: attribute.name, supportsImages: attribute.supportsImages, values: attribute.values })),
  };

  /*
   * A duplicated product arrives here as `?draft=<id>`. The draft itself lives
   * only in this browser's IndexedDB, so it is read on the client and merged
   * into the same create form — there is no second creation path, and nothing
   * is written to the database until the form is submitted.
   */
  if (params.draft) {
    return (
      <div className="space-y-5">
        <PageHeader
          title="New product"
          description={`Adding to ${context.isAllStores ? 'the catalogue' : context.stores.find((store) => store.id === context.activeStoreId)?.name ?? 'your store'} · this product is a draft until you save it.`}
          breadcrumbs={[{ label: 'Products', href: '/products' }, { label: 'Draft' }]}
        />
        <ProductDraftLoader draftId={params.draft} userId={user.id} initial={initial} categories={catalogue.categories} brands={catalogue.brands} attributes={catalogue.attributes} />
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <PageHeader
        title="New product"
        description={`Adding to ${context.isAllStores ? 'the catalogue' : context.stores.find((store) => store.id === context.activeStoreId)?.name ?? 'your store'} · stock begins at 0 until purchased or transferred in.`}
        breadcrumbs={[{ label: 'Products', href: '/products' }, { label: 'New' }]}
      />
      <ProductForm initial={initial} categories={catalogue.categories} brands={catalogue.brands} attributes={catalogue.attributes} />
    </div>
  );
}
