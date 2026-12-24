import type { Metadata } from 'next';

import { PageHeader } from '@/components/shared/page-header';
import { ProductForm } from '@/features/catalogue/ui/components//product-form';
import { getCatalogueOptions, getProductAttributeAssignments } from '@/features/catalogue/server';
import { getProductDetail } from '@/features/catalogue/server';
import { canEditCosts } from '@/features/catalogue/shared';
import { loadOr404 } from '@/lib/not-found';
import { activeSupplierOptions } from '@/features/suppliers/server';
import { can } from '@/lib/auth/authorize';
import { requireAnyPermission } from '@/lib/auth/authorize';

export const metadata: Metadata = { title: 'Edit product' };

export default async function EditProductPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireAnyPermission('products.content.edit', 'products.pricing.edit', 'products.media.manage', 'products.stock_policy.manage');
  const { id } = await params;
  const [options, product, suppliers] = await Promise.all([
    getCatalogueOptions(),
    loadOr404(() => getProductDetail(id, user)),
    activeSupplierOptions(),
  ]);
  const productAttributes = await getProductAttributeAssignments(id);

  return (
    <div className="space-y-5">
      <PageHeader
        title="Edit product"
        description={`${product.title} · version ${product.version}`}
        breadcrumbs={[{ label: 'Products', href: '/products' }, { label: product.title, href: `/products/${product.id}` }, { label: 'Edit' }]}
      />
      <ProductForm
        initial={{
          id: product.id,
          version: product.version,
          title: product.title,
          slug: product.slug,
          baseSku: product.baseSku,
          productType: product.productType,
          categoryId: product.category.id,
          brandId: product.brand?.id ?? '',
          shortDescription: product.shortDescription ?? '',
          description: product.description ?? '',
          descriptionContent: product.descriptionContent ?? null,
          primaryImage: product.primaryImage ?? null,
          categoryAttributeValues: Object.fromEntries(product.categoryAttributes.map((entry) => [entry.categoryAttributeId, entry.value])),
          sizeGuideOverride: (() => {
            const raw = product.sizeGuideOverride as { title?: string | null; notes?: string | null; chart?: unknown } | null;
            if (!raw || typeof raw !== 'object' || !raw.chart) return null;
            return { title: raw.title ?? null, notes: raw.notes ?? null, chart: raw.chart as never };
          })(),
          socialTitle: product.socialTitle ?? '',
          socialDescription: product.socialDescription ?? '',
          socialImage: product.socialImage ?? '',
          sellingPrice: product.sellingPrice.toString(),
          discountPrice: product.discountPrice?.toString() ?? '',
          lowStockThreshold: product.lowStockThreshold?.toString() ?? '',
          isFeatured: product.isFeatured,
          seoTitle: product.seoTitle ?? '',
          seoDescription: product.seoDescription ?? '',
          attributeIds: productAttributes.map((row) => row.attributeId),
          attributePriorities: Object.fromEntries(productAttributes.map((row) => [row.attributeId, row.imagePriority])),
          attributeImages: Object.fromEntries(
            productAttributes
              .flatMap((row) => row.values)
              .filter((value) => value.imageUrl)
              .map((value) => [value.attributeValueId, value.imageUrl as string]),
          ),
          variants: product.variants.map((variant) => {
            const stockItem = product.stockItems.find((item) => item.variantId === variant.id);
            return {
              key: variant.id,
              id: variant.id,
              sku: variant.sku,
              barcode: variant.barcode,
              label: variant.label,
              attributeValueIds: Object.fromEntries(variant.attributes.map((attribute) => [attribute.attributeId, attribute.attributeValueId])),
              // Empty means "inherit the product price"; the variant row keeps nulls.
              sellingPrice: variant.sellingPrice?.toString() ?? '',
              discountPrice: variant.discountPrice?.toString() ?? '',
              discountDisabled: variant.discountDisabled,
              lowStockThreshold: variant.lowStockThreshold?.toString() ?? '',
              cost: stockItem?.currentCost?.toString() ?? '',
              imageUrl: variant.imageUrl ?? undefined,
              isActive: variant.isActive,
            };
          }),
          images: product.images.length > 0
            ? product.images.map((image) => ({ url: image.url, alt: image.alt ?? undefined }))
            : product.primaryImage
              ? [{ url: product.primaryImage, alt: product.title }]
              : [],
          baseCost: product.stockItems.find((item) => item.variantId === null)?.currentCost?.toString() ?? '',
          unitOfMeasure: product.unitOfMeasure ?? '',
          preferredSupplierId: product.preferredSupplier?.id ?? '',
          supplierSku: product.supplierSku ?? '',
          reorderLevel: product.reorderLevel?.toString() ?? '',
          reorderQuantity: product.reorderQuantity?.toString() ?? '',
          leadTimeDays: product.leadTimeDays?.toString() ?? '',
          shippingWeightGrams: product.shippingWeightGrams?.toString() ?? '',
          packageLengthMm: product.packageLengthMm?.toString() ?? '',
          packageWidthMm: product.packageWidthMm?.toString() ?? '',
          packageHeightMm: product.packageHeightMm?.toString() ?? '',
          productLengthMm: product.productLengthMm?.toString() ?? '',
          productWidthMm: product.productWidthMm?.toString() ?? '',
          productHeightMm: product.productHeightMm?.toString() ?? '',
          capacityMl: product.capacityMl?.toString() ?? '',
          strapDropMm: product.strapDropMm?.toString() ?? '',
          countryOfOrigin: product.countryOfOrigin ?? '',
          warrantyMonths: product.warrantyMonths?.toString() ?? '',
          warrantyDetails: product.warrantyDetails ?? '',
          specifications: product.specifications.map((specification) => ({ label: specification.label, value: specification.value })),
          tags: product.tags.map((tag) => tag.label),
          // Cost fields appear only with `costs.edit`; the UI never decides alone.
          canEditCost: canEditCosts(user),
          canCreate: user.isSuperAdmin || can(user, 'products.create'),
          canManageAttributes: user.isSuperAdmin || can(user, 'catalog.attributes.manage'),
          canManageSizeGuide: user.isSuperAdmin || can(user, 'catalog.categories.manage'),
        }}
        categories={options.categories}
        brands={options.brands}
        attributes={options.attributes.map((attribute) => ({ id: attribute.id, name: attribute.name, values: attribute.values }))}
        suppliers={suppliers.map((supplier) => ({ id: supplier.id, name: supplier.name }))}
      />
    </div>
  );
}
