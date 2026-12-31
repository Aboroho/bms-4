import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

let ecommerceService: typeof import('@/features/ecommerce/server');
let ecommercePrisma: typeof import('@/lib/db')['prisma'];
const previousCacheEnabled = process.env.CACHE_ENABLED;
const previousDatabaseUrl = process.env.DATABASE_URL;

beforeAll(async () => {
  process.env.DATABASE_URL = 'postgresql://unit:unit@127.0.0.1:5432/bms_unit_test';
  process.env.CACHE_ENABLED = 'false';
  ecommerceService = await import('@/features/ecommerce/server');
  ecommercePrisma = (await import('@/lib/db')).prisma;
});

afterEach(() => vi.restoreAllMocks());
afterAll(() => {
  if (previousCacheEnabled === undefined) delete process.env.CACHE_ENABLED;
  else process.env.CACHE_ENABLED = previousCacheEnabled;
  if (previousDatabaseUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = previousDatabaseUrl;
});

/**
 * One row in the shape the public catalogue selects.
 *
 * The select is the contract: if a field is added there without being published
 * here, the assertions below stop covering it. Keys the storefront must never
 * see (cost, supplier, per-store counts) are deliberately absent.
 */
function catalogueRow(options: { withVariant?: boolean } = {}) {
  return {
    id: 'product-1',
    title: 'Classic Shoe',
    slug: 'classic-shoe',
    shortDescription: 'Everyday leather shoe',
    shortDescriptionHtml: '<p><strong>Everyday leather shoe</strong></p>',
    description: 'Long marketing copy.',
    primaryImage: 'https://cdn/product.jpg',
    isFeatured: true,
    seoTitle: 'Classic Shoe',
    seoDescription: 'A shoe',
    socialTitle: null,
    socialDescription: null,
    socialImage: null,
    images: [{ url: 'https://cdn/1.jpg', alt: 'front', position: 0 }],
    specifications: [{ label: 'Material', value: 'Leather' }],
    tags: [{ label: 'new' }],
    category: { name: 'Shoes', slug: 'shoes' },
    brand: { name: 'Example', slug: 'example' },
    stockItems: options.withVariant === false ? [] : [{
      id: 'stock-1',
      sku: 'SHOE-1',
      title: 'Classic Shoe',
      variantLabel: 'Black / 40',
      listPrice: '40.00',
      sellingPrice: '35.00',
      discountPrice: '30.00',
      imageUrl: 'https://cdn/black.jpg',
      variant: {
        id: 'variant-1',
        label: 'Black / 40',
        imageUrl: null,
        attributes: [{
          attributeId: 'attr-colour',
          attributeValueId: 'val-black',
          attributeValue: { value: 'Black', attribute: { name: 'Colour', slug: 'colour' } },
        }],
      },
    }],
  };
}

describe('public Ecommerce product catalogue cache policy', () => {
  it('keeps phone-like and credential-shaped lookups plus free-form searches out of Redis', async () => {
    const previousCacheEnabled = process.env.CACHE_ENABLED;
    const previousRedisUrl = process.env.REDIS_URL;
    process.env.CACHE_ENABLED = 'true';
    process.env.REDIS_URL = '';
    const cache = await import('@/lib/cache');
    const before = cache.getCacheMetrics();
    const context = {
      siteId: 'public-site', isTest: false, scopes: new Set(['read']),
      site: {
        id: 'public-site', name: 'Public shop', slug: 'public-shop', publicBaseUrl: null, isActive: true,
        configuration: {
          orderStoreId: null, allowLowStockOrders: true, currency: 'BDT', codEnabled: true,
          guestCheckoutEnabled: true,
          catalogMode: 'ALL_ACTIVE', metaFeedEnabled: false,
          metaFeedTitle: null, metaFeedDescription: null, trackingWebhookUrl: null, trackingWebhookSecret: null,
        },
        stores: [],
      },
    } as never;
    vi.spyOn(ecommercePrisma.product, 'findFirst')
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 'product-1' } as never);
    vi.spyOn(ecommercePrisma.product, 'findMany')
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([catalogueRow({ withVariant: false })] as never);
    vi.spyOn(ecommercePrisma.product, 'count').mockResolvedValueOnce(0).mockResolvedValueOnce(1);
    // Media mapping reads media settings through `getSettings` since the
    // public-media visibility work; this unit test must stay hermetic (its
    // DATABASE_URL deliberately points nowhere), so the settings read is
    // mocked to defaults.
    vi.spyOn(ecommercePrisma.appSetting, 'findMany').mockResolvedValue([] as never);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    try {
      await expect(ecommerceService.getPublicEcommerceProduct(context, '01712345678')).resolves.toBeNull();
      await ecommerceService.listPublicEcommerceProducts(context, { q: '01712345678', page: 1, pageSize: 20 });
      await expect(ecommerceService.getPublicEcommerceProduct(context, `ec_live_${'A'.repeat(43)}`)).resolves.toBeNull();
      expect(cache.getCacheMetrics()).toEqual(before);
      await expect(ecommerceService.getPublicEcommerceProduct(context, 'classic-shoe')).resolves.toMatchObject({
        id: 'product-1', slug: 'classic-shoe',
      });
      expect(cache.getCacheMetrics().bypasses).toBe(before.bypasses + 2);
      expect(warn).toHaveBeenCalledOnce();
      expect(JSON.stringify(warn.mock.calls)).not.toContain('classic-shoe');
      expect(JSON.stringify(warn.mock.calls)).not.toContain('01712345678');
    } finally {
      if (previousCacheEnabled === undefined) delete process.env.CACHE_ENABLED;
      else process.env.CACHE_ENABLED = previousCacheEnabled;
      if (previousRedisUrl === undefined) delete process.env.REDIS_URL;
      else process.env.REDIS_URL = previousRedisUrl;
    }
  });

  it('keeps inventory availability live while loading public product fields', async () => {
    const context = {
      siteId: 'public-site',
      isTest: false,
      scopes: new Set(['read']),
      site: {
        id: 'public-site', name: 'Public shop', slug: 'public-shop', publicBaseUrl: null, isActive: true,
        configuration: {
          orderStoreId: null, allowLowStockOrders: true, currency: 'BDT', codEnabled: true,
          guestCheckoutEnabled: true,
          catalogMode: 'ALL_ACTIVE', metaFeedEnabled: false,
          metaFeedTitle: null, metaFeedDescription: null, trackingWebhookUrl: null, trackingWebhookSecret: null,
        },
        stores: [{
          siteId: 'public-site', storeId: 'store-1',
          store: { id: 'store-1', name: 'Main', code: 'MAIN', type: 'STORE', isActive: true },
        }],
      },
    } as never;
    const productFind = vi.spyOn(ecommercePrisma.product, 'findMany').mockResolvedValue([catalogueRow()] as never);
    vi.spyOn(ecommercePrisma.product, 'count').mockResolvedValue(1);
    vi.spyOn(ecommercePrisma.appSetting, 'findMany').mockResolvedValue([] as never);
    const balanceFind = vi.spyOn(ecommercePrisma.inventoryBalance, 'findMany').mockResolvedValue([{
      id: 'balance-1', stockItemId: 'stock-1', storeId: 'store-1', bucket: 'AVAILABLE', quantity: 3,
    }] as never);

    const result = await ecommerceService.listPublicEcommerceProducts(context, { page: 1, pageSize: 20 });

    expect(result.items[0]).toMatchObject({
      id: 'product-1',
      title: 'Classic Shoe',
      slug: 'classic-shoe',
      // A storefront gets both texts and both slug forms explicitly, so it never
      // has to guess which description or which identifier to render.
      shortDescription: 'Everyday leather shoe',
      shortDescriptionHtml: '<p><strong>Everyday leather shoe</strong></p>',
      description: 'Long marketing copy.',
      longDescription: 'Long marketing copy.',
      imageUrl: 'https://cdn/product.jpg',
      images: [{ url: 'https://cdn/1.jpg', alt: 'front', position: 0 }],
      category: 'Shoes',
      categorySlug: 'shoes',
      brand: 'Example',
      brandSlug: 'example',
      featured: true,
      seo: { title: 'Classic Shoe', description: 'A shoe' },
      social: { title: null, description: null, image: null },
      specifications: [{ label: 'Material', value: 'Leather' }],
      tags: ['new'],
      variants: [{
        id: 'stock-1',
        sku: 'SHOE-1',
        title: 'Classic Shoe',
        variant: 'Black / 40',
        // The discounted price is what the customer pays; the rest is the
        // was/now pair the storefront renders, already resolved.
        price: '30.00',
        listPrice: '40.00',
        sellingPrice: '35.00',
        discountPrice: '30.00',
        onSale: true,
        imageUrl: 'https://cdn/black.jpg',
        available: 3,
        inStock: true,
        attributes: [{
          attributeId: 'attr-colour',
          attribute: 'Colour',
          attributeSlug: 'colour',
          valueId: 'val-black',
          value: 'Black',
        }],
      }],
    });
    // Nothing internal may travel with a public product.
    const published = JSON.stringify(result);
    for (const forbidden of ['currentCost', 'cost', 'supplier', 'lowStockThreshold', 'reorderLevel']) {
      expect(published).not.toContain(forbidden);
    }
    expect(productFind).toHaveBeenCalledOnce();
    expect(balanceFind).toHaveBeenCalledWith(expect.objectContaining({ where: {
      stockItemId: { in: ['stock-1'] }, bucket: 'AVAILABLE', storeId: { in: ['store-1'] },
    } }));
  });
});
