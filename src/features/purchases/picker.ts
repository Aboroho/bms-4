import 'server-only';

import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { PRODUCT_ATTRIBUTE_IMAGE_SELECT, attributeImageMap, resolveStockItemImage } from '@/features/catalogue/image-inheritance';

/**
 * Base-product catalogue used by the purchase picker (spec 5, "Add Products").
 *
 * Purchasing happens at product level even when the product has variants: the
 * buyer picks "Speedline Running Shoe", then sets quantities per size inside
 * the form. Only finished, sellable units are bought, so products without a
 * stock item are left out — there is nothing to put on a purchase line.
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
    stockItemId: string;
    sku: string;
    label: string;
    /** Attribute chips such as "Black", "39". */
    chips: string[];
    /** Variant photo, or the product photo when it has none. */
    imageUrl: string | null;
    /** Variant's own Purchase Cost when it has one, else the product's. */
    defaultUnitCost: string | null;
  }>;
};

/** Purchases only ever hold sellable stock items, so a product needs at least one. */
const HAS_STOCK_ITEM: Prisma.ProductWhereInput = { stockItems: { some: { isActive: true } } };

type PurchaseStockItemImage = {
  imageUrl: string | null;
  variant: { imageUrl: string | null; attributes: Array<{ attributeValueId: string }> } | null;
};

function effectiveImageForStockItem(
  item: PurchaseStockItemImage,
  productImage: string | null,
  attributeImages: ReadonlyMap<string, string | null>,
): string | null {
  return resolveStockItemImage({
    stockItemImage: item.imageUrl,
    variant: item.variant
      ? {
          imageUrl: item.variant.imageUrl,
          attributeValueIds: item.variant.attributes.map((attribute) => attribute.attributeValueId),
        }
      : null,
    attributeImages,
    productImage,
  });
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
    ...HAS_STOCK_ITEM,
    ...(params.q
      ? { OR: [{ title: { contains: params.q } }, { baseSku: { contains: params.q } }] }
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
      select: {
        id: true,
        title: true,
        baseSku: true,
        primaryImage: true,
        purchaseCost: true,
        attributes: {
          orderBy: { attribute: { position: 'asc' } },
          select: PRODUCT_ATTRIBUTE_IMAGE_SELECT,
        },
        category: { select: { name: true } },
        brand: { select: { name: true } },
        stockItems: {
          where: { isActive: true },
          orderBy: { variant: { position: 'asc' } },
          select: {
            id: true,
            sku: true,
            variantLabel: true,
            imageUrl: true,
            variant: {
              select: {
                label: true,
                purchaseCost: true,
                imageUrl: true,
                attributes: {
                  orderBy: { attributeValue: { attribute: { position: 'asc' } } },
                  select: {
                    attributeValueId: true,
                    attributeValue: { select: { value: true } },
                  },
                },
              },
            },
          },
        },
      },
    }),
    prisma.product.count({ where }),
  ]);

  return {
    page: Math.max(params.page, 1),
    pageCount: Math.max(1, Math.ceil(total / pageSize)),
    total,
    rows: products.map((product) => {
      const attributeImages = attributeImageMap(product.attributes);
      return {
        id: product.id,
        title: product.title,
        baseSku: product.baseSku,
        imageUrl: product.primaryImage,
        categoryName: product.category.name,
        brandName: product.brand?.name ?? null,
        variants: product.stockItems.map((item) => ({
          stockItemId: item.id,
          sku: item.sku,
          label: item.variant?.label ?? item.variantLabel ?? 'Default',
          chips: item.variant?.attributes.map((attribute) => attribute.attributeValue.value) ?? [],
          imageUrl: effectiveImageForStockItem(item, product.primaryImage, attributeImages),
          defaultUnitCost:
            item.variant?.purchaseCost?.toString() ?? product.purchaseCost?.toString() ?? null,
        })),
      };
    }),
  };
}

/**
 * One product with its variant rows, used when a picked product is expanded
 * inside the form. Returns null when the product is gone or no longer sellable.
 */
export async function purchasePickerProduct(productId: string): Promise<PurchasePickerProduct | null> {
  const product = await prisma.product.findFirst({
    where: { id: productId, status: 'ACTIVE', ...HAS_STOCK_ITEM },
    select: {
      id: true,
      title: true,
      baseSku: true,
      primaryImage: true,
      purchaseCost: true,
      attributes: {
        orderBy: { attribute: { position: 'asc' } },
        select: PRODUCT_ATTRIBUTE_IMAGE_SELECT,
      },
      category: { select: { name: true } },
      brand: { select: { name: true } },
      stockItems: {
        where: { isActive: true },
        orderBy: { variant: { position: 'asc' } },
        select: {
          id: true,
          sku: true,
          variantLabel: true,
          imageUrl: true,
          variant: {
            select: {
              label: true,
              purchaseCost: true,
              imageUrl: true,
              attributes: {
                orderBy: { attributeValue: { attribute: { position: 'asc' } } },
                select: {
                  attributeValueId: true,
                  attributeValue: { select: { value: true } },
                },
              },
            },
          },
        },
      },
    },
  });
  if (!product) return null;
  const attributeImages = attributeImageMap(product.attributes);
  return {
    id: product.id,
    title: product.title,
    baseSku: product.baseSku,
    imageUrl: product.primaryImage,
    categoryName: product.category.name,
    brandName: product.brand?.name ?? null,
    variants: product.stockItems.map((item) => ({
      stockItemId: item.id,
      sku: item.sku,
      label: item.variant?.label ?? item.variantLabel ?? 'Default',
      chips: item.variant?.attributes.map((attribute) => attribute.attributeValue.value) ?? [],
      imageUrl: effectiveImageForStockItem(item, product.primaryImage, attributeImages),
      defaultUnitCost: item.variant?.purchaseCost?.toString() ?? product.purchaseCost?.toString() ?? null,
    })),
  };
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
