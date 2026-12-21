import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import {
  createCategory,
  createStore,
  createStoreDeliveryGroup,
  createUserContext,
  resetDatabase,
  stockIn as seedStockIn,
  unique,
} from '../helpers/factories';
import { createProduct } from '@/features/catalogue/server';
import { handleEcommerceApiRequest } from '@/lib/ecommerce/api';
import { sha256 } from '@/features/ecommerce/infrastructure/credentials';
import { placeEcommerceOrder } from '@/features/ecommerce/server';
import { authenticateEcommerceRequest } from '@/features/ecommerce/infrastructure/credentials';

let prisma: PrismaClient;
let admin: Awaited<ReturnType<typeof createUserContext>>;
let storeA: string;
let storeB: string;
let siteId: string;
let stockItemId: string;
let token: string;

function apiRequest(path: string, init: RequestInit & { token?: string } = {}) {
  const headers = new Headers(init.headers);
  headers.set('authorization', `Bearer ${init.token ?? token}`);
  if (init.body) headers.set('content-type', 'application/json');
  const method = init.method ?? 'GET';
  return new Request(`https://bms.test/api/ecommerce/v1/${path}`, { ...init, method, headers });
}

async function readBody(response: Response) {
  return (await response.json()) as { ok: boolean; data?: never; error?: { code: string; message: string; details?: { reason?: string } } };
}

async function quote(district: string, subtotal = '1000.00') {
  const response = await handleEcommerceApiRequest(apiRequest('shipping/quote', {
    method: 'POST',
    body: JSON.stringify({ district, subtotal }),
  }), ['shipping', 'quote']);
  return { status: response.status, body: await readBody(response) };
}

async function setOrderStore(storeId: string | null) {
  await prisma.ecommerceSiteConfig.update({ where: { siteId }, data: { orderStoreId: storeId } });
}

beforeAll(() => {
  prisma = createTestClient();
});

afterAll(async () => {
  await prisma.$disconnect();
});

beforeEach(async () => {
  await resetDatabase(prisma);
  admin = await createUserContext(prisma, { isAdministrator: true });
  storeA = (await createStore(prisma, 'Web order store', { defaultDeliveryCharge: '60.00' })).id;
  storeB = (await createStore(prisma, 'Other order store', { defaultDeliveryCharge: '120.00' })).id;
  await createStoreDeliveryGroup(prisma, { storeId: storeA, name: 'Bogura local', priority: 100, deliveryCharge: '40.00', districts: ['Bogura'] });

  const category = await createCategory(prisma);
  const { id: productId } = await createProduct(admin, {
    title: unique('Storefront item'),
    baseSku: unique('WEB').toUpperCase(),
    productType: 'VARIANT',
    categoryId: category.id,
    brandId: null,
    description: null,
    sellingPrice: '1000.00',
    discountPrice: null,
    lowStockThreshold: null,
    isFeatured: false,
    primaryImage: null,
    images: [],
    seoTitle: null,
    seoDescription: null,
    attributeIds: [],
    variants: [{ sku: unique('WEBV').toUpperCase(), label: null, attributeValueIds: {}, sellingPrice: '1000.00', cost: '500.00', isActive: true }],
  });
  stockItemId = (await prisma.stockItem.findFirstOrThrow({ where: { productId } })).id;
  await seedStockIn(prisma, { storeId: storeA, stockItemId, quantity: 20, actorName: admin.name });

  const site = await prisma.ecommerceSite.create({
    data: {
      name: unique('Web shop'),
      slug: unique('web-shop'),
      isActive: true,
      configuration: {
        create: { currency: 'BDT', codEnabled: true, guestCheckoutEnabled: true, orderStoreId: storeA },
      },
      stores: { create: { storeId: storeA } },
    },
  });
  siteId = site.id;

  token = `ec_live_${randomBytes(32).toString('base64url')}`;
  await prisma.ecommerceApiCredential.create({
    data: {
      siteId,
      label: 'Delivery test',
      keyPrefix: token.slice(0, 16),
      secretHash: sha256(token),
      scopes: ['read', 'write'],
    },
  });
});

