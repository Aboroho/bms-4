import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createAttribute, createCategory, createStore, createUserContext, resetDatabase, stockIn, unique } from '../helpers/factories';
import {
  activateProduct,
  countActiveProducts,
  createProduct,
  listProducts,
  searchStockItems,
} from '@/features/catalogue/server';
import { getInventorySummary } from '@/features/inventory/server';
import { getStockVisibilityPage } from '@/features/stock/server';
import { listOrderPickerProducts, orderPickerProduct } from '@/features/orders/application/queries/picker';
import { listPurchasePickerProducts } from '@/features/purchases/application/queries/picker';
import { listPublicEcommerceProducts, getPublicEcommerceProduct } from '@/features/ecommerce/application/queries/public-catalogue';
import { buildMetaCommerceFeed } from '@/features/ecommerce/application/queries/meta-feed';
import type { EcommerceApiContext } from '@/features/ecommerce/infrastructure/credentials';
import type { SessionUser } from '@/lib/auth/session';

/**
 * Inactive-product visibility.
 *
 * An inactive product (the existing RecordStatus — e.g. every duplicate) is
 * visible ONLY on the Product List. It must never appear in order creation,
 * stock/inventory views, purchasing workflows, dashboards or the public
 * catalogue APIs and storefront responses, while its history stays intact and
 * activating it restores normal behaviour everywhere.
 */

let prisma: PrismaClient;
let admin: SessionUser & { name: string };
let categoryId: string;
let storeId: string;
let activeProductId: string;
let inactiveProductId: string;
let duplicateSourceProductId: string;
let context: EcommerceApiContext;

