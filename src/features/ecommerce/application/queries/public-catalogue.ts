import 'server-only';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma, type Tx } from '@/lib/db';
import { cacheAside, cacheKeys } from '@/lib/cache';
import { NotFoundError, ValidationError } from '@/lib/errors';
import { buildAssociatedAvailabilityMap, findConfiguredOrderStore } from '@/features/ecommerce/domain/policies/store.policy';
import { parseEcommerceShippingRules } from '@/features/ecommerce/domain/policies/delivery.policy';
import { type EcommerceApiContext } from '@/features/ecommerce/infrastructure/credentials';

export async function getPublicEcommerceConfig(context: EcommerceApiContext) {
  return cacheAside(
    cacheKeys.publicEcommerceConfig(context.siteId),
    publicEcommerceConfigSchema,
    async () => {
      const config = requireSiteConfig(context);
      return {
        site: { name: context.site.name, slug: context.site.slug },
        currency: config.currency,
        codEnabled: config.codEnabled,
        guestCheckoutEnabled: config.guestCheckoutEnabled,
        allowLowStockOrders: config.allowLowStockOrders,
        orderStoreConfigured: Boolean(findConfiguredOrderStore(config.orderStoreId, inventoryStores(context))),
        defaultDeliveryCharge: String(config.defaultDeliveryCharge ?? '0.00'),
        freeShippingThreshold: config.freeShippingThreshold === null ? null : String(config.freeShippingThreshold),
        shippingRules: parseEcommerceShippingRules(config.shippingRules),
        catalogMode: config.catalogMode,
      };
    },
    { ttlSeconds: 60, jitterRatio: 0.1, staleWhileRevalidateSeconds: 30 },
  );
}

export async function listPublicEcommerceProducts(context: EcommerceApiContext, params: {
  q?: string; page?: number; pageSize?: number; productId?: string; productSlug?: string; excludeProductId?: string;
  category?: string; brand?: string; featured?: boolean; minPrice?: string; maxPrice?: string;
  sort?: 'title' | 'newest' | 'price_asc' | 'price_desc'; inStockOnly?: boolean;
}) {
  const stores = inventoryStores(context);
  const storeIds = stores.map((entry) => entry.storeId);
  const page = Math.max(1, params.page ?? 1);
  const pageSize = Math.max(1, Math.min(params.pageSize ?? 20, 100));
  const filters: ProductListFilters = { category: params.category, brand: params.brand, featured: params.featured, minPrice: params.minPrice, maxPrice: params.maxPrice };
  const searchQuery = params.q?.trim() || undefined;
  const where = productWhereWithSearch(context, searchQuery, params.productId, filters);
  if (params.productSlug) where.slug = params.productSlug;
  if (params.excludeProductId) where.id = { not: params.excludeProductId };
  if (params.inStockOnly) {
    const stockedIds = storeIds.length ? await prisma.inventoryBalance.findMany({
      where: { bucket: 'AVAILABLE', storeId: { in: storeIds }, quantity: { gt: 0 } },
      select: { stockItemId: true }, distinct: ['stockItemId'], take: 10_000,
    }) : [];
    where.AND = [...(Array.isArray(where.AND) ? where.AND : where.AND ? [where.AND] : []), { stockItems: { some: { isActive: true, id: { in: stockedIds.map((entry) => entry.stockItemId) } } } }];
  }
  const priceSort = params.sort === 'price_asc' || params.sort === 'price_desc';

  const loadStaticProducts = async () => {
    const [products, total] = await Promise.all([
      prisma.product.findMany({
        where,
        orderBy: params.sort === 'newest' ? { createdAt: 'desc' } : { title: 'asc' },
        skip: priceSort ? 0 : (page - 1) * pageSize,
        take: priceSort ? 2000 : pageSize,
        select: {
          id: true,
          title: true,
          slug: true,
          description: true,
          primaryImage: true,
          category: { select: { name: true } },
          brand: { select: { name: true } },
          stockItems: {
            where: { isActive: true },
            orderBy: { title: 'asc' },
            select: {
              id: true,
              sku: true,
              title: true,
              variantLabel: true,
              listPrice: true,
              sellingPrice: true,
              discountPrice: true,
              imageUrl: true,
            },
          },
        },
      }),
      prisma.product.count({ where }),
    ]);
    return {
      items: products.map((product) => ({
        id: product.id,
        title: product.title,
        slug: product.slug,
        description: product.description,
        imageUrl: product.primaryImage,
        category: product.category.name,
        brand: product.brand?.name ?? null,
        variants: product.stockItems.map((item) => ({
          id: item.id,
          sku: item.sku,
          title: item.title,
          variant: item.variantLabel,
          price: String(item.discountPrice ?? item.sellingPrice),
          listPrice: String(item.listPrice),
          imageUrl: item.imageUrl ?? product.primaryImage,
        })),
      })),
      total,
    };
  };

  const cacheParams = {
    q: searchQuery ?? null,
    page,
    pageSize,
    productId: params.productId ?? null,
    productSlug: params.productSlug ?? null,
    excludeProductId: params.excludeProductId ?? null,
    category: params.category ?? null,
    brand: params.brand ?? null,
    featured: params.featured ?? null,
    minPrice: params.minPrice ?? null,
    maxPrice: params.maxPrice ?? null,
    sort: params.sort ?? null,
  } as const;
  // Availability and in-stock filtering are deliberately read live on every
  // request. The shared cache contains only public catalogue fields and counts.
  // Search text is user-controlled and may contain contact data; keep free-form
  // search and in-stock filtered reads on PostgreSQL instead of Redis.
  const cacheable = !params.inStockOnly && !searchQuery;
  const staticResult = cacheable
    ? await cacheAside(
        cacheKeys.publicEcommerceProducts(context.siteId, cacheParams),
        publicProductListCacheSchema,
        loadStaticProducts,
        { ttlSeconds: PUBLIC_PRODUCTS_TTL_SECONDS, jitterRatio: 0.1 },
      )
    : await loadStaticProducts();

  const stockItemIds = [...new Set(staticResult.items.flatMap((product) => product.variants.map((item) => item.id)))];
  const availability = await getAggregatedAvailability(prisma, context, stockItemIds);
  const data = staticResult.items.map((product) => ({
    ...product,
    variants: product.variants.map((item) => {
      const available = availability.get(item.id) ?? 0;
      return { ...item, available, inStock: available > 0 };
    }),
  }));
  const sorted = priceSort ? [...data].sort((left, right) => {
    const leftPrice = Math.min(...left.variants.map((item) => Number(item.price)), Number.POSITIVE_INFINITY);
    const rightPrice = Math.min(...right.variants.map((item) => Number(item.price)), Number.POSITIVE_INFINITY);
    return params.sort === 'price_asc' ? leftPrice - rightPrice : rightPrice - leftPrice;
  }) : data;
  const pageItems = priceSort ? sorted.slice((page - 1) * pageSize, page * pageSize) : sorted;
  return { items: pageItems, page, pageSize, total: staticResult.total, pageCount: Math.ceil(staticResult.total / pageSize) };
}