describe('storefront delivery rates come from the connected store', () => {
  it('publishes the store rate card without exposing the store itself', async () => {
    const response = await handleEcommerceApiRequest(apiRequest('shipping/methods'), ['shipping', 'methods']);
    expect(response.status).toBe(200);
    const body = await readBody(response) as unknown as { data: { defaultDeliveryCharge: string; deliveryChargeSource: string; groups: Array<{ name: string; deliveryCharge: string; districts: string[] }> } };
    expect(body.data).toMatchObject({ defaultDeliveryCharge: '60.00', deliveryChargeSource: 'STORE' });
    expect(body.data.groups).toHaveLength(1);
    expect(body.data.groups[0]).toMatchObject({ name: 'Bogura local', deliveryCharge: '40.00', districts: ['Bogura'] });
    expect(JSON.stringify(body)).not.toContain(storeA);
    expect(JSON.stringify(body)).not.toContain('Web order store');
  });

  it('quotes the district group rate and falls back to the store default', async () => {
    const grouped = await quote('Bogura');
    expect(grouped.status).toBe(200);
    expect(grouped.body).toMatchObject({ ok: true, data: { district: 'Bogura', deliveryCharge: '40.00', rateSource: 'GROUP', currency: 'BDT' } });

    const fallback = await quote('Dhaka');
    expect(fallback.body).toMatchObject({ ok: true, data: { deliveryCharge: '60.00', rateSource: 'DEFAULT' } });
  });

  it('applies a rate change to the very next quote and never mixes stores', async () => {
    await prisma.store.update({ where: { id: storeA }, data: { defaultDeliveryCharge: '75.00' } });
    await expect(quote('Dhaka')).resolves.toMatchObject({ body: { data: { deliveryCharge: '75.00' } } });
    // The other store's rate is irrelevant until the site is connected to it.
    await prisma.store.update({ where: { id: storeB }, data: { defaultDeliveryCharge: '999.00' } });
    await expect(quote('Dhaka')).resolves.toMatchObject({ body: { data: { deliveryCharge: '75.00' } } });
  });

  it('follows an order-store switch for all future quotes', async () => {
    // Pointing a site at a store it is not associated with is a configuration
    // error, not a silent fallback to the old store.
    await setOrderStore(storeB);
    await expect(quote('Dhaka')).resolves.toMatchObject({
      body: { error: { code: 'DELIVERY_CONFIGURATION', details: { reason: 'STORE_NOT_ASSOCIATED' } } },
    });

    await prisma.ecommerceSiteStore.create({ data: { siteId, storeId: storeB } });
    await expect(quote('Dhaka')).resolves.toMatchObject({ body: { data: { deliveryCharge: '120.00' } } });
    // Bogura has no group on store B, so even the previously grouped district is re-priced.
    await expect(quote('Bogura')).resolves.toMatchObject({ body: { data: { deliveryCharge: '120.00', rateSource: 'DEFAULT' } } });
  });

  it('reports a structured configuration error instead of guessing a rate', async () => {
    await setOrderStore(null);
    const missing = await quote('Dhaka');
    expect(missing.body.ok).toBe(false);
    expect(missing.body.error).toMatchObject({ code: 'DELIVERY_CONFIGURATION', details: { reason: 'NO_ORDER_STORE' } });

    await setOrderStore(storeA);
    await prisma.store.update({ where: { id: storeA }, data: { isActive: false } });
    const inactive = await quote('Dhaka');
    expect(inactive.body.error).toMatchObject({ code: 'DELIVERY_CONFIGURATION', details: { reason: 'STORE_INACTIVE' } });

    await prisma.store.update({ where: { id: storeA }, data: { isActive: true } });
    await prisma.ecommerceSiteStore.deleteMany({ where: { siteId, storeId: storeA } });
    const detached = await quote('Dhaka');
    expect(detached.body.error).toMatchObject({ code: 'DELIVERY_CONFIGURATION', details: { reason: 'STORE_NOT_ASSOCIATED' } });
  });

  it('keeps a cart quote payable-unknown while the store cannot quote', async () => {
    await setOrderStore(null);
    const response = await handleEcommerceApiRequest(apiRequest('cart/quote', {
      method: 'POST',
      body: JSON.stringify({ items: [{ stockItemId, quantity: 1 }], deliveryDistrict: 'Bogura' }),
    }), ['cart', 'quote']);
    expect(response.status).toBe(200);
    const body = await readBody(response) as unknown as { data: { canPlaceOrder: boolean; customerCollectable: string | null; deliveryCharge: string | null; deliveryError: { reason: string } } };
    expect(body.data).toMatchObject({
      canPlaceOrder: false,
      customerCollectable: null,
      deliveryCharge: null,
      deliveryError: { reason: 'NO_ORDER_STORE' },
    });
  });
});

describe('order placement recalculates delivery', () => {
  const placeOrder = async (extra: Record<string, unknown> = {}) => {
    const authenticated = await authenticateEcommerceRequest(apiRequest('config'));
    return placeEcommerceOrder(authenticated, {
      items: [{ stockItemId, quantity: 1 }],
      customerName: 'Web Buyer',
      customerPhone: '01712345678',
      customerAltPhone: null,
      deliveryAddress: '12 Web Road',
      deliveryDistrict: 'Bogura',
      deliveryUpazila: null,
      deliveryNote: null,
      ...extra,
    } as never, unique('idem-key'));
  };

  it('stores the store rate, associates the order with the connected store and ignores a submitted charge', async () => {
    const created = await placeOrder({ deliveryCharge: '999.00' });
    const order = await prisma.order.findUniqueOrThrow({
      where: { id: created.id },
      include: { ecommerceOrder: true },
    });
    expect(order.deliveryCharge.toFixed(2)).toBe('40.00');
    expect(created).toMatchObject({ deliveryCharge: '40' });
    expect(order.storeId).toBe(storeA);
    expect(order.ecommerceOrder?.siteId).toBe(siteId);
    expect(order.channel).toBe('WEBSITE');
  });

  it('prices an order placed after a rate change at the new rate and leaves the older order untouched', async () => {
    const first = await placeOrder();
    await prisma.store.update({ where: { id: storeA }, data: { defaultDeliveryCharge: '85.00' } });
    const second = await placeOrder();

    const firstOrder = await prisma.order.findUniqueOrThrow({ where: { id: first.id } });
    const secondOrder = await prisma.order.findUniqueOrThrow({ where: { id: second.id } });
    expect(firstOrder.deliveryCharge.toFixed(2)).toBe('40.00');
    expect(secondOrder.deliveryCharge.toFixed(2)).toBe('40.00');

    await prisma.storeDeliveryChargeDistrict.deleteMany({ where: { storeId: storeA } });
    await prisma.storeDeliveryChargeGroup.deleteMany({ where: { storeId: storeA } });
    const third = await placeOrder();
    expect((await prisma.order.findUniqueOrThrow({ where: { id: third.id } })).deliveryCharge.toFixed(2)).toBe('85.00');
  });

  it('refuses to place the order when the connected store cannot quote', async () => {
    await setOrderStore(null);
    await expect(placeOrder()).rejects.toMatchObject({ code: 'DELIVERY_CONFIGURATION' });
    expect(await prisma.order.count()).toBe(0);
  });
});
