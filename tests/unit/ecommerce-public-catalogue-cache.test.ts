import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

let ecommerceService: typeof import('@/features/ecommerce/service');
let ecommercePrisma: typeof import('@/lib/db')['prisma'];
const previousCacheEnabled = process.env.CACHE_ENABLED;
const previousDatabaseUrl = process.env.DATABASE_URL;

beforeAll(async () => {
  process.env.DATABASE_URL = 'postgresql://unit:unit@127.0.0.1:5432/bms_unit_test';
  process.env.CACHE_ENABLED = 'false';
  ecommerceService = await import('@/features/ecommerce/service');
  ecommercePrisma = (await import('@/lib/db')).prisma;
});

afterEach(() => vi.restoreAllMocks());
afterAll(() => {
  if (previousCacheEnabled === undefined) delete process.env.CACHE_ENABLED;
  else process.env.CACHE_ENABLED = previousCacheEnabled;
  if (previousDatabaseUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = previousDatabaseUrl;
});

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
          guestCheckoutEnabled: true, defaultDeliveryCharge: '0.00', freeShippingThreshold: null,
          shippingRules: { districtCharges: {} }, catalogMode: 'ALL_ACTIVE', metaFeedEnabled: false,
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
      .mockResolvedValueOnce([{
        id: 'product-1', title: 'Classic Shoe', slug: 'classic-shoe', description: null, primaryImage: null,
        category: { name: 'Shoes' }, brand: null, stockItems: [],
      }] as never);
    vi.spyOn(ecommercePrisma.product, 'count').mockResolvedValueOnce(0).mockResolvedValueOnce(1);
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
          guestCheckoutEnabled: true, defaultDeliveryCharge: '0.00', freeShippingThreshold: null,
          shippingRules: { districtCharges: {} }, catalogMode: 'ALL_ACTIVE', metaFeedEnabled: false,
          metaFeedTitle: null, metaFeedDescription: null, trackingWebhookUrl: null, trackingWebhookSecret: null,
        },
        stores: [{
          siteId: 'public-site', storeId: 'store-1',
          store: { id: 'store-1', name: 'Main', code: 'MAIN', type: 'STORE', isActive: true },
        }],
      },
    } as never;
    const productFind = vi.spyOn(ecommercePrisma.product, 'findMany').mockResolvedValue([{
      id: 'product-1', title: 'Classic Shoe', slug: 'classic-shoe', description: null, primaryImage: null,
      category: { name: 'Shoes' }, brand: { name: 'Example' },
      stockItems: [{
        id: 'stock-1', sku: 'SHOE-1', title: 'Classic Shoe', variantLabel: null,
        listPrice: '40.00', sellingPrice: '35.00', discountPrice: null, imageUrl: null,
      }],
    }] as never);
    vi.spyOn(ecommercePrisma.product, 'count').mockResolvedValue(1);
    const balanceFind = vi.spyOn(ecommercePrisma.inventoryBalance, 'findMany').mockResolvedValue([{
      id: 'balance-1', stockItemId: 'stock-1', storeId: 'store-1', bucket: 'AVAILABLE', quantity: 3,
    }] as never);

    const result = await ecommerceService.listPublicEcommerceProducts(context, { page: 1, pageSize: 20 });

    expect(result.items[0]).toMatchObject({
      id: 'product-1',
      title: 'Classic Shoe',
      category: 'Shoes',
      brand: 'Example',
      variants: [{ id: 'stock-1', price: '35.00', available: 3, inStock: true }],
    });
    expect(productFind).toHaveBeenCalledOnce();
    expect(balanceFind).toHaveBeenCalledWith(expect.objectContaining({ where: {
      stockItemId: { in: ['stock-1'] }, bucket: 'AVAILABLE', storeId: { in: ['store-1'] },
    } }));
  });
});