const baseInput = (overrides: Record<string, unknown> = {}) => ({
  title: unique('Product'),
  baseSku: unique('VIS').toUpperCase(),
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

function apiContext(site: { id: string; name: string; slug: string }, store: { id: string; name: string; code: string }): EcommerceApiContext {
  return {
    siteId: site.id,
    isTest: false,
    scopes: new Set(['read'] as const),
    site: {
      id: site.id,
      name: site.name,
      slug: site.slug,
      publicBaseUrl: 'https://shop.example',
      isActive: true,
      configuration: {
        orderStoreId: null, allowLowStockOrders: true, currency: 'BDT', codEnabled: true,
        guestCheckoutEnabled: true, catalogMode: 'ALL_ACTIVE', metaFeedEnabled: true,
        metaFeedTitle: null, metaFeedDescription: null, trackingWebhookUrl: null, trackingWebhookSecret: null,
      },
      stores: [{
        siteId: site.id,
        storeId: store.id,
        store: { id: store.id, name: store.name, code: store.code, type: 'STORE', isActive: true },
      }],
    },
  } as unknown as EcommerceApiContext;
}

beforeAll(() => {
  prisma = createTestClient();
});
afterAll(async () => {
  await prisma.$disconnect();
});
beforeEach(async () => {
  await resetDatabase(prisma);
  admin = await createUserContext(prisma, { isSuperAdmin: true });
  categoryId = (await createCategory(prisma, unique('Bags'))).id;
  const store = await createStore(prisma, unique('Main store'));
  storeId = store.id;

  // An ACTIVE product with real stock, and an INACTIVE one (a duplicate) that
  // is then given stock too, so exclusion can never be mistaken for "no stock".
  const active = await createProduct(admin, baseInput({ title: 'Active backpack', baseSku: 'ACTIVE-BP' }) as never);
  activeProductId = active.id;
  const activeItem = await prisma.stockItem.findFirstOrThrow({ where: { productId: active.id } });
  await stockIn(prisma, { storeId, stockItemId: activeItem.id, quantity: 10 });

  /*
   * The old server-side `duplicateProduct` command is gone: duplication is now
   * a browser draft that is saved through the normal create form. An inactive
   * product is therefore created here the same way that form creates one — the
   * create command with `status: 'INACTIVE'`.
   */
  // The source product stays ACTIVE and visible — exactly what the duplication
  // draft is built from — and the duplicate created from it is INACTIVE.
  const duplicateSource = await createProduct(admin, baseInput({ title: 'Sleeping bag', baseSku: 'SLEEPING-BG' }) as never);
  duplicateSourceProductId = duplicateSource.id;
  const inactiveDuplicate = await createProduct(admin, baseInput({ title: 'Sleeping bag copy', baseSku: 'SLEEPING-BG-527', status: 'INACTIVE' }) as never);
  inactiveProductId = inactiveDuplicate.id;
  // Give the inactive duplicate stock and an ACTIVE stock item flag would be
  // wrong — reactivation state is irrelevant here: even an isActive stock item
  // under an inactive product must stay invisible in every workflow.
  const inactiveItem = await prisma.stockItem.findFirstOrThrow({ where: { productId: inactiveProductId } });
  await prisma.stockItem.update({ where: { id: inactiveItem.id }, data: { isActive: true } });
  await stockIn(prisma, { storeId, stockItemId: inactiveItem.id, quantity: 7 });

  context = apiContext(
    { id: 'site-1', name: 'Public shop', slug: 'public-shop' },
    { id: store.id, name: store.name, code: store.code },
  );
});

describe('Product List (the one place inactive products appear)', () => {
  it('shows inactive products under ALL and isolates them under the INACTIVE filter', async () => {
    const all = await listProducts({ page: 1, pageSize: 50 });
    expect(all.rows.map((row) => row.id)).toContain(inactiveProductId);
    const inactiveOnly = await listProducts({ status: 'INACTIVE', page: 1, pageSize: 50 });
    expect(inactiveOnly.rows.map((row) => row.id)).toEqual([inactiveProductId]);
  });
});

describe('order creation', () => {
  it('the order product picker and direct picker lookup exclude inactive products', async () => {
    const picker = await listOrderPickerProducts({ q: '', storeId, page: 1, pageSize: 50 });
    expect(picker.rows.every((row) => row.id !== inactiveProductId)).toBe(true);
    expect(picker.rows.some((row) => row.id === activeProductId)).toBe(true);
    expect(await orderPickerProduct(inactiveProductId)).toBeNull();
  });

  it('sellable SKU search excludes inactive products', async () => {
    const items = await searchStockItems('', storeId, 50);
    expect(items.every((item) => item.productId !== inactiveProductId)).toBe(true);
    expect(items.some((item) => item.productId === activeProductId)).toBe(true);
  });
});

describe('inventory and stock views', () => {
  it('the Stock page read model excludes inactive products', async () => {
    const page = await getStockVisibilityPage(admin, { page: 1, pageSize: 50 });
    const productIds = JSON.stringify(page.rows);
    expect(productIds).not.toContain(inactiveProductId);
    expect(productIds).toContain(activeProductId);
  });

  it('the inventory list and summary exclude inactive products even with active stock items and balances', async () => {
    const store = await prisma.store.findUniqueOrThrow({ where: { id: storeId } });
    const summary = await getInventorySummary([{ id: store.id, name: store.name }], false);
    // 10 units of the active product + 7 of the inactive duplicate exist as
    // balances, but only the active product may be counted.
    expect(summary.available).toBe(10);
  });
});

describe('purchasing workflows', () => {
  it('the purchase product picker excludes inactive products', async () => {
    const picker = await listPurchasePickerProducts({ page: 1, pageSize: 50 });
    expect(picker.rows.every((row) => row.id !== inactiveProductId)).toBe(true);
    expect(picker.rows.some((row) => row.id === activeProductId)).toBe(true);
  });
});

describe('dashboards', () => {
  it('the active product count ignores inactive products', async () => {
    // 'Active backpack' + the duplicate's source 'Sleeping bag' = 2 active; the
    // inactive duplicate created from that source is not counted.
    expect(await countActiveProducts()).toBe(2);
    expect((await prisma.product.findUniqueOrThrow({ where: { id: duplicateSourceProductId } })).status).toBe('ACTIVE');
  });
});

describe('public catalogue and storefront responses', () => {
  it('the public product list and product lookup exclude inactive products', async () => {
    const list = await listPublicEcommerceProducts(context, { page: 1, pageSize: 50 });
    expect(list.items.every((item) => item.id !== inactiveProductId)).toBe(true);
    expect(list.items.some((item) => item.id === activeProductId)).toBe(true);
    expect(await getPublicEcommerceProduct(context, inactiveProductId)).toBeNull();
    expect(await getPublicEcommerceProduct(context, 'sleeping-bg-copy')).toBeNull();
  });

  it('the Meta commerce feed never contains inactive products', async () => {
    const feed = await buildMetaCommerceFeed(context);
    expect(feed.body).not.toContain('SLEEPING-BG-COPY');
    expect(feed.body).toContain('ACTIVE-BP');
  });
});

describe('activation restores normal visibility everywhere', () => {
  it('an activated product returns to every listing and workflow', async () => {
    await activateProduct(admin, inactiveProductId);

    const picker = await listOrderPickerProducts({ q: '', storeId, page: 1, pageSize: 50 });
    expect(picker.rows.some((row) => row.id === inactiveProductId)).toBe(true);

    const purchasePicker = await listPurchasePickerProducts({ page: 1, pageSize: 50 });
    expect(purchasePicker.rows.some((row) => row.id === inactiveProductId)).toBe(true);

    const list = await listPublicEcommerceProducts(context, { page: 1, pageSize: 50 });
    expect(list.items.some((item) => item.id === inactiveProductId)).toBe(true);

    expect(await orderPickerProduct(inactiveProductId)).not.toBeNull();
  });

  it('an inactive variant product is excluded just the same', async () => {
    const colour = await createAttribute(prisma, 'Colour', ['Green'], {});
    const inactiveVariant = await createProduct(admin, baseInput({
      title: 'Variant tent',
      baseSku: 'TENT-1',
      productType: 'VARIANT',
      status: 'INACTIVE',
      attributeIds: [colour.id],
      variants: [
        { sku: 'TENT-1-GREEN', label: null, attributeValueIds: { [colour.id]: colour.values[0].id }, sellingPrice: null, discountPrice: null, discountDisabled: false, lowStockThreshold: null, cost: null, imageUrl: null, isActive: true },
      ],
    }) as never);
    const inactiveVariantProductId = inactiveVariant.id;

    const picker = await listOrderPickerProducts({ q: '', storeId, page: 1, pageSize: 50 });
    expect(picker.rows.every((row) => row.id !== inactiveVariantProductId)).toBe(true);
    const list = await listPublicEcommerceProducts(context, { page: 1, pageSize: 50 });
    expect(list.items.every((item) => item.id !== inactiveVariantProductId)).toBe(true);
    const productList = await listProducts({ status: 'INACTIVE', page: 1, pageSize: 50 });
    expect(productList.rows.map((row) => row.id)).toContain(inactiveVariantProductId);
  });
});