export async function getPublicEcommerceProduct(context: EcommerceApiContext, identifier: string) {
  const loadProductId = async () => {
    const product = await prisma.product.findFirst({
      where: { AND: [productsForSiteWhere(context), { OR: [{ id: identifier }, { slug: identifier }] }] },
      select: { id: true },
    });
    return product?.id ?? null;
  };
  const productId = isSafeProductLookupIdentifier(identifier)
    ? await cacheAside(
        cacheKeys.publicEcommerceProductLookup(context.siteId, identifier),
        publicProductLookupCacheSchema,
        loadProductId,
        { ttlSeconds: 30, jitterRatio: 0.1 },
      )
    : await loadProductId();
  if (!productId) return null;
  const result = await listPublicEcommerceProducts(context, { productId, page: 1, pageSize: 1 });
  return result.items[0] ?? null;
}

export async function listPublicEcommerceCategories(context: EcommerceApiContext) {
  return cacheAside(
    cacheKeys.publicEcommerceCategories(context.siteId),
    publicCategoryListSchema,
    async () => {
      const categories = await prisma.category.findMany({
        where: { isActive: true, products: { some: productsForSiteWhere(context) } },
        orderBy: { name: 'asc' },
        select: { id: true, name: true, slug: true, parentId: true, _count: { select: { products: { where: productsForSiteWhere(context) } } } },
      });
      return categories.map(({ _count, ...category }) => ({ ...category, productCount: _count.products }));
    },
    { ttlSeconds: PUBLIC_CATALOGUE_TTL_SECONDS, jitterRatio: 0.15, staleWhileRevalidateSeconds: 60 },
  );
}

