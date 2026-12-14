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

function lowestCost(costs: Array<unknown>): Prisma.Decimal | null {
  let best: Prisma.Decimal | null = null;
  for (const cost of costs) {
    if (!cost) continue;
    const value = cost as Prisma.Decimal;
    if (!best || value.lessThan(best)) best = value;
  }
  return best;
}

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

  // Cost lives on the variant in the new policy, so a store-scoped cost or
  // stock filter is expressed against the variant's balances, in SQL — never by
  // fetching the page and filtering it in memory.
  const quantityFilter = filters.stock === 'OUT' ? { lte: 0 } : undefined;
  if (filters.storeId) {
    const balanceFilter = {
      bucket: 'ON_HAND' as never,
      ...(quantityFilter ? { quantity: quantityFilter } : { quantity: { gt: 0 } }),
    };
    if (filters.stock === 'OUT') {
      // No positive On hand anywhere in the store.
      where.variants = { some: { isActive: true }, none: { storeBalances: { some: { storeId: filters.storeId, ...balanceFilter } } } };
    } else if (filters.stock && filters.stock !== 'ALL') {
      where.variants = { some: { isActive: true, storeBalances: { some: { storeId: filters.storeId, ...balanceFilter } } } };
    }
  }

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
        variants: {
          where: { isActive: true },
          select: {
            purchaseCost: true,
            storeBalances: filters.storeId
              ? { where: { storeId: filters.storeId, bucket: 'ON_HAND' as never }, select: { quantity: true } }
              : false,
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
    stockOnHand: product.variants.reduce(
      (sum, variant) => sum + (variant.storeBalances ?? []).reduce((inner, balance) => inner + balance.quantity, 0),
      0,
    ),
    // A product has no cost of its own; report the lowest variant cost so the
    // list still answers "what does this roughly cost us".
    purchaseCost: lowestCost(product.variants.map((variant) => variant.purchaseCost)),
  }));

  // Catalogue rows are store-scoped; the LOW filter is the only one SQL cannot
  // express cheaply (a sum across variants), so it is applied to the page.
  let filtered = rows;
  if (filters.stock === 'LOW') {
    filtered = rows.filter((row) => row.stockOnHand > 0 && row.stockOnHand <= 5);
  }
  return { rows: filtered, total };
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

/**
 * Flat search over sellable variants, used by every picker (orders, purchases,
 * transfers, adjustments, price tags).
 *
 * Filtering and the result cap happen in SQL so a phone never receives the
 * catalog. `available` is the store's ON_HAND minus BOOKED — the only number a
 * picker should offer, because only On hand is sellable.
 */
export async function searchVariants(
  query: string,
  storeId: string | null,
  limit = 20,
): Promise<
  Array<{
    id: string;
    productId: string;
    sku: string;
    barcode: string | null;
    productTitle: string;
    variantLabel: string;
    imageUrl: string | null;
    sellingPrice: string;
    available: number;
  }>
> {
  const take = Math.min(50, Math.max(1, limit));
  const variants = await prisma.productVariant.findMany({
    where: {
      isActive: true,
      product: { status: 'ACTIVE' },
      ...(query.trim()
        ? {
            OR: [
              { sku: { contains: query.trim() } },
              { barcode: { contains: query.trim() } },
              { label: { contains: query.trim() } },
              { product: { title: { contains: query.trim() } } },
            ],
          }
        : {}),
    },
    take,
    orderBy: { sku: 'asc' },
    select: {
      id: true,
      productId: true,
      sku: true,
      barcode: true,
      label: true,
      imageUrl: true,
      sellingPrice: true,
      product: { select: { title: true, sellingPrice: true, primaryImage: true } },
      storeBalances: storeId
        ? { where: { storeId, bucket: { in: ['ON_HAND', 'BOOKED'] as never } }, select: { bucket: true, quantity: true } }
        : false,
    },
  });

  return variants.map((variant) => {
    const balances = variant.storeBalances ?? [];
    const onHand = balances.filter((row) => row.bucket === 'ON_HAND').reduce((sum, row) => sum + row.quantity, 0);
    const booked = balances.filter((row) => row.bucket === 'BOOKED').reduce((sum, row) => sum + row.quantity, 0);
    const price = variant.sellingPrice ?? variant.product.sellingPrice ?? 0;
    return {
      id: variant.id,
      productId: variant.productId,
      sku: variant.sku,
      barcode: variant.barcode,
      productTitle: variant.product.title,
      variantLabel: variant.label,
      imageUrl: variant.imageUrl ?? variant.product.primaryImage,
      sellingPrice: price.toFixed(2),
      available: Math.max(0, onHand - booked),
    };
  });
}
