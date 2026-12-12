import type { Metadata } from 'next';
import { requirePermission } from '@/lib/auth/session';
import { PageHeader } from '@/components/shared/page-header';
import { ProductForm } from '@/features/catalogue/components/product-form';
import { getCatalogueOptions } from '@/features/catalogue/queries';
import { getProductDetail, costVisible } from '@/features/catalogue/service';
import { prisma } from '@/lib/db';
import { loadOr404 } from '@/lib/not-found';

export const metadata: Metadata = { title: 'Edit product' };

export default async function EditProductPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePermission('products.edit');
  const { id } = await params;
  const [options, product] = await Promise.all([
    getCatalogueOptions(),
    loadOr404(() => getProductDetail(id, user)),
  ]);
  const productAttributes = await prisma.productAttribute.findMany({
    where: { productId: id },
    orderBy: { attribute: { position: 'asc' } },
    select: {
      attributeId: true,
      // The per-value photo is part of what the edit form restores.
      values: { select: { attributeValueId: true, imageUrl: true } },
      attribute: { select: { id: true, name: true, values: { where: { isActive: true }, select: { id: true, value: true } } } },
    },
  });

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
          description: product.description ?? '',
          sellingPrice: product.sellingPrice.toString(),
          discountPrice: product.discountPrice?.toString() ?? '',
          purchaseCost: product.purchaseCost?.toString() ?? '',
          lowStockThreshold: product.lowStockThreshold?.toString() ?? '',
          isFeatured: product.isFeatured,
          seoTitle: product.seoTitle ?? '',
          seoDescription: product.seoDescription ?? '',
          attributeIds: productAttributes.map((row) => row.attributeId),
          attributeImages: Object.fromEntries(
            productAttributes
              .flatMap((row) => row.values)
              .filter((value) => value.imageUrl)
              .map((value) => [value.attributeValueId, value.imageUrl as string]),
          ),
          variants: product.variants.map((variant) => ({
            key: variant.id,
            id: variant.id,
            sku: variant.sku,
            barcode: variant.barcode,
            label: variant.label,
            attributeValueIds: Object.fromEntries(variant.attributes.map((attribute) => [attribute.attributeId, attribute.attributeValueId])),
            sellingPrice: variant.sellingPrice?.toString() ?? product.sellingPrice.toString(),
            purchaseCost: variant.purchaseCost?.toString() ?? '',
            imageUrl: variant.imageUrl ?? undefined,
            isActive: variant.isActive,
          })),
          images: product.images.length > 0
            ? product.images.map((image) => ({ url: image.url, alt: image.alt ?? undefined }))
            : product.primaryImage
              ? [{ url: product.primaryImage, alt: product.title }]
              : [],
          canEditCost: costVisible(user),
          canCreate: user.isAdministrator || user.permissions.has('products.create'),
        }}
        categories={options.categories}
        brands={options.brands}
        attributes={options.attributes.map((attribute) => ({ id: attribute.id, name: attribute.name, values: attribute.values }))}
      />
    </div>
  );
}
