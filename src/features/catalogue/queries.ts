import 'server-only';

import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import type { ProductType, RecordStatus } from '@prisma/client';
import { PRODUCT_ATTRIBUTE_IMAGE_SELECT, attributeImageMap, resolveStockItemImage } from '@/features/catalogue/image-inheritance';

export type ProductListFilters = {
  q?: string;
  status?: RecordStatus | 'ALL';
  type?: ProductType | 'ALL';
  categoryId?: string;
  brandId?: string;
  stock?: 'ALL' | 'IN_STOCK' | 'LOW' | 'OUT';
  storeId?: string | null;
  page: number;
  pageSize: number;
  sort?: 'newest' | 'title' | 'price_asc' | 'price_desc';
};

export type ProductListRow = {
  id: string;
  title: string;
  baseSku: string;
  productType: ProductType;
  status: RecordStatus;
  sellingPrice: Prisma.Decimal;
  primaryImage: string | null;
  categoryName: string;
  brandName: string | null;
  variantCount: number;
  stockOnHand: number;
  purchaseCost: Prisma.Decimal | null;
};

export async function listProducts(filters: ProductListFilters): Promise<{ rows: ProductListRow[]; total: number }> {
  const where: Prisma.ProductWhereInput = {};
  if (filters.q) {
    where.OR = [
      { title: { contains: filters.q } },
      { baseSku: { contains: filters.q } },
      { variants: { some: { sku: { contains: filters.q } } } },
    ];
  }
  if (filters.status && filters.status !== 'ALL') where.status = filters.status;
  if (filters.type && filters.type !== 'ALL') where.productType = filters.type;
  if (filters.categoryId) where.categoryId = filters.categoryId;
  if (filters.brandId) where.brandId = filters.brandId;

  const orderBy: Prisma.ProductOrderByWithRelationInput =
    filters.sort === 'title'
      ? { title: 'asc' }
      : filters.sort === 'price_asc'
        ? { sellingPrice: 'asc' }
        : filters.sort === 'price_desc'
          ? { sellingPrice: 'desc' }
          : { createdAt: 'desc' };

  const [products, total] = await Promise.all([
    prisma.product.findMany({
      where,
      orderBy,
      skip: (filters.page - 1) * filters.pageSize,
      take: filters.pageSize,
      select: {
        id: true,
        title: true,
        baseSku: true,
        productType: true,
        status: true,
        sellingPrice: true,
        primaryImage: true,
        purchaseCost: true,
        category: { select: { name: true } },
        brand: { select: { name: true } },
        _count: { select: { variants: true } },
        stockItems: {
          select: {
            stockBalances: {
              where: filters.storeId ? { storeId: filters.storeId } : undefined,
              select: { onHand: true },
            },
          },
        },
      },
    }),
    prisma.product.count({ where }),
  ]);

  let rows: ProductListRow[] = products.map((product) => ({
    id: product.id,
    title: product.title,
    baseSku: product.baseSku,
    productType: product.productType,
    status: product.status,
    sellingPrice: product.sellingPrice,
    primaryImage: product.primaryImage,
    categoryName: product.category.name,
    brandName: product.brand?.name ?? null,
    variantCount: product._count.variants,
    stockOnHand: product.stockItems.reduce(
      (sum, item) => sum + item.stockBalances.reduce((inner, balance) => inner + balance.onHand, 0),
      0,
    ),
    purchaseCost: product.purchaseCost,
  }));

  if (filters.stock && filters.stock !== 'ALL') {
    rows = rows.filter((row) => {
      if (filters.stock === 'OUT') return row.stockOnHand <= 0;
      if (filters.stock === 'IN_STOCK') return row.stockOnHand > 0;
      return row.stockOnHand > 0 && row.stockOnHand <= 5;
    });
  }
  return { rows, total };
}

export async function getCatalogueOptions() {
  const [categories, brands, attributes] = await Promise.all([
    prisma.category.findMany({ where: { isActive: true }, select: { id: true, name: true, parentId: true }, orderBy: { name: 'asc' } }),
    prisma.brand.findMany({ where: { isActive: true }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
    prisma.attribute.findMany({
      where: { isActive: true },
      select: {
        id: true,
        name: true,
        values: { where: { isActive: true }, select: { id: true, value: true }, orderBy: { position: 'asc' } },
      },
      orderBy: { position: 'asc' },
    }),
  ]);
  return { categories, brands, attributes };
}

/** Flat search over sellable SKUs used by order/purchase pickers. */
export async function searchStockItems(query: string, storeId: string | null, limit = 20) {
  const items = await prisma.stockItem.findMany({
    where: {
      isActive: true,
      product: { status: 'ACTIVE' },
      ...(query
        ? {
            OR: [
              { sku: { contains: query } },
              { title: { contains: query } },
              { variantLabel: { contains: query } },
              { product: { title: { contains: query } } },
              { product: { baseSku: { contains: query } } },
            ],
          }
        : {}),
    },
    take: limit,
    orderBy: { title: 'asc' },
    select: {
      id: true,
      sku: true,
      title: true,
      variantLabel: true,
      sellingPrice: true,
      discountPrice: true,
      listPrice: true,
      imageUrl: true,
      productId: true,
      product: {
        select: {
          productType: true,
          primaryImage: true,
          attributes: {
            orderBy: { attribute: { position: 'asc' } },
            select: PRODUCT_ATTRIBUTE_IMAGE_SELECT,
          },
        },
      },
      variant: {
        select: {
          imageUrl: true,
          attributes: {
            orderBy: { attributeValue: { attribute: { position: 'asc' } } },
            select: { attributeValueId: true },
          },
        },
      },
      stockBalances: { where: storeId ? { storeId } : undefined, select: { storeId: true, onHand: true, reserved: true } },
    },
  });
  return items.map((item) => {
    const attributeImages = attributeImageMap(item.product.attributes);
    const imageUrl = resolveStockItemImage({
      stockItemImage: item.imageUrl,
      variant: item.variant
        ? {
            imageUrl: item.variant.imageUrl,
            attributeValueIds: item.variant.attributes.map((attribute) => attribute.attributeValueId),
          }
        : null,
      attributeImages,
      productImage: item.product.primaryImage,
    });
    return {
      id: item.id,
      sku: item.sku,
      title: item.title,
      variantLabel: item.variantLabel,
      price: item.discountPrice ?? item.sellingPrice,
      listPrice: item.listPrice,
      imageUrl,
      productType: item.product.productType,
      productId: item.productId,
      available: item.stockBalances.reduce((sum, balance) => sum + balance.onHand - balance.reserved, 0),
    };
  });
}
