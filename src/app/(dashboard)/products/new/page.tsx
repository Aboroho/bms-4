import type { Metadata } from 'next';
import { requirePermission, getStoreContext } from '@/lib/auth/session';
import { PageHeader } from '@/components/shared/page-header';
import { ProductForm } from '@/features/catalogue/components/product-form';
import { getCatalogueOptions } from '@/features/catalogue/queries';

export const metadata: Metadata = { title: 'New product' };

export default async function NewProductPage({ searchParams }: { searchParams: Promise<{ category?: string }> }) {
  const user = await requirePermission('products.create');
  const context = await getStoreContext();
  const { categories, brands, attributes } = await getCatalogueOptions();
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
          description: '',
          sellingPrice: '',
          discountPrice: '',
          purchaseCost: '',
          lowStockThreshold: '',
          isFeatured: false,
          seoTitle: '',
          seoDescription: '',
          attributeIds: [],
          variants: [],
          images: [],
          canEditCost: user.isAdministrator || user.permissions.has('costs.view'),
          canCreate: user.isAdministrator || user.permissions.has('products.create'),
        }}
        categories={categories}
        brands={brands}
        attributes={attributes.map((attribute) => ({ id: attribute.id, name: attribute.name, values: attribute.values }))}
      />
    </div>
  );
}