export async function listPublicEcommerceBrands(context: EcommerceApiContext) {
  return cacheAside(
    cacheKeys.publicEcommerceBrands(context.siteId),
    publicBrandListSchema,
    async () => {
      const brands = await prisma.brand.findMany({
        where: { isActive: true, products: { some: productsForSiteWhere(context) } },
        orderBy: { name: 'asc' },
        select: { id: true, name: true, slug: true, _count: { select: { products: { where: productsForSiteWhere(context) } } } },
      });
      return brands.map(({ _count, ...brand }) => ({ ...brand, productCount: _count.products }));
    },
    { ttlSeconds: PUBLIC_CATALOGUE_TTL_SECONDS, jitterRatio: 0.15, staleWhileRevalidateSeconds: 60 },
  );
}

export async function getPublicEcommerceRelatedProducts(context: EcommerceApiContext, identifier: string, limit = 8) {
  const product = await prisma.product.findFirst({
    where: { AND: [productsForSiteWhere(context), { OR: [{ id: identifier }, { slug: identifier }] }] },
    select: { id: true, category: { select: { slug: true } } },
  });
  if (!product) return [];
  const results = await listPublicEcommerceProducts(context, { category: product.category.slug, excludeProductId: product.id, page: 1, pageSize: Math.max(1, Math.min(limit, 20)) });
  return results.items;
}

export async function getPublicEcommerceSearchSuggestions(context: EcommerceApiContext, query: string) {
  const cleaned = query.trim().slice(0, 100);
  if (cleaned.length < 2) return { query: cleaned, suggestions: [] };
  const products = await listPublicEcommerceProducts(context, { q: cleaned, page: 1, pageSize: 8 });
  return { query: cleaned, suggestions: products.items.map((product) => ({ id: product.id, title: product.title, slug: product.slug, imageUrl: product.imageUrl, price: product.variants.length ? product.variants[0].price : null })) };
}

export async function getPublicEcommerceInventoryBulk(context: EcommerceApiContext, input: { stockItemIds?: string[]; skus?: string[] }) {
  const stockItems = await prisma.stockItem.findMany({
    where: {
      isActive: true,
      ...(input.stockItemIds ? { id: { in: input.stockItemIds } } : { sku: { in: input.skus ?? [] } }),
      product: productWhereWithSearch(context),
    },
    orderBy: { sku: 'asc' },
    select: { id: true, sku: true, title: true, variantLabel: true, product: { select: { title: true } } },
  });
  const availability = await getAggregatedAvailability(prisma, context, stockItems.map((item) => item.id));
  return stockItems.map((item) => {
    const available = availability.get(item.id) ?? 0;
    return { stockItemId: item.id, sku: item.sku, title: item.product.title, variant: item.variantLabel, available, inStock: available > 0 };
  });
}

export async function getPublicEcommerceInventory(context: EcommerceApiContext, input: { stockItemId?: string; sku?: string }) {
  const stockItem = await prisma.stockItem.findFirst({
    where: {
      isActive: true,
      ...(input.stockItemId ? { id: input.stockItemId } : { sku: input.sku }),
      product: productWhereWithSearch(context),
    },
    select: { id: true, sku: true, title: true, variantLabel: true, product: { select: { title: true } } },
  });
  if (!stockItem) throw new NotFoundError('Published catalogue item');
  const available = (await getAggregatedAvailability(prisma, context, [stockItem.id])).get(stockItem.id) ?? 0;
  return {
    stockItemId: stockItem.id,
    sku: stockItem.sku,
    title: stockItem.product.title,
    variant: stockItem.variantLabel,
    available,
    inStock: available > 0,
  };
}

export type EcommerceStoreBinding = EcommerceApiContext['site']['stores'][number];

export function requireSiteConfig(context: EcommerceApiContext) {
  const config = context.site.configuration;
  if (!config) throw new ValidationError('This Ecommerce site has not been configured yet.');
  return config;
}

export function inventoryStores(context: EcommerceApiContext): EcommerceStoreBinding[] {
  return context.site.stores.filter((entry) => entry.store.isActive);
}

export function associatedStoreIds(context: EcommerceApiContext): string[] {
  return inventoryStores(context).map((entry) => entry.storeId);
}

export type AvailabilityDb = Pick<Tx, 'inventoryBalance'>;

export async function getAggregatedAvailability(db: AvailabilityDb, context: EcommerceApiContext, stockItemIds: string[]) {
  const ids = [...new Set(stockItemIds)];
  const stores = associatedStoreIds(context);
  const balances = ids.length && stores.length ? await db.inventoryBalance.findMany({
    where: { stockItemId: { in: ids }, bucket: 'AVAILABLE', storeId: { in: stores } },
    select: { stockItemId: true, storeId: true, bucket: true, quantity: true },
  }) : [];
  return buildAssociatedAvailabilityMap(ids, stores, balances);
}

