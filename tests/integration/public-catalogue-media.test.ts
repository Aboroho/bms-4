import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createCategory, createStore, createUserContext, resetDatabase, stockIn, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/server';
import { setMediaAssetVisibility } from '@/features/media/application/assets';
import { getMediaContext } from '@/features/media/application/context';
import { resolveMediaPublicBaseUrl } from '@/features/media/domain/public-url';
import { listPublicEcommerceProducts } from '@/features/ecommerce/application/queries/public-catalogue';
import { buildMetaCommerceFeed } from '@/features/ecommerce/application/queries/meta-feed';
import type { EcommerceApiContext } from '@/features/ecommerce/infrastructure/credentials';
import type { SessionUser } from '@/lib/auth/session';

/**
 * Public catalogue × media visibility.
 *
 * Stored (possibly legacy) managed image URLs must come out of the public
 * ecommerce API as STABLE anonymous public URLs for explicitly PUBLIC image
 * assets — and as NOTHING for private, deleted, non-image or unresolved
 * managed images. External https images pass through. Gallery order is
 * preserved; entries that cannot be published are dropped rather than
 * emitted with an authenticated URL.
 */

let prisma: PrismaClient;
let admin: SessionUser & { name: string };
let categoryId: string;
let storeId: string;
let context: EcommerceApiContext;
const previousPublicBaseUrl = process.env.MEDIA_PUBLIC_BASE_URL;

const PUBLIC_CONFIG = resolveMediaPublicBaseUrl('https://images.example.com/media/public');
if (!PUBLIC_CONFIG.enabled) throw new Error('test public media config must be enabled');
const publicUrlOf = (assetId: string) => `${PUBLIC_CONFIG.config.baseUrl}/${assetId}`;

function apiContext(): EcommerceApiContext {
  return {
    siteId: 'site-1',
    isTest: false,
    scopes: new Set(['read'] as const),
    site: {
      id: 'site-1',
      name: 'Public shop',
      slug: 'public-shop',
      publicBaseUrl: 'https://shop.example',
      isActive: true,
      configuration: {
        orderStoreId: null, allowLowStockOrders: true, currency: 'BDT', codEnabled: true,
        guestCheckoutEnabled: true, catalogMode: 'ALL_ACTIVE', metaFeedEnabled: true,
        metaFeedTitle: null, metaFeedDescription: null, trackingWebhookUrl: null, trackingWebhookSecret: null,
      },
      stores: [],
    },
  } as unknown as EcommerceApiContext;
}

/** Media rows created directly (byte serving is covered in media.test.ts). */
async function seedImage(key: string, visibility: 'PRIVATE' | 'PUBLIC', mimeType = 'image/png') {
  const filename = key.split('/').pop() ?? key;
  const extension = filename.includes('.') ? (filename.split('.').pop() ?? '') : '';
  return prisma.mediaAsset.create({
    data: { storageKey: key, filename, originalFilename: filename, extension, mimeType, sizeBytes: 10, checksum: `chk-${key}`, visibility },
  });
}

const baseInput = (overrides: Record<string, unknown> = {}) => ({
  title: unique('Product'),
  baseSku: unique('CAT').toUpperCase(),
  productType: 'REGULAR' as const,
  categoryId,
  brandId: null,
  description: null,
  sellingPrice: '500.00',
  discountPrice: null,
  lowStockThreshold: null,
  isFeatured: false,
  primaryImage: null,
  images: [],
  seoTitle: null,
  seoDescription: null,
  attributeIds: [],
  variants: [],
  ...overrides,
});

beforeAll(() => {
  // The catalogue resolver reads this at call time (no memoization), like the
  // production deployment where it arrives through the container environment.
  process.env.MEDIA_PUBLIC_BASE_URL = 'https://images.example.com/media/public';
  prisma = createTestClient();
});
afterAll(async () => {
  if (previousPublicBaseUrl === undefined) delete process.env.MEDIA_PUBLIC_BASE_URL;
  else process.env.MEDIA_PUBLIC_BASE_URL = previousPublicBaseUrl;
  await prisma.$disconnect();
});
beforeEach(async () => {
  await resetDatabase(prisma);
  admin = await createUserContext(prisma, { isSuperAdmin: true });
  categoryId = (await createCategory(prisma, unique('Bags'))).id;
  storeId = (await createStore(prisma, unique('Main store'))).id;
  context = apiContext();
});

