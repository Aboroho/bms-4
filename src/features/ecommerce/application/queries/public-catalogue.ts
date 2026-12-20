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
    // Availability is a relational EXISTS over the site's associated active
    // stores: no "up to 10,000 stock item ids" round trip and no giant IN list.
    const inStock: Prisma.ProductWhereInput = storeIds.length === 0
      ? { id: { in: [] } }
      : {
          stockItems: {
            some: {
              isActive: true,
              balances: { some: { storeId: { in: storeIds }, bucket: 'AVAILABLE', quantity: { gt: 0 } } },
            },
          },
        };
    where.AND = [...(Array.isArray(where.AND) ? where.AND : where.AND ? [where.AND] : []), inStock];
  }
  const priceSort = params.sort === 'price_asc' || params.sort === 'price_desc';

  const productSelect = {
    id: true,
    title: true,
    slug: true,
    description: true,
    primaryImage: true,
    category: { select: { name: true } },
    brand: { select: { name: true } },
    stockItems: {
      where: { isActive: true },
      orderBy: { title: 'asc' as const },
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
  } satisfies Prisma.ProductSelect;

  /**
   * Price-sorted pages are ordered in PostgreSQL.
   *
   * The effective per-product price is the minimum COALESCE(discount, selling)
   * across the product's active variants — the exact figure the catalogue has
   * always displayed. Ties keep the previous stable title order (then id as a
   * final deterministic tie-breaker), and pagination happens in SQL instead of
   * loading 2,000 rows to sort them in Node.
   */
  const toCatalogueItem = (product: Prisma.ProductGetPayload<{ select: typeof productSelect }>) => ({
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
  });

  const loadPriceSortedPage = async () => {
    const { ids, total } = await fetchPriceSortedPageIds(context, where, params, page, pageSize);
    if (ids.length === 0) return { items: [], total };
    const products = await prisma.product.findMany({ where: { id: { in: ids } }, select: productSelect });
    const byId = new Map(products.map((product) => [product.id, product]));
    return {
      items: ids.map((id) => byId.get(id)).filter((product): product is NonNullable<typeof product> => Boolean(product)).map(toCatalogueItem),
      total,
    };
  };

  const loadStaticProducts = async () => {
    if (priceSort) return loadPriceSortedPage();
    const [products, total] = await Promise.all([
      prisma.product.findMany({
        where,
        orderBy: params.sort === 'newest' ? { createdAt: 'desc' } : { title: 'asc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        select: productSelect,
      }),
      prisma.product.count({ where }),
    ]);
    return { items: products.map(toCatalogueItem), total };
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
  return { items: data, page, pageSize, total: staticResult.total, pageCount: Math.ceil(staticResult.total / pageSize) };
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

type PriceSortedParams = {
  q?: string;
  productId?: string;
  productSlug?: string;
  excludeProductId?: string;
  category?: string;
  brand?: string;
  featured?: boolean;
  minPrice?: string;
  maxPrice?: string;
  sort?: 'title' | 'newest' | 'price_asc' | 'price_desc';
  inStockOnly?: boolean;
};

function catalogueLikePattern(value: string): string {
  return `%${value.replace(/([\\%_])/g, '\\$1')}%`;
}

/**
 * SQL mirror of `productWhereWithSearch` for the public catalogue.
 *
 * Site isolation (publish overrides and catalog mode) is part of the predicate,
 * exactly as in the Prisma filter used for the total count and the unsorted
 * list. `public-catalogue-price-sort.test.ts` compares both paths over the same
 * fixtures, including site overrides, search, stock and price ranges.
 */
function publicCatalogueSqlPredicate(context: EcommerceApiContext, params: PriceSortedParams): Prisma.Sql {
  const config = requireSiteConfig(context);
  const stores = associatedStoreIds(context);
  const fragments: Prisma.Sql[] = [Prisma.sql`p."status" = ${'ACTIVE'}::"RecordStatus"`];

  if (config.catalogMode === 'SELECTED') {
    fragments.push(Prisma.sql`EXISTS (
      SELECT 1 FROM "EcommerceSiteProduct" ov
      WHERE ov."productId" = p."id" AND ov."siteId" = ${context.siteId} AND ov."isPublished" = true
    )`);
  } else {
    fragments.push(Prisma.sql`NOT EXISTS (
      SELECT 1 FROM "EcommerceSiteProduct" ov
      WHERE ov."productId" = p."id" AND ov."siteId" = ${context.siteId} AND ov."isPublished" = false
    )`);
  }

  fragments.push(Prisma.sql`EXISTS (
    SELECT 1 FROM "StockItem" si WHERE si."productId" = p."id" AND si."isActive" = true
  )`);

  if (params.productId) fragments.push(Prisma.sql`p."id" = ${params.productId}`);
  if (params.productSlug) fragments.push(Prisma.sql`p."slug" = ${params.productSlug}`);
  if (params.excludeProductId) fragments.push(Prisma.sql`p."id" <> ${params.excludeProductId}`);
  if (params.category) {
    fragments.push(Prisma.sql`p."categoryId" IN (SELECT c."id" FROM "Category" c WHERE c."slug" = ${params.category})`);
  }
  if (params.brand) {
    fragments.push(Prisma.sql`p."brandId" IN (SELECT b."id" FROM "Brand" b WHERE b."slug" = ${params.brand})`);
  }
  if (params.featured !== undefined) fragments.push(Prisma.sql`p."isFeatured" = ${params.featured}`);
  if (params.minPrice !== undefined || params.maxPrice !== undefined) {
    const min = params.minPrice === undefined ? Prisma.sql`NULL::numeric` : Prisma.sql`${params.minPrice}::numeric`;
    const max = params.maxPrice === undefined ? Prisma.sql`NULL::numeric` : Prisma.sql`${params.maxPrice}::numeric`;
    fragments.push(Prisma.sql`EXISTS (
      SELECT 1 FROM "StockItem" si
      WHERE si."productId" = p."id" AND si."isActive" = true
        AND (${min} IS NULL OR COALESCE(si."discountPrice", si."sellingPrice") >= ${min})
        AND (${max} IS NULL OR COALESCE(si."discountPrice", si."sellingPrice") <= ${max})
    )`);
  }
  if (params.q) {
    const pattern = catalogueLikePattern(params.q);
    fragments.push(Prisma.sql`(
      p."title" ILIKE ${pattern} ESCAPE '\'
      OR p."slug" ILIKE ${pattern} ESCAPE '\'
      OR p."baseSku" ILIKE ${pattern} ESCAPE '\'
      OR EXISTS (
        SELECT 1 FROM "StockItem" si
        WHERE si."productId" = p."id" AND si."isActive" = true AND si."sku" ILIKE ${pattern} ESCAPE '\'
      )
    )`);
  }
  if (params.inStockOnly) {
    fragments.push(stores.length === 0
      ? Prisma.sql`FALSE`
      : Prisma.sql`EXISTS (
          SELECT 1 FROM "StockItem" si
          JOIN "InventoryBalance" b ON b."stockItemId" = si."id"
          WHERE si."productId" = p."id" AND si."isActive" = true
            AND b."storeId" IN (${Prisma.join(stores)})
            AND b."bucket" = ${'AVAILABLE'}::"InventoryBucket"
            AND b."quantity" > 0
        )`);
  }
  return Prisma.join(fragments, ' AND ');
}

/**
 * Page of product ids ordered by their minimum active-variant price.
 * The aggregate (`MIN(COALESCE(discount, selling))`), ordering and pagination
 * all happen in PostgreSQL; Node never materialises the unsorted catalogue.
 */
async function fetchPriceSortedPageIds(
  context: EcommerceApiContext,
  where: Prisma.ProductWhereInput,
  params: PriceSortedParams,
  page: number,
  pageSize: number,
): Promise<{ ids: string[]; total: number }> {
  const direction = params.sort === 'price_desc' ? Prisma.sql`DESC` : Prisma.sql`ASC`;
  const predicate = publicCatalogueSqlPredicate(context, params);
  const [rows, total] = await Promise.all([
    prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT p."id"
      FROM "Product" p
      JOIN "StockItem" si ON si."productId" = p."id" AND si."isActive" = true
      WHERE ${predicate}
      GROUP BY p."id", p."title"
      ORDER BY MIN(COALESCE(si."discountPrice", si."sellingPrice")) ${direction}, p."title" ASC, p."id" ASC
      LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}
    `),
    prisma.product.count({ where }),
  ]);
  return { ids: rows.map((row) => row.id), total };
}
