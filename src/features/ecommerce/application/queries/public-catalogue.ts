import 'server-only';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma, type Tx } from '@/lib/db';
import { cacheAside, cacheKeys } from '@/lib/cache';
import { NotFoundError, ValidationError } from '@/lib/errors';
import { buildAssociatedAvailabilityMap, findConfiguredOrderStore } from '@/features/ecommerce/domain/policies/store.policy';
import { type EcommerceApiContext } from '@/features/ecommerce/infrastructure/credentials';
import { resolveEffectiveSizeGuide } from '@/features/catalogue/domain/size-guide';
import {
  collectCatalogueMediaUrls,
  resolvePublicMediaUrls,
  rewriteManagedImagesInHtml,
} from '@/features/media/application/public-media';

export async function getPublicEcommerceConfig(context: EcommerceApiContext) {
  return cacheAside(
    cacheKeys.publicEcommerceConfig(context.siteId),
    publicEcommerceConfigSchema,
    async () => {
      const config = requireSiteConfig(context);
      return {
        site: {
          name: context.site.name,
          slug: context.site.slug,
          logoUrl: context.site.logoUrl ?? null,
          contactEmail: context.site.contactEmail ?? null,
          contactPhone: context.site.contactPhone ?? null,
        },
        seo: { title: context.site.seoTitle ?? null, description: context.site.seoDescription ?? null },
        currency: config.currency,
        codEnabled: config.codEnabled,
        guestCheckoutEnabled: config.guestCheckoutEnabled,
        allowLowStockOrders: config.allowLowStockOrders,
        preorderMessage: config.preorderMessage,
        orderStoreConfigured: Boolean(findConfiguredOrderStore(config.orderStoreId, inventoryStores(context))),
        /// Delivery charges are owned by the connected store, not by this site.
        deliveryChargeSource: 'STORE' as const,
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

  /*
   * The public product contract.
   *
   * Everything here is safe to publish and nothing else may be added without
   * checking that rule: no cost, no supplier, no certificate or other internal
   * balance, no stock counts per store. Prices are the *effective* ones the
   * stock-item projections already carry, and a variant's image is the resolved
   * variant -> attribute -> product image, so a storefront never has to
   * re-implement the inheritance rules.
   */
  const productSelect = {
    id: true,
    title: true,
    slug: true,
    shortDescription: true,
    shortDescriptionHtml: true,
    description: true,
    descriptionHtml: true,
    primaryImage: true,
    isFeatured: true,
    productLengthMm: true,
    productWidthMm: true,
    productHeightMm: true,
    capacityMl: true,
    strapDropMm: true,
    countryOfOrigin: true,
    warrantyMonths: true,
    warrantyDetails: true,
    sizeGuideOverride: true,
    categoryAttributes: {
      orderBy: { categoryAttribute: { position: 'asc' as const } },
      where: { categoryAttribute: { isActive: true } },
      select: { value: true, categoryAttribute: { select: { name: true, isFilterable: true } } },
    },
    seoTitle: true,
    seoDescription: true,
    socialTitle: true,
    socialDescription: true,
    socialImage: true,
    images: { orderBy: { position: 'asc' as const }, select: { url: true, alt: true, position: true } },
    specifications: { orderBy: { position: 'asc' as const }, select: { label: true, value: true } },
    tags: { select: { label: true } },
    category: { select: { name: true, slug: true, sizeGuide: { select: { title: true, notes: true, chart: true } } } },
    brand: { select: { name: true, slug: true } },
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
        variant: {
          select: {
            id: true,
            label: true,
            imageUrl: true,
            attributes: {
              orderBy: [
                { attributeValue: { attribute: { position: 'asc' as const } } },
                { attributeId: 'asc' as const },
              ],
              select: {
                attributeId: true,
                attributeValueId: true,
                attributeValue: {
                  select: { value: true, attribute: { select: { name: true, slug: true } } },
                },
              },
            },
          },
        },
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
  /**
   * Public media URL resolution runs once per PAGE in `mapCatalogueItems`
   * below (one batched assets+aliases lookup for every stored image value,
   * never per product). `toCatalogueItem` consumes the pre-built map: for a
   * managed PUBLIC image it emits the stable anonymous public URL; managed
   * PRIVATE/unresolved images emit null (their authenticated URLs never
   * reach public responses); external https images pass through unchanged.
   */
  const resolveCatalogueValue = (map: Map<string, string | null>, value: string | null | undefined): string | null => {
    if (value === null || value === undefined) return null;
    const resolved = map.get(value);
    return resolved === undefined ? value : resolved;
  };

  const toCatalogueItem = (
    product: Prisma.ProductGetPayload<{ select: typeof productSelect }>,
    mediaMap: Map<string, string | null>,
  ) => ({
    id: product.id,
    title: product.title,
    slug: product.slug,
    // `description` stays the long text for existing callers; `shortDescription`
    // is the new summary and `longDescription` makes the pair explicit.
    // `shortDescription` remains plain text (cards, search results and older
    // integrations keep working unchanged); `shortDescriptionHtml` carries the
    // server-rendered, allowlist-sanitized rich short description for product
    // detail pages. Both are additive and backward compatible.
    shortDescription: product.shortDescription ?? null,
    shortDescriptionHtml: rewriteManagedImagesInHtml(product.shortDescriptionHtml, mediaMap),
    description: product.description,
    longDescription: product.description ?? null,
    // Server-rendered, allowlist-sanitized HTML for the rich description.
    // Storefronts render ONLY this (or fall back to the plain description) —
    // never unsanitized content. Generated by the catalogue domain pipeline.
    descriptionHtml: rewriteManagedImagesInHtml(product.descriptionHtml, mediaMap),
    imageUrl: resolveCatalogueValue(mediaMap, product.primaryImage),
    // Customer-facing dimensions — distinct from the shipping package dims.
    productDimensions: {
      lengthMm: product.productLengthMm ?? null,
      widthMm: product.productWidthMm ?? null,
      heightMm: product.productHeightMm ?? null,
      capacityMl: product.capacityMl ?? null,
      strapDropMm: product.strapDropMm ?? null,
    },
    countryOfOrigin: product.countryOfOrigin ?? null,
    warranty:
      product.warrantyMonths != null || product.warrantyDetails
        ? { months: product.warrantyMonths ?? null, details: product.warrantyDetails ?? null }
        : null,
    // Informational size chart: product override, else the category guide.
    sizeGuide: resolveEffectiveSizeGuide({
      productOverride: product.sizeGuideOverride ?? null,
      categoryGuide: product.category.sizeGuide
        ? { ...product.category.sizeGuide, categoryName: product.category.name }
        : null,
    }),
    // Structured category-specific product attributes (Material, Closure, ...).
    productAttributes: (product.categoryAttributes ?? []).map((entry) => ({
      name: entry.categoryAttribute.name,
      value: entry.value,
      isFilterable: entry.categoryAttribute.isFilterable,
    })),
    // Gallery entries keep the API's non-nullable url contract: a managed
    // image that is not publicly publishable is dropped from the public
    // gallery (relative order preserved) instead of emitted with a private
    // or null URL. External images and public assets always come through.
    images: (product.images ?? [])
      .map((image) => ({
        url: resolveCatalogueValue(mediaMap, image.url),
        alt: image.alt ?? null,
        position: image.position,
      }))
      .filter((image): image is { url: string; alt: string | null; position: number } => image.url !== null),
    category: product.category.name,
    categorySlug: product.category.slug ?? null,
    brand: product.brand?.name ?? null,
    brandSlug: product.brand?.slug ?? null,
    featured: product.isFeatured ?? false,
    seo: { title: product.seoTitle ?? null, description: product.seoDescription ?? null },
    social: {
      title: product.socialTitle ?? null,
      description: product.socialDescription ?? null,
      image: resolveCatalogueValue(mediaMap, product.socialImage),
    },
    specifications: (product.specifications ?? []).map((specification) => ({ label: specification.label, value: specification.value })),
    tags: (product.tags ?? []).map((tag) => tag.label),
    variants: product.stockItems.map((item) => {
      const payPrice = String(item.discountPrice ?? item.sellingPrice);
      return {
        id: item.id,
        sku: item.sku,
        title: item.title,
        variant: item.variantLabel,
        // `price` is what the customer pays; the other three let a storefront
        // show "was / now" without recomputing inheritance.
        price: payPrice,
        listPrice: String(item.listPrice),
        sellingPrice: String(item.sellingPrice),
        discountPrice: item.discountPrice === null ? null : String(item.discountPrice),
        onSale: item.discountPrice !== null && Number(item.discountPrice) < Number(item.sellingPrice),
        imageUrl: resolveCatalogueValue(mediaMap, item.imageUrl ?? product.primaryImage),
        attributes: (item.variant?.attributes ?? []).map((attribute) => ({
          attributeId: attribute.attributeId,
          attribute: attribute.attributeValue.attribute.name,
          attributeSlug: attribute.attributeValue.attribute.slug,
          valueId: attribute.attributeValueId,
          value: attribute.attributeValue.value,
        })),
      };
    }),
  });

  const mapCatalogueItems = async (
    products: Array<Prisma.ProductGetPayload<{ select: typeof productSelect }>>,
  ): Promise<Array<ReturnType<typeof toCatalogueItem>>> => {
    const mediaMap = await resolvePublicMediaUrls(
      products.flatMap((product) => collectCatalogueMediaUrls(product)),
    );
    return products.map((product) => toCatalogueItem(product, mediaMap));
  };

  const loadPriceSortedPage = async () => {
    const { ids, total } = await fetchPriceSortedPageIds(context, where, params, page, pageSize);
    if (ids.length === 0) return { items: [], total };
    const products = await prisma.product.findMany({ where: { id: { in: ids } }, select: productSelect });
    const byId = new Map(products.map((product) => [product.id, product]));
    const ordered = ids
      .map((id) => byId.get(id))
      .filter((product): product is NonNullable<typeof product> => Boolean(product));
    return { items: await mapCatalogueItems(ordered), total };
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
    return { items: await mapCatalogueItems(products), total };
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
  deliveryChargeSource: z.literal('STORE'),
  catalogMode: z.enum(['ALL_ACTIVE', 'SELECTED']),
}).strict();

export type ProductListFilters = {
  category?: string;
  brand?: string;
  featured?: boolean;
  minPrice?: string;
  maxPrice?: string;
};

/**
 * Cache payload shape for the public product list.
 *
 * It is `.strict()` on purpose: anything a command adds to `toCatalogueItem` must
 * be declared here, or the cache write fails loudly instead of silently storing
 * a payload the storefront cannot rely on. Only publishable fields exist in this
 * schema — a cost or supplier field can never leak through the cache.
 */
const publicProductListCacheSchema = z.object({
  items: z.array(z.object({
    id: z.string(),
    title: z.string(),
    slug: z.string(),
    shortDescription: z.string().nullable(),
    shortDescriptionHtml: z.string().nullable().optional(),
    description: z.string().nullable(),
    longDescription: z.string().nullable(),
    descriptionHtml: z.string().nullable(),
    imageUrl: z.string().nullable(),
    productDimensions: z.object({
      lengthMm: z.number().int().nullable(),
      widthMm: z.number().int().nullable(),
      heightMm: z.number().int().nullable(),
      capacityMl: z.number().int().nullable(),
      strapDropMm: z.number().int().nullable(),
    }).strict(),
    countryOfOrigin: z.string().nullable(),
    warranty: z.object({ months: z.number().int().nullable(), details: z.string().nullable() }).strict().nullable(),
    sizeGuide: z.object({
      source: z.enum(['PRODUCT', 'CATEGORY']),
      title: z.string().nullable(),
      notes: z.string().nullable(),
      chart: z.object({ columns: z.array(z.string()), rows: z.array(z.array(z.string())) }).strict(),
      categoryName: z.string().optional(),
    }).strict().nullable(),
    productAttributes: z.array(z.object({ name: z.string(), value: z.string(), isFilterable: z.boolean() }).strict()),
    images: z.array(z.object({ url: z.string(), alt: z.string().nullable(), position: z.number().int() }).strict()),
    category: z.string(),
    categorySlug: z.string().nullable(),
    brand: z.string().nullable(),
    brandSlug: z.string().nullable(),
    featured: z.boolean(),
    seo: z.object({ title: z.string().nullable(), description: z.string().nullable() }).strict(),
    social: z.object({ title: z.string().nullable(), description: z.string().nullable(), image: z.string().nullable() }).strict(),
    specifications: z.array(z.object({ label: z.string(), value: z.string() }).strict()),
    tags: z.array(z.string()),
    variants: z.array(z.object({
      id: z.string(),
      sku: z.string(),
      title: z.string(),
      variant: z.string().nullable(),
      price: z.string(),
      listPrice: z.string(),
      sellingPrice: z.string(),
      discountPrice: z.string().nullable(),
      onSale: z.boolean(),
      imageUrl: z.string().nullable(),
      attributes: z.array(z.object({
        attributeId: z.string(),
        attribute: z.string(),
        attributeSlug: z.string(),
        valueId: z.string(),
        value: z.string(),
      }).strict()),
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