export function productsForSiteWhere(context: EcommerceApiContext): Prisma.ProductWhereInput {
  const config = requireSiteConfig(context);
  const base: Prisma.ProductWhereInput = { status: 'ACTIVE' };
  if (config.catalogMode === 'SELECTED') {
    base.ecommerceSiteOverrides = { some: { siteId: context.siteId, isPublished: true } };
  } else {
    base.NOT = { ecommerceSiteOverrides: { some: { siteId: context.siteId, isPublished: false } } };
  }
  return base;
}

const publicEcommerceConfigSchema = z.object({
  site: z.object({ name: z.string(), slug: z.string() }).strict(),
  currency: z.string(),
  codEnabled: z.boolean(),
  guestCheckoutEnabled: z.boolean(),
  allowLowStockOrders: z.boolean(),
  orderStoreConfigured: z.boolean(),
  defaultDeliveryCharge: z.string(),
  freeShippingThreshold: z.string().nullable(),
  shippingRules: z.object({
    defaultCharge: z.union([z.string(), z.number()]).optional(),
    districtCharges: z.record(z.string(), z.union([z.string(), z.number()])),
    deliveryChargeTemplates: z.array(z.object({
      name: z.string(),
      priority: z.number(),
      districts: z.array(z.string()),
      deliveryCharge: z.union([z.string(), z.number()]),
    }).strict()).optional(),
    freeShippingThreshold: z.union([z.string(), z.number(), z.null()]).optional(),
  }).strict(),
  catalogMode: z.enum(['ALL_ACTIVE', 'SELECTED']),
}).strict();

export type ProductListFilters = {
  category?: string;
  brand?: string;
  featured?: boolean;
  minPrice?: string;
  maxPrice?: string;
};

const publicProductListCacheSchema = z.object({
  items: z.array(z.object({
    id: z.string(),
    title: z.string(),
    slug: z.string(),
    description: z.string().nullable(),
    imageUrl: z.string().nullable(),
    category: z.string(),
    brand: z.string().nullable(),
    variants: z.array(z.object({
      id: z.string(),
      sku: z.string(),
      title: z.string(),
      variant: z.string().nullable(),
      price: z.string(),
      listPrice: z.string(),
      imageUrl: z.string().nullable(),
    }).strict()),
  }).strict()),
  total: z.number().int().nonnegative(),
}).strict();

const PUBLIC_PRODUCTS_TTL_SECONDS = 30;

export function productWhereWithSearch(context: EcommerceApiContext, query?: string, productId?: string, filters: ProductListFilters = {}): Prisma.ProductWhereInput {
  const where = productsForSiteWhere(context);
  where.stockItems = { some: { isActive: true } };
  if (productId) where.id = productId;
  if (filters.category) where.category = { slug: filters.category };
  if (filters.brand) where.brand = { slug: filters.brand };
  if (filters.featured !== undefined) where.isFeatured = filters.featured;
  if (filters.minPrice !== undefined || filters.maxPrice !== undefined) {
    const range = {
      ...(filters.minPrice !== undefined ? { gte: new Prisma.Decimal(filters.minPrice) } : {}),
      ...(filters.maxPrice !== undefined ? { lte: new Prisma.Decimal(filters.maxPrice) } : {}),
    };
    where.stockItems = { some: { isActive: true, OR: [
      { discountPrice: range },
      { discountPrice: null, sellingPrice: range },
    ] } };
  }
  if (query) {
    where.OR = [
      { title: { contains: query, mode: 'insensitive' } },
      { slug: { contains: query, mode: 'insensitive' } },
      { baseSku: { contains: query, mode: 'insensitive' } },
      { stockItems: { some: { isActive: true, sku: { contains: query, mode: 'insensitive' } } } },
    ];
  }
  return where;
}

const publicProductLookupCacheSchema = z.string().nullable();

function isSafeProductLookupIdentifier(identifier: string): boolean {
  if (identifier.length < 1 || identifier.length > 60 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/i.test(identifier)) return false;
  // Do not retain phone-like identifiers or credentials even as hashed keys.
  const phoneCandidate = identifier.replace(/-/g, '');
  return !/^\d{7,15}$/.test(phoneCandidate) && !/^ec-(?:live|test|feed)-/i.test(identifier);
}

const publicCategoryListSchema = z.array(z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  parentId: z.string().nullable(),
  productCount: z.number().int().nonnegative(),
}).strict());

const publicBrandListSchema = z.array(z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  productCount: z.number().int().nonnegative(),
}).strict());

const PUBLIC_CATALOGUE_TTL_SECONDS = 300;