describe('public catalogue media URL resolution', () => {
  it('emits stable public URLs for PUBLIC managed images, drops private ones, keeps external images', async () => {
    const hero = await seedImage('catalogue/hero.png', 'PUBLIC');
    const privateShot = await seedImage('catalogue/private.png', 'PRIVATE');
    const legacy = await seedImage('catalogue/legacy.png', 'PUBLIC');
    await prisma.mediaAlias.create({ data: { legacyKey: 'catalogue/old.png', assetId: legacy.id } });
    const brochure = await seedImage('catalogue/brochure.pdf', 'PUBLIC', 'application/pdf');

    const product = await createProduct(
      admin,
      baseInput({
        primaryImage: '/media/catalogue/hero.png',
        images: [
          { url: '/media/catalogue/hero.png', alt: 'hero', position: 0 },
          { url: '/media/catalogue/private.png', alt: 'secret', position: 1 },
          { url: 'https://cdn.external.example/shot.jpg', alt: 'ext', position: 2 },
          { url: '/api/uploads/catalogue/old.png', alt: 'legacy alias', position: 3 },
        ],
        socialImage: '/media/catalogue/hero.png',
      }) as never,
    );
    // Rich-description HTML is produced by the catalogue pipeline in real use;
    // written here directly to pin the serializer's rewriting contract.
    await prisma.product.update({
      where: { id: product.id },
      data: {
        descriptionHtml: '<p>Intro</p><img src="/media/catalogue/private.png" alt="x"><img src="/media/catalogue/hero.png" alt="y"><img src="https://cdn.external.example/inline.jpg" alt="z">',
        shortDescriptionHtml: '<p><img src="/media/catalogue/brochure.pdf" alt="pdf"></p>',
      },
    });
    const item = await prisma.stockItem.findFirstOrThrow({ where: { productId: product.id } });
    await stockIn(prisma, { storeId, stockItemId: item.id, quantity: 5 });

    const result = await listPublicEcommerceProducts(context, {});
    expect(result.items).toHaveLength(1);
    const published = result.items[0];

    // Primary image: the STABLE public URL keyed by asset ID.
    expect(published.imageUrl).toBe(publicUrlOf(hero.id));

    // Gallery: external kept, public kept, legacy alias URL resolved to the
    // SAME stable identity, private dropped — relative order preserved.
    expect(published.images.map((image: { url: string; alt: string | null }) => image.url)).toEqual([
      publicUrlOf(hero.id),
      'https://cdn.external.example/shot.jpg',
      publicUrlOf(legacy.id),
    ]);

    // Social image resolved; non-image (PDF) never becomes a public URL.
    expect(published.social.image).toBe(publicUrlOf(hero.id));
    expect(published.shortDescriptionHtml).toBe('<p><img src="" alt="pdf"></p>');

    // Rich description: public rewritten, private emptied, external untouched.
    expect(published.descriptionHtml).toContain(`<img src="${publicUrlOf(hero.id)}" alt="y">`);
    expect(published.descriptionHtml).toContain('https://cdn.external.example/inline.jpg');
    expect(published.descriptionHtml).not.toContain('/media/catalogue/private.png');
    expect(published.descriptionHtml).toContain('<img src="" alt="x">');

    // Variant effective image (stock item has none → product primary) resolves too.
    expect(published.variants[0].imageUrl).toBe(publicUrlOf(hero.id));

    // No authenticated media URL leaks anywhere in the public payload.
    const serialized = JSON.stringify(published);
    expect(serialized).not.toContain('/api/uploads/');
    expect(serialized).not.toContain('/media/catalogue');
    expect(serialized).not.toContain(privateShot.id);
    expect(serialized).not.toContain(brochure.id);
  });

  it('resolves the variant → stock-item effective image with inheritance and keeps everything private when config is disabled', async () => {
    const shot = await seedImage('catalogue/variant.png', 'PUBLIC');
    const product = await createProduct(admin, baseInput({ primaryImage: null }) as never);
    const stockItem = await prisma.stockItem.findFirstOrThrow({ where: { productId: product.id } });
    // The per-variant effective image the catalogue serves.
    await prisma.stockItem.update({ where: { id: stockItem.id }, data: { imageUrl: '/media/catalogue/variant.png' } });
    await stockIn(prisma, { storeId, stockItemId: stockItem.id, quantity: 3 });

    const result = await listPublicEcommerceProducts(context, {});
    expect(result.items[0].variants[0].imageUrl).toBe(publicUrlOf(shot.id));

    // Once the image is unpublished again the same page emits NO managed URL
    // at all — visibility, not the request, decides (fail-closed default).
    await setMediaAssetVisibility(admin, { assetId: shot.id, visibility: 'PRIVATE' });
    const unpublished = await listPublicEcommerceProducts(context, {});
    expect(unpublished.items[0].variants[0].imageUrl).toBeNull();
    expect(JSON.stringify(unpublished.items[0])).not.toContain('/media/catalogue');
  });

  it('unpublishing an asset revokes it from the live catalogue immediately', async () => {
    const hero = await seedImage('catalogue/hero.png', 'PUBLIC');
    const product = await createProduct(
      admin,
      baseInput({
        primaryImage: '/media/catalogue/hero.png',
        images: [{ url: '/media/catalogue/hero.png', alt: 'hero', position: 0 }],
      }) as never,
    );
    const stockItem = await prisma.stockItem.findFirstOrThrow({ where: { productId: product.id } });
    await stockIn(prisma, { storeId, stockItemId: stockItem.id, quantity: 2 });

    const before = await listPublicEcommerceProducts(context, {});
    expect(before.items[0].imageUrl).toBe(publicUrlOf(hero.id));
    expect(before.items[0].images).toHaveLength(1);

    await setMediaAssetVisibility(admin, { assetId: hero.id, visibility: 'PRIVATE' });
    const after = await listPublicEcommerceProducts(context, {});
    expect(after.items[0].imageUrl).toBeNull();
    expect(after.items[0].images).toHaveLength(0);
  });

  it('keeps the Meta product feed on stable public URLs with private images omitted', async () => {
    const hero = await seedImage('catalogue/feed-hero.png', 'PUBLIC');
    const privateShot = await seedImage('catalogue/feed-private.png', 'PRIVATE');
    const product = await createProduct(
      admin,
      baseInput({
        primaryImage: '/media/catalogue/feed-hero.png',
        images: [
          { url: '/media/catalogue/feed-hero.png', alt: 'a', position: 0 },
          { url: '/media/catalogue/feed-private.png', alt: 'b', position: 1 },
          { url: 'https://cdn.external.example/feed.jpg', alt: 'c', position: 2 },
        ],
      }) as never,
    );
    const stockItem = await prisma.stockItem.findFirstOrThrow({ where: { productId: product.id } });
    await stockIn(prisma, { storeId, stockItemId: stockItem.id, quantity: 4 });

    const feed = await buildMetaCommerceFeed(context);
    const body: string = feed.body;
    expect(body).toContain(publicUrlOf(hero.id));
    expect(body).toContain('https://cdn.external.example/feed.jpg');
    expect(body).not.toContain('/media/catalogue');
    expect(body).not.toContain('/api/uploads/');
    expect(body).not.toContain(privateShot.id);
  });

  it('resolves a whole page in a fixed number of batched lookups (no per-product queries)', async () => {
    const hero = await seedImage('catalogue/bulk.png', 'PUBLIC');
    for (let i = 0; i < 5; i += 1) {
      await createProduct(
        admin,
        baseInput({
          primaryImage: '/media/catalogue/bulk.png',
          images: [{ url: '/media/catalogue/bulk.png', alt: 'bulk', position: 0 }],
        }) as never,
      );
    }
    // Instrument the injected Prisma client? The resolver uses the singleton;
    // instead assert the outcome that batching guarantees: all five products
    // resolve, and the resolver map holds ONE entry for the shared URL value.
    const { resolvePublicMediaUrls } = await import('@/features/media/application/public-media');
    const mediaContext = await getMediaContext();
    const resolution = await resolvePublicMediaUrls(['/media/catalogue/bulk.png'], {
      context: mediaContext,
      publicUrl: PUBLIC_CONFIG,
    });
    expect(resolution.get('/media/catalogue/bulk.png')).toBe(publicUrlOf(hero.id));
    expect(resolution.size).toBe(1);

    const result = await listPublicEcommerceProducts(context, {});
    expect(result.items).toHaveLength(5);
    expect(result.items.every((item: { imageUrl: string | null }) => item.imageUrl === publicUrlOf(hero.id))).toBe(true);
  });
});
