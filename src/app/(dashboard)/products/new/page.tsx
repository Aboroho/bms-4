import type { Metadata } from 'next';

import { PageHeader } from '@/components/shared/page-header';
import { ProductForm } from '@/features/catalogue/ui/components//product-form';
import { getCatalogueOptions } from '@/features/catalogue/server';
import { activeSupplierOptions } from '@/features/suppliers/server';
import { canEditCosts } from '@/features/catalogue/shared';
import { can, requirePermission } from '@/lib/auth/authorize';
import { getStoreContext } from '@/lib/auth/session';

export const metadata: Metadata = { title: 'New product' };

export default async function NewProductPage({ searchParams }: { searchParams: Promise<{ category?: string }> }) {
  const user = await requirePermission('products.create');
  const context = await getStoreContext();
  const [{ categories, brands, attributes }, suppliers] = await Promise.all([getCatalogueOptions(), activeSupplierOptions()]);
  const params = await searchParams;
  return (
    <div className="space-y-5">
      <PageHeader
        title="New product"
        description={`Adding to ${context.isAllStores ? 'the catalogue' : context.stores.find((store) => store.id === context.activeStoreId)?.name ?? 'your store'} · stock begins at 0 until purchased or transferred in.`}
        breadcrumbs={[{ label: 'Products', href: '/products' }, { label: 'New' }]}
      />
      <ProductForm
        initial={{
          title: '',
          baseSku: '',
          productType: 'REGULAR',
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
          attributeIds: [],
          variants: [],
          images: [],
          // Editing a cost needs `costs.edit`; seeing it is a separate permission.
          canEditCost: canEditCosts(user),
          canCreate: user.isSuperAdmin || can(user, 'products.create'),
          canManageAttributes: user.isSuperAdmin || can(user, 'catalog.attributes.manage'),
          canManageSizeGuide: user.isSuperAdmin || can(user, 'catalog.categories.manage'),
        }}
        categories={categories}
        brands={brands}
        attributes={attributes.map((attribute) => ({ id: attribute.id, name: attribute.name, values: attribute.values }))}
        suppliers={suppliers.map((supplier) => ({ id: supplier.id, name: supplier.name }))}
      />
    </div>
  );
}
