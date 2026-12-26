import 'server-only';

import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import type { ProductType, RecordStatus } from '@prisma/client';
import { PRODUCT_ATTRIBUTE_IMAGE_SELECT, attributeImageMap, resolveStockItemImage } from '@/features/catalogue/domain/image-inheritance';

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
  availableStock: number;
  /** Cheapest variant cost — the "from" price used by the list's Cost column. */
  cost: Prisma.Decimal | null;
};

export async function listProducts(filters: ProductListFilters): Promise<{ rows: ProductListRow[]; total: number }> {
  const where: Prisma.ProductWhereInput = {};
  if (filters.q) {
    where.OR = [
      { title: { contains: filters.q, mode: 'insensitive' } },
      { baseSku: { contains: filters.q, mode: 'insensitive' } },
      { variants: { some: { sku: { contains: filters.q, mode: 'insensitive' } } } },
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
        category: { select: { name: true } },
        brand: { select: { name: true } },
        _count: { select: { variants: true } },
        stockItems: {
          select: {
            currentCost: true,
            balances: {
              where: {
                bucket: 'AVAILABLE',
                ...(filters.storeId ? { storeId: filters.storeId } : {}),
              },
              select: { quantity: true },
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
    availableStock: product.stockItems.reduce(
      (sum, item) => sum + item.balances.reduce((inner, balance) => inner + balance.quantity, 0),
      0,
    ),
    // A regular product and a variant product both report their cheapest
    // authoritative cost: the stock items are the single cost source now.
    cost: product.stockItems.reduce<Prisma.Decimal | null>((cheapest, item) => {
      if (!item.currentCost) return cheapest;
      return cheapest === null || item.currentCost.lessThan(cheapest) ? item.currentCost : cheapest;
    }, null),
  }));

  if (filters.stock && filters.stock !== 'ALL') {
    rows = rows.filter((row) => {
      if (filters.stock === 'OUT') return row.availableStock <= 0;
      if (filters.stock === 'IN_STOCK') return row.availableStock > 0;
      return row.availableStock > 0 && row.availableStock <= 5;
    });
  }
  return { rows, total };
}

/**
 * Category/brand filter options only — the two reference lists the order
 * pickers offer as filters. Split out of `getCatalogueOptions` so consumers
 * that need just the filters (the order-detail line editor, which loads them
 * when the editor opens rather than on every page render) do not also pay
 * for the attributes read.
 */
export async function getCatalogueFilterOptions() {
  const [categories, brands] = await Promise.all([
    prisma.category.findMany({ where: { isActive: true }, select: { id: true, name: true, parentId: true }, orderBy: { name: 'asc' } }),
    prisma.brand.findMany({ where: { isActive: true }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
  ]);
  return { categories, brands };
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
        // The product form only offers the attribute-image selector for
        // attributes that actually support images.
        supportsImages: true,
        values: { where: { isActive: true }, select: { id: true, value: true }, orderBy: { position: 'asc' } },
      },
      orderBy: { position: 'asc' },
    }),
  ]);
  return { categories, brands, attributes };
}

/** Flat search over sellable SKUs used by order/purchase pickers. */
export async function searchStockItems(
  query: string,
  storeId: string | null,
  limit = 20,
  /*
   * Server-resolved scope for the no-store-selected case. The picker action
   * always passes the caller's visible stores here, so omitting the store
   * can never widen the read to every store in the company. Direct internal
   * callers that pass neither keep the historical company-wide sum.
   */
  scopeStoreIds?: string[],
) {
  const items = await prisma.stockItem.findMany({
    where: {
      isActive: true,
      product: { status: 'ACTIVE' },
      ...(query
        ? {
            OR: [
              { sku: { contains: query, mode: 'insensitive' } },
              { title: { contains: query, mode: 'insensitive' } },
              { variantLabel: { contains: query, mode: 'insensitive' } },
              { product: { title: { contains: query, mode: 'insensitive' } } },
              { product: { baseSku: { contains: query, mode: 'insensitive' } } },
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
      balances: {
        where: {
          bucket: 'AVAILABLE',
          ...(storeId ? { storeId } : scopeStoreIds ? { storeId: { in: scopeStoreIds } } : {}),
        },
        select: { bucket: true, quantity: true },
      },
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
      available: item.balances.reduce((sum, balance) => sum + balance.quantity, 0),
    };
  });
}

/**
 * Active product count for the overview dashboard. Inactive products are NOT
 * active — they only ever appear on the Product List, never on dashboards.
 */
export async function countActiveProducts(): Promise<number> {
  return prisma.product.count({ where: { status: 'ACTIVE' } });
}

/**
 * Category/brand/attribute options for the inventory screens: active
 * categories, every brand (stock may still reference a brand that was since
 * deactivated), and active attributes with their active values (the
 * Products/Variants tab filters variants by attribute value).
 */
export async function getInventoryFilterOptions() {
  const [categories, brands, attributes] = await Promise.all([
    prisma.category.findMany({ where: { isActive: true }, orderBy: { name: 'asc' }, select: { id: true, name: true } }),
    prisma.brand.findMany({ orderBy: { name: 'asc' }, select: { id: true, name: true } }),
    prisma.attribute.findMany({
      where: { isActive: true },
      orderBy: [{ position: 'asc' }, { name: 'asc' }],
      select: {
        id: true,
        name: true,
        values: {
          where: { isActive: true },
          orderBy: { position: 'asc' },
          select: { id: true, value: true },
        },
      },
    }),
  ]);
  return { categories, brands, attributes: attributes.filter((attribute) => attribute.values.length > 0) };
}
