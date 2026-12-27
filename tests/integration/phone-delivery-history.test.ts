import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OrderStatus, PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createCategory, createStore, createUserContext, resetDatabase, stockIn as seedStockIn, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/server';
import { createOrder } from '@/features/orders/server';
import { checkPhoneDeliveryHistory, phoneDeliveryHistory } from '@/features/orders/application/queries/phone-delivery-history';
import { encryptCourierSecret } from '@/lib/courier-credentials';
import { ValidationError } from '@/lib/errors';

/*
 * The order-entry delivery-history workflow: the SELECTED store's Steadfast
 * account must be used (never another store's), configuration/429/failure
 * states stay distinct and leak nothing, and the BMS aggregate groups order
 * statuses exactly as documented. Steadfast HTTP is mocked throughout.
 */
let prisma: PrismaClient;
let admin: Awaited<ReturnType<typeof createUserContext>>;
let storeA: string;
let storeB: string;
let stockItemId: string;

const env = process.env as Record<string, string | undefined>;
const STEADFAST_ENV_KEYS = ['STEADFAST_API_KEY', 'STEADFAST_SECRET_KEY', 'STEADFAST_API_BASE_URL'] as const;
const savedEnv = new Map<string, string | undefined>();

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const successBody = {
  data: {
    delivery_ratio: 92,
    cancellation_ratio: 7,
    volume_band: 'high',
    volume_range: '50+',
    delivered_count: 58,
    cancelled_count: 5,
    total_reports: 0,
    fraud_categories: [],
    doubtful_reports: false,
    score: null,
    level: null,
    reasons: [],
    scoring_disabled: true,
  },
};

async function seedSteadfastAccount(storeId: string, overrides: { apiKey?: string; secretKey?: string; isActive?: boolean } = {}) {
  const apiKey = overrides.apiKey ?? `key-${unique('SF').toLowerCase()}`;
  await prisma.courierAccount.create({
    data: {
      storeId,
      provider: 'steadfast',
      isActive: overrides.isActive ?? true,
      isDefault: true,
      apiKey: encryptCourierSecret(apiKey),
      secretKey: encryptCourierSecret(overrides.secretKey ?? `${apiKey}-secret`),
    },
  });
  return apiKey;
}

async function makeOrderWithStatus(phone: string, altPhone: string | null, status: OrderStatus) {
  const order = await createOrder(admin, {
    storeId: storeA,
    channel: 'FACEBOOK',
    orderDate: '',
    customerId: null,
    customerName: unique('History Buyer'),
    customerPhone: phone,
    customerAltPhone: altPhone,
    saveCustomer: false,
    internalNote: null,
    deliveryAddress: '14 History Lane',
    deliveryDistrict: 'Bogura',
    deliveryUpazila: 'Sadar',
    deliveryNote: null,
    lines: [{ stockItemId, quantity: 1, unitPrice: '1000.00', discountType: null, discountValue: null }],
    deliveryCharge: '60.00',
    orderDiscountType: null,
    orderDiscountValue: null,
    amountPaid: null,
    idempotencyKey: unique('history-order'),
  });
  if (status !== 'PENDING') {
    await prisma.order.update({ where: { id: order.id }, data: { status } });
  }
  return order;
}

beforeAll(() => {
  prisma = createTestClient();
  for (const key of STEADFAST_ENV_KEYS) {
    savedEnv.set(key, env[key]);
    delete env[key];
  }
});

