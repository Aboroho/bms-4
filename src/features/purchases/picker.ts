import 'server-only';

import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { PRODUCT_ATTRIBUTE_IMAGE_SELECT, attributeImageMap } from '@/features/catalogue/image-inheritance';

/**
 * Base-product catalogue used by the purchase picker.
 *
 * Purchasing happens at product level even when a product has variants: the
 * buyer picks "Speedline Running Shoe", then sets quantities per size inside
 * the form. A purchase line always points at a variant, because the variant is
 * the stock-bearing identity — the product is only how you find it.
 */

export const PRODUCT_PICKER_PAGE_SIZE = 12;

export type PurchasePickerProduct = {
  id: string;
  title: string;
  baseSku: string;
  imageUrl: string | null;
  categoryName: string;
  brandName: string | null;
  /** Variant rows shown when the product is expanded, already cost-defaulted. */
  variants: Array<{
    variantId: string;
    sku: string;
    label: string;
    /** Attribute chips such as "Black", "39". */
    chips: string[];
    /** Variant photo, or the product photo when it has none. */
    imageUrl: string | null;
    /** The variant's current cost; purchases treat it as a suggestion only. */
    defaultUnitCost: string | null;
  }>;
};

/** A product needs at least one buyable variant to appear in the picker. */
const HAS_VARIANT: Prisma.ProductWhereInput = { variants: { some: { isActive: true } } };

const VARIANT_SELECT = {
  id: true,
  sku: true,
  label: true,
  purchaseCost: true,
  imageUrl: true,
  attributes: {
    orderBy: { attributeValue: { attribute: { position: 'asc' } } },
    select: { attributeValueId: true, attributeValue: { select: { value: true } } },
  },
} satisfies Prisma.ProductVariantSelect;

const PRODUCT_SELECT = {
  id: true,
  title: true,
  baseSku: true,
  primaryImage: true,
  category: { select: { name: true } },
  brand: { select: { name: true } },
  attributes: {
    orderBy: { attribute: { position: 'asc' } },
    select: PRODUCT_ATTRIBUTE_IMAGE_SELECT,
  },
  variants: {
    where: { isActive: true },
    orderBy: { position: 'asc' },
    select: VARIANT_SELECT,
  },
} satisfies Prisma.ProductSelect;

type PickedProduct = Prisma.ProductGetPayload<{ select: typeof PRODUCT_SELECT }>;

function toPickerProduct(product: PickedProduct): PurchasePickerProduct {
  // Attribute-level photos still exist on the product, so a variant without its
  // own picture falls back through attribute → product exactly as elsewhere.
  const attributeImages = attributeImageMap(product.attributes);
  return {
    id: product.id,
    title: product.title,
    baseSku: product.baseSku,
    imageUrl: product.primaryImage,
    categoryName: product.category.name,
    brandName: product.brand?.name ?? null,
    variants: product.variants.map((variant) => ({
      variantId: variant.id,
      sku: variant.sku,
      label: variant.label,
      chips: variant.attributes.map((attribute) => attribute.attributeValue.value),
      imageUrl:
        variant.imageUrl ??
        variant.attributes.map((attribute) => attributeImages.get(attribute.attributeValueId)).find(Boolean) ??
        product.primaryImage,
      defaultUnitCost: variant.purchaseCost?.toString() ?? null,
    })),
  };
}

export async function listPurchasePickerProducts(params: {
  q?: string;
  categoryId?: string;
  brandId?: string;
  page: number;
  pageSize?: number;
}): Promise<{ rows: PurchasePickerProduct[]; total: number; page: number; pageCount: number }> {
  const pageSize = Math.min(Math.max(params.pageSize ?? PRODUCT_PICKER_PAGE_SIZE, 1), 50);
  const where: Prisma.ProductWhereInput = {
    status: 'ACTIVE',
    ...HAS_VARIANT,
    ...(params.q
      ? {
          OR: [
            { title: { contains: params.q } },
            { baseSku: { contains: params.q } },
            { variants: { some: { sku: { contains: params.q } } } },
          ],
        }
      : {}),
    ...(params.categoryId ? { categoryId: params.categoryId } : {}),
    ...(params.brandId ? { brandId: params.brandId } : {}),
  };

  const [products, total] = await Promise.all([
    prisma.product.findMany({
      where,
      skip: (Math.max(params.page, 1) - 1) * pageSize,
      take: pageSize,
      orderBy: { title: 'asc' },
      select: PRODUCT_SELECT,
    }),
    prisma.product.count({ where }),
  ]);

  return {
    page: Math.max(params.page, 1),
    pageCount: Math.max(1, Math.ceil(total / pageSize)),
    total,
    rows: products.map(toPickerProduct),
  };
}

/**
 * One product with its variant rows, used when a picked product is expanded
 * inside the form. Returns null when the product is gone or no longer buyable.
 */
export async function purchasePickerProduct(productId: string): Promise<PurchasePickerProduct | null> {
  const product = await prisma.product.findFirst({
    where: { id: productId, status: 'ACTIVE', ...HAS_VARIANT },
    select: PRODUCT_SELECT,
  });
  return product ? toPickerProduct(product) : null;
}

/** Filter sources for the picker. Only active categories and brands are offered. */
export async function purchasePickerFilters(): Promise<{
  categories: Array<{ id: string; name: string }>;
  brands: Array<{ id: string; name: string }>;
}> {
  const [categories, brands] = await Promise.all([
    prisma.category.findMany({ where: { isActive: true }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
    prisma.brand.findMany({ where: { isActive: true }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
  ]);
  return { categories, brands };
}