afterAll(async () => {
  for (const key of STEADFAST_ENV_KEYS) {
    const value = savedEnv.get(key);
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  await prisma.$disconnect();
});

beforeEach(async () => {
  vi.stubGlobal('fetch', vi.fn());
  await resetDatabase(prisma);
  admin = await createUserContext(prisma, { isSuperAdmin: true });
  storeA = (await createStore(prisma, undefined, { defaultDeliveryCharge: '60.00' })).id;
  storeB = (await createStore(prisma, undefined, { defaultDeliveryCharge: '60.00' })).id;
  const category = await createCategory(prisma);
  const { id } = await createProduct(admin, {
    title: unique('History item'),
    baseSku: unique('HST').toUpperCase(),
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
    variants: [{ sku: unique('HV').toUpperCase(), label: null, attributeValueIds: {}, sellingPrice: '1000.00', cost: '600.00', isActive: true }],
  });
  stockItemId = (await prisma.stockItem.findFirstOrThrow({ where: { productId: id } })).id;
  await seedStockIn(prisma, { storeId: storeA, stockItemId, quantity: 100, actorName: admin.name });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Steadfast store resolution', () => {
  it("uses the selected store's own Steadfast credentials and the canonical phone", async () => {
    const keyA = await seedSteadfastAccount(storeA, { apiKey: 'key-store-a' });
    await seedSteadfastAccount(storeB, { apiKey: 'key-store-b' });
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValue(jsonResponse(successBody));

    const result = await checkPhoneDeliveryHistory(admin, { storeId: storeA, phone: '+880 1712-345678' });

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toContain('/fraud_check/score/01712345678');
    expect((init?.headers as Record<string, string>)['Api-Key']).toBe(keyA);
    expect(result.phone).toBe('01712345678');
    expect(result.steadfast.state).toBe('ok');
    // Nothing credential-shaped crosses to the client.
    expect(JSON.stringify(result)).not.toContain('key-store-a');
    expect(JSON.stringify(result)).not.toContain('key-store-b');
    expect(JSON.stringify(result)).not.toContain('secret');
  });

  it('reports not-configured for a store with no Steadfast account and makes no call', async () => {
    await seedSteadfastAccount(storeB);
    const result = await checkPhoneDeliveryHistory(admin, { storeId: storeA, phone: '01712345678' });
    expect(result.steadfast.state).toBe('not-configured');
    expect(vi.mocked(fetch)).not.toHaveBeenCalled();
  });

  it('reports not-active for a switched-off account and makes no call', async () => {
    await seedSteadfastAccount(storeA, { isActive: false });
    const result = await checkPhoneDeliveryHistory(admin, { storeId: storeA, phone: '01712345678' });
    expect(result.steadfast.state).toBe('not-active');
    expect(vi.mocked(fetch)).not.toHaveBeenCalled();
  });

  it('maps HTTP 429 to rate-limited and 5xx to a retryable error, without leaking provider text', async () => {
    const apiKey = await seedSteadfastAccount(storeA, { apiKey: 'key-leak-check' });
    const fetchMock = vi.mocked(fetch);

    fetchMock.mockResolvedValueOnce(jsonResponse({ message: `slow down ${apiKey}` }, 429));
    const limited = await checkPhoneDeliveryHistory(admin, { storeId: storeA, phone: '01712345678' });
    expect(limited.steadfast.state).toBe('rate-limited');
    expect(JSON.stringify(limited)).not.toContain(apiKey);

    fetchMock.mockResolvedValueOnce(jsonResponse({ message: 'boom' }, 503));
    const failed = await checkPhoneDeliveryHistory(admin, { storeId: storeA, phone: '01712345678' });
    expect(failed.steadfast).toMatchObject({ state: 'error', retryable: true });
  });

  it('rejects invalid phone numbers before any external call', async () => {
    await seedSteadfastAccount(storeA);
    await expect(checkPhoneDeliveryHistory(admin, { storeId: storeA, phone: '017123' })).rejects.toBeInstanceOf(ValidationError);
    expect(vi.mocked(fetch)).not.toHaveBeenCalled();
  });
});

describe('BMS phone history grouping', () => {
  it('groups statuses exactly: partial as delivered, other terminal separate, in-progress out of the ratio', async () => {
    const phone = '01712345678';
    await makeOrderWithStatus(phone, null, 'DELIVERED');
    await makeOrderWithStatus(phone, null, 'DELIVERED');
    await makeOrderWithStatus(phone, null, 'PARTIALLY_DELIVERED');
    await makeOrderWithStatus(phone, null, 'CANCELLED');
    await makeOrderWithStatus(phone, null, 'RETURNED');
    await makeOrderWithStatus(phone, null, 'LOST');
    await makeOrderWithStatus(phone, null, 'PENDING');
    await makeOrderWithStatus(phone, null, 'DISPATCHED');
    // Alternate-phone match counts; a different number does not.
    await makeOrderWithStatus('01812345678', phone, 'DELIVERED');
    await makeOrderWithStatus('01912345678', null, 'DELIVERED');

    const history = await phoneDeliveryHistory(phone);
    expect(history).toEqual({
      totalOrders: 9,
      delivered: 4,
      cancelled: 1,
      inProgress: 2,
      otherTerminal: 2,
      deliveryRatioPct: 80,
    });
  });

  it('returns a null ratio (not 0) when nothing has finished', async () => {
    await makeOrderWithStatus('01712345678', null, 'PENDING');
    const history = await phoneDeliveryHistory('01712345678');
    expect(history.deliveryRatioPct).toBeNull();
    expect(history.totalOrders).toBe(1);

    const empty = await phoneDeliveryHistory('01612345678');
    expect(empty).toEqual({ totalOrders: 0, delivered: 0, cancelled: 0, inProgress: 0, otherTerminal: 0, deliveryRatioPct: null });
  });

  it('still returns BMS history when Steadfast is not configured', async () => {
    await makeOrderWithStatus('01712345678', null, 'DELIVERED');
    const result = await checkPhoneDeliveryHistory(admin, { storeId: storeA, phone: '01712345678' });
    expect(result.steadfast.state).toBe('not-configured');
    expect(result.bms).toMatchObject({ totalOrders: 1, delivered: 1, deliveryRatioPct: 100 });
  });
});
