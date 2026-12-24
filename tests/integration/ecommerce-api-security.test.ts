import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createCategory, createStore, createUserContext, resetDatabase, stockIn, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/server';
import { handleEcommerceApiRequest } from '@/lib/ecommerce/api';
import { sha256 } from '@/lib/hash';
import { ECOMMERCE_API_OPERATIONS, resolveEcommerceOperation } from '@/features/ecommerce/shared';

/**
 * Ecommerce API security — exercised through the **real** dispatcher, against a
 * **real** PostgreSQL database, with **real** stored credentials.
 *
 * Nothing here mocks authentication, routing or the database. Every assertion
 * about unauthorized access, missing scopes, cross-site isolation, customer
 * ownership, removed routes, idempotency and provider callbacks is made by
 * calling `handleEcommerceApiRequest` exactly as the Next.js route handler does,
 * with a `Request` carrying real headers.
 *
 * Contract parity (contract ↔ OpenAPI ↔ playground ↔ resolver) is covered by
 * `tests/unit/ecommerce-openapi-contract.test.ts`; the two together are the
 * evidence that the documented API and the implemented API are the same thing.
 */

let prisma: PrismaClient;
let admin: Awaited<ReturnType<typeof createUserContext>>;
let storeA: string;
let storeB: string;
let siteA: string;
let siteB: string;
let productA: string;
let productB: string;
let stockItemA: string;
let stockItemB: string;

/** Full-scope live keys, one per site. */
let keyA: string;
let keyB: string;
/** A read-only key for site A. */
let readOnlyKeyA: string;
/** A customer-scope-only key for site A. */
let customerKeyA: string;
/** A revoked key and an expired key for site A. */
let revokedKeyA: string;
let expiredKeyA: string;

async function readBody(response: Response) {
  return await response.json() as { ok: boolean; data?: Record<string, unknown>; error?: { code: string; message: string; details?: Record<string, unknown> } };
}

function apiRequest(path: string, init?: { method?: string; key?: string | null; body?: unknown; headers?: Record<string, string> }): Request {
  const headers = new Headers({ accept: 'application/json' });
  if (init?.key) headers.set('authorization', `Bearer ${init.key}`);
  if (init?.body !== undefined) headers.set('content-type', 'application/json');
  // Header names are case-insensitive in HTTP; normalise so a caller-supplied
  // `Idempotency-Key` and an internally set one can never collide.
  for (const [name, value] of Object.entries(init?.headers ?? {})) headers.set(name.toLowerCase(), value);
  return new Request(`https://bms.example/api/ecommerce/v1/${path}`, {
    method: init?.method ?? 'GET',
    headers,
    ...(init?.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
}

/** Call the API exactly as the catch-all route handler does. */
async function call(path: string, init?: Parameters<typeof apiRequest>[1]) {
  const segments = path.split('?')[0].split('/').filter(Boolean);
  const response = await handleEcommerceApiRequest(apiRequest(path, init), segments);
  return { response, status: response.status, body: await readBody(response) };
}

async function createSiteWithProduct(name: string, storeId: string) {
  const category = await createCategory(prisma);
  const product = await createProduct(admin, {
    title: unique(`${name} bag`), baseSku: unique('SKU').toUpperCase(), productType: 'REGULAR',
    categoryId: category.id, brandId: null, description: null, sellingPrice: '900.00', discountPrice: null,
    lowStockThreshold: null, isFeatured: false, primaryImage: null, images: [], seoTitle: null, seoDescription: null,
    attributeIds: [],
    variants: [{ sku: unique(`${name}-V`).toUpperCase(), label: null, attributeValueIds: {}, sellingPrice: '900.00', cost: '500.00', isActive: true }],
  } as never);
  const stockItem = await prisma.stockItem.findFirstOrThrow({ where: { productId: product.id } });
  const site = await prisma.ecommerceSite.create({
    data: {
      name: unique(name), slug: unique(name.toLowerCase()), isActive: true,
      // SELECTED catalogue mode: this site publishes ONLY the products explicitly
      // published on it, which is what makes the cross-site assertions meaningful.
      configuration: { create: { currency: 'BDT', codEnabled: true, guestCheckoutEnabled: true, orderStoreId: storeId, catalogMode: 'SELECTED' } },
      stores: { create: { storeId } },
      products: { create: [{ productId: product.id, isPublished: true }] },
    },
  });
  return { siteId: site.id, productId: product.id, stockItemId: stockItem.id };
}

async function issueKey(siteId: string, scopes: string[], options?: { revoked?: boolean; expiresAt?: Date }) {
  const token = `ec_live_${randomBytes(32).toString('base64url')}`;
  await prisma.ecommerceApiCredential.create({
    data: {
      siteId,
      label: unique('key'),
      keyPrefix: token.slice(0, 16),
      secretHash: sha256(token),
      scopes,
      revokedAt: options?.revoked ? new Date() : null,
      expiresAt: options?.expiresAt ?? null,
    },
  });
  return token;
}

beforeAll(() => { prisma = createTestClient(); });
afterAll(async () => { await prisma.$disconnect(); });

beforeEach(async () => {
  await resetDatabase(prisma);
  admin = await createUserContext(prisma, { isSuperAdmin: true });
  storeA = (await createStore(prisma, unique('Store A'), { defaultDeliveryCharge: '60.00' })).id;
  storeB = (await createStore(prisma, unique('Store B'), { defaultDeliveryCharge: '60.00' })).id;

  const a = await createSiteWithProduct('Alpha', storeA);
  const b = await createSiteWithProduct('Beta', storeB);
  siteA = a.siteId; productA = a.productId; stockItemA = a.stockItemId;
  siteB = b.siteId; productB = b.productId; stockItemB = b.stockItemId;
  await stockIn(prisma, { storeId: storeA, stockItemId: stockItemA, quantity: 20 });
  await stockIn(prisma, { storeId: storeB, stockItemId: stockItemB, quantity: 20 });

  keyA = await issueKey(siteA, ['read', 'write', 'customer']);
  keyB = await issueKey(siteB, ['read', 'write', 'customer']);
  readOnlyKeyA = await issueKey(siteA, ['read']);
  customerKeyA = await issueKey(siteA, ['read', 'customer']);
  revokedKeyA = await issueKey(siteA, ['read', 'write', 'customer'], { revoked: true });
  expiredKeyA = await issueKey(siteA, ['read', 'write', 'customer'], { expiresAt: new Date(Date.now() - 60_000) });
});

// ---------------------------------------------------------------------------

describe('route exposure — removed and undeclared endpoints', () => {
  it.each([
    ['GET', 'reviews/eligibility/prod_1'],
    ['POST', 'catalog/ratings'],
  ])('%s /%s is not served, even with a valid full-scope key', async (method, path) => {
    const result = await call(path, { method, key: keyA, body: method === 'POST' ? { productIds: ['p1'] } : undefined });
    expect(result.status).toBe(404);
    expect(result.body.ok).toBe(false);
    expect(result.body.error?.code).toBe('NOT_FOUND');
  });

  it('answers 404 for an undeclared path rather than falling through to a handler', async () => {
    for (const path of ['definitely/not/a/route', 'catalog/products/../../secrets', 'admin/sites']) {
      const result = await call(path, { key: keyA });
      expect(result.status, path).toBe(404);
    }
  });

  it('never serves a method the operation does not declare', async () => {
    const result = await call('catalog/products', { method: 'DELETE', key: keyA });
    expect(result.status).toBe(404);
  });

  it('resolves every declared operation, so the contract never advertises a route that is missing', () => {
    for (const operation of ECOMMERCE_API_OPERATIONS) {
      const path = operation.match.segments.map((segment) => ('literal' in segment ? segment.literal : segment.example)).join('/');
      expect(resolveEcommerceOperation(operation.method, path)?.operation.id, operation.id).toBe(operation.id);
    }
  });
});

describe('authentication — every API-key operation rejects missing and invalid credentials', () => {
  it('rejects a request with no credential', async () => {
    const result = await call('catalog/products');
    expect(result.status).toBe(401);
    expect(result.body.error?.code).toBe('UNAUTHENTICATED');
  });

  it('rejects a malformed credential', async () => {
    for (const key of ['not-a-key', 'ec_live_', `ec_live_${'A'.repeat(43)}`, 'Bearer nonsense']) {
      const result = await call('catalog/products', { key });
      expect(result.status, key.slice(0, 20)).toBe(401);
    }
  });

  it('rejects a revoked credential', async () => {
    const result = await call('catalog/products', { key: revokedKeyA });
    expect(result.status).toBe(401);
    expect(result.body.error?.code).toBe('UNAUTHENTICATED');
  });

  it('rejects an expired credential', async () => {
    const result = await call('catalog/products', { key: expiredKeyA });
    expect(result.status).toBe(401);
  });

  it('rejects every credential once its site is deactivated', async () => {
    await prisma.ecommerceSite.update({ where: { id: siteA }, data: { isActive: false } });
    for (const key of [keyA, readOnlyKeyA, customerKeyA]) {
      const result = await call('catalog/products', { key });
      expect(result.status).toBe(401);
    }
  });

  it('accepts a valid credential and returns only that site’s catalogue', async () => {
    const result = await call('catalog/products', { key: keyA });
    expect(result.status).toBe(200);
    const ids = ((result.body.data as { items: Array<{ id: string }> }).items ?? []).map((item) => item.id);
    expect(ids).toContain(productA);
    expect(ids).not.toContain(productB);
  });

  it('honours the site’s catalogue mode rather than leaking the whole master catalogue', async () => {
    // In SELECTED mode only explicitly published products appear. Switching site A
    // to ALL_ACTIVE is a deliberate configuration change, so the assertion is made
    // against the configured behaviour rather than an assumed one.
    await prisma.ecommerceSiteConfig.update({ where: { siteId: siteA }, data: { catalogMode: 'ALL_ACTIVE' } });
    const allActive = await call('catalog/products', { key: keyA });
    const ids = ((allActive.body.data as { items: Array<{ id: string }> }).items ?? []).map((item) => item.id);
    expect(ids).toContain(productA);
    expect(ids).toContain(productB);

    // Even in ALL_ACTIVE mode an explicit exclusion hides the product for this site only.
    await prisma.ecommerceSiteProduct.create({ data: { siteId: siteA, productId: productB, isPublished: false } });
    const excluded = await call('catalog/products', { key: keyA });
    const excludedIds = ((excluded.body.data as { items: Array<{ id: string }> }).items ?? []).map((item) => item.id);
    expect(excludedIds).toContain(productA);
    expect(excludedIds).not.toContain(productB);
  });

  it('serves the public OpenAPI document with no credential and no site data', async () => {
    const result = await call('openapi.json');
    expect(result.status).toBe(200);
    const serialized = JSON.stringify(result.body);
    expect(serialized).not.toContain(productA);
    expect(serialized).not.toContain(siteA);
    // The document may describe the key *format*; it must never contain a real one.
    expect(serialized).not.toMatch(/ec_(live|test)_[A-Za-z0-9_-]{43}/);
  });
});

describe('authorization — scopes are enforced on every operation that declares them', () => {
  it('a read-only key can read but cannot create a cart', async () => {
    const read = await call('catalog/products', { key: readOnlyKeyA });
    expect(read.status).toBe(200);

    const write = await call('carts', { method: 'POST', key: readOnlyKeyA, body: { items: [{ stockItemId: stockItemA, quantity: 1 }] } });
    expect(write.status).toBe(403);
    expect(write.body.error?.code).toBe('FORBIDDEN');
  });

  it('a key without the customer scope cannot register a customer', async () => {
    const result = await call('customers/register', {
      method: 'POST', key: keyA.replace(/^.*$/, readOnlyKeyA),
      body: { name: 'Nusrat', email: 'nusrat@example.test', password: 'ChangeThisPassword123', phone: '01712345678' },
    });
    expect(result.status).toBe(403);
    expect(result.body.error?.code).toBe('FORBIDDEN');
  });

  it('a read-only key cannot place an order', async () => {
    const result = await call('orders', {
      method: 'POST', key: readOnlyKeyA, headers: { 'idempotency-key': 'readonly-key-order-1' },
      body: {
        items: [{ stockItemId: stockItemA, quantity: 1 }], customerName: 'Read Only', customerPhone: '01712345678',
        deliveryAddress: '1 Road', deliveryDistrict: 'Bogura', paymentMethod: 'COD',
      },
    });
    expect(result.status).toBe(403);
  });

  it('requires an Idempotency-Key for order creation, so a browser cannot double-submit', async () => {
    const result = await call('orders', {
      method: 'POST', key: keyA,
      body: {
        items: [{ stockItemId: stockItemA, quantity: 1 }], customerName: 'No Key Buyer', customerPhone: '01712345678',
        deliveryAddress: '1 Road', deliveryDistrict: 'Bogura', paymentMethod: 'COD',
      },
    });
    expect(result.status).toBe(400);
    expect(result.body.error?.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    expect(await prisma.order.count()).toBe(0);
  });

  it('a customer-scope key without write cannot place an order', async () => {
    const result = await call('orders', {
      method: 'POST', key: customerKeyA, headers: { 'idempotency-key': 'customer-key-order-1' },
      body: {
        items: [{ stockItemId: stockItemA, quantity: 1 }], customerName: 'Customer Key', customerPhone: '01712345678',
        deliveryAddress: '1 Road', deliveryDistrict: 'Bogura', paymentMethod: 'COD',
      },
    });
    expect(result.status).toBe(403);
  });

  it('enforces the declared scopes of every operation, not just a hand-picked few', async () => {
    // For each declared operation that requires `write` but not `customer`, a
    // read-only key must be refused with 403 rather than reaching the handler.
    const writeOnly = ECOMMERCE_API_OPERATIONS.filter((operation) => operation.scopes.includes('write') && !operation.scopes.includes('customer'));
    expect(writeOnly.length).toBeGreaterThan(5);
    for (const operation of writeOnly) {
      const path = operation.match.segments.map((segment) => ('literal' in segment ? segment.literal : segment.example)).join('/');
      const result = await call(path, { method: operation.method, key: readOnlyKeyA, body: {}, headers: { 'idempotency-key': 'scope-sweep-key-1' } });
      expect(result.status, `${operation.id} must refuse a read-only key`).toBe(403);
      expect(result.body.error?.code, operation.id).toBe('FORBIDDEN');
    }
  });
});

describe('site isolation — one site’s credential never reaches another site’s data', () => {
  it('site B’s key cannot read site A’s published product', async () => {
    const result = await call(`catalog/products/${productA}`, { key: keyB });
    expect(result.status).toBe(404);
  });

  it('site B’s key cannot read site A’s stock item availability', async () => {
    const result = await call(`inventory/availability?stockItemId=${stockItemA}`, { key: keyB });
    expect(result.status).not.toBe(200);
    expect(JSON.stringify(result.body)).not.toContain('"available"');
  });

  it('site B’s key cannot add site A’s product to a cart', async () => {
    const result = await call('carts', { method: 'POST', key: keyB, body: { items: [{ stockItemId: stockItemA, quantity: 1 }] } });
    expect(result.status).not.toBe(200);
  });

  it('a cart created on site A is invisible to site B even with the cart id and token', async () => {
    const created = await call('carts', { method: 'POST', key: keyA, body: { items: [{ stockItemId: stockItemA, quantity: 1 }] } });
    expect(created.status).toBe(201);
    const data = created.body.data as { id: string; cartToken: string };

    const own = await call(`carts/${data.id}`, { key: keyA, headers: { 'x-ecommerce-cart-token': data.cartToken } });
    expect(own.status).toBe(200);

    const crossed = await call(`carts/${data.id}`, { key: keyB, headers: { 'x-ecommerce-cart-token': data.cartToken } });
    expect(crossed.status).toBe(404);
    expect(crossed.body.error?.code).toBe('NOT_FOUND');
  });

  it('never accepts a site id supplied by the caller as proof of tenancy', async () => {
    // A site id in the query or body must not switch the tenant.
    const viaQuery = await call(`catalog/products?siteId=${siteB}`, { key: keyA });
    expect(JSON.stringify(viaQuery.body)).not.toContain(productB);

    const viaBody = await call('carts', {
      method: 'POST', key: keyA,
      body: { siteId: siteB, items: [{ stockItemId: stockItemA, quantity: 1 }] },
    });
    // Whether the extra field is ignored or rejected, it must never switch the
    // tenant: no site B data may appear in the response.
    expect([201, 422]).toContain(viaBody.status);
    expect(JSON.stringify(viaBody.body)).not.toContain(productB);
  });
});

describe('customer ownership — a customer can only reach their own records', () => {
  let phoneCounter = 100;
  async function registerCustomer(key: string, email: string, name = 'Shopper') {
    // A storefront account is unique on email OR phone, so every fixture account
    // needs its own phone number.
    phoneCounter += 1;
    const result = await call('customers/register', {
      method: 'POST', key,
      body: { name, email, password: 'ChangeThisPassword123', phone: `0171234${String(phoneCounter).padStart(4, '0')}` },
    });
    return { status: result.status, body: result.body, token: (result.body.data as { customerToken?: string } | undefined)?.customerToken };
  }

  const orderBody = (customerName: string) => ({
    items: [{ stockItemId: stockItemA, quantity: 1 }], customerName, customerPhone: '01712345678',
    deliveryAddress: '1 Road', deliveryDistrict: 'Bogura', paymentMethod: 'COD',
  });

  it('requires a customer session for account operations', async () => {
    const result = await call('customers/me', { key: keyA });
    expect(result.status).toBe(401);
  });

  it('rejects a forged customer token', async () => {
    const result = await call('customers/me', { key: keyA, headers: { 'x-ecommerce-customer-token': 'f'.repeat(43) } });
    expect(result.status).toBe(401);
  });

  it('does not accept another site’s customer session on this site', async () => {
    const registered = await registerCustomer(keyB, 'beta-shopper@example.test');
    expect(registered.status).toBe(201);
    const own = await call('customers/me', { key: keyB, headers: { 'x-ecommerce-customer-token': registered.token! } });
    expect(own.status).toBe(200);
    const crossed = await call('customers/me', { key: keyA, headers: { 'x-ecommerce-customer-token': registered.token! } });
    expect(crossed.status).toBe(401);
  });

  it('one customer cannot read another customer’s order on the same site', async () => {
    const first = await registerCustomer(keyA, 'first-shopper@example.test', 'First Shopper');
    const second = await registerCustomer(keyA, 'second-shopper@example.test', 'Second Shopper');
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);

    const created = await call('orders', {
      method: 'POST', key: keyA,
      headers: { 'x-ecommerce-customer-token': first.token!, 'idempotency-key': 'ownership-order-1' },
      body: orderBody('First Shopper'),
    });
    expect(created.status).toBe(201);
    const orderId = (created.body.data as { id: string }).id;

    const own = await call(`orders/${orderId}`, { key: keyA, headers: { 'x-ecommerce-customer-token': first.token! } });
    expect(own.status).toBe(200);

    // A different customer on the SAME site must not see it.
    const other = await call(`orders/${orderId}`, { key: keyA, headers: { 'x-ecommerce-customer-token': second.token! } });
    expect(other.status).toBe(404);
    expect(JSON.stringify(other.body)).not.toContain(orderId);

    // And no session at all is an authentication failure, not a silent read.
    const anonymous = await call(`orders/${orderId}`, { key: keyA });
    expect(anonymous.status).toBe(401);

    // Another SITE's key must not see it either.
    const crossedSite = await call(`orders/${orderId}`, { key: keyB, headers: { 'x-ecommerce-customer-token': second.token! } });
    expect([401, 404]).toContain(crossedSite.status);
  });

  it('guest tracking requires the matching order code AND phone, and answers identically when either is wrong', async () => {
    const created = await call('orders', {
      method: 'POST', key: keyA, headers: { 'idempotency-key': 'guest-tracking-order-1' },
      body: orderBody('Guest Buyer'),
    });
    expect(created.status).toBe(201);
    const order = created.body.data as { id: string; code: string };
    expect(order.code).toBeTruthy();

    const correct = await call(`orders/track?code=${order.code}&phone=01712345678`, { key: keyA });
    expect(correct.status).toBe(200);

    const wrongPhone = await call(`orders/track?code=${order.code}&phone=01899999999`, { key: keyA });
    const wrongCode = await call('orders/track?code=ORD-000000&phone=01712345678', { key: keyA });
    expect(wrongPhone.status).toBe(404);
    expect(wrongCode.status).toBe(404);
    // Identical responses, so the endpoint cannot be used to discover which
    // order codes exist.
    expect(wrongPhone.body.error?.code).toBe(wrongCode.body.error?.code);
    expect(wrongPhone.body.error?.message).toBe(wrongCode.body.error?.message);

    // And site B's key cannot track site A's order.
    const crossed = await call(`orders/track?code=${order.code}&phone=01712345678`, { key: keyB });
    expect(crossed.status).toBe(404);
  });

  it('a guest cannot reach the customer-authenticated order list', async () => {
    const result = await call('orders', { key: keyA });
    expect(result.status).toBe(401);
  });
});

describe('idempotency — order creation is protected against duplicates', () => {
  const orderBody = (customerName = 'Idempotent Buyer', stockItemId = stockItemA) => ({
    items: [{ stockItemId, quantity: 1 }], customerName, customerPhone: '01712345678',
    deliveryAddress: '1 Road', deliveryDistrict: 'Bogura', paymentMethod: 'COD',
  });

  it('replays the same order for the same Idempotency-Key instead of creating a second one', async () => {
    const headers = { 'idempotency-key': 'integration-test-key-0001' };
    const first = await call('orders', { method: 'POST', key: keyA, body: orderBody(), headers });
    const second = await call('orders', { method: 'POST', key: keyA, body: orderBody(), headers });
    expect(first.status).toBe(201);
    // A replay returns the same order — identical body — and creates no second row.
    expect([200, 201]).toContain(second.status);
    expect(JSON.stringify(second.body)).toBe(JSON.stringify(first.body));
    const firstId = (first.body.data as { id: string }).id;
    const secondId = (second.body.data as { id: string }).id;
    expect(secondId).toBe(firstId);
    expect(await prisma.order.count()).toBe(1);
  });

  it('rejects the same Idempotency-Key with a different body', async () => {
    const headers = { 'idempotency-key': 'integration-test-key-0002' };
    const first = await call('orders', { method: 'POST', key: keyA, body: orderBody(), headers });
    expect(first.status).toBe(201);
    const different = await call('orders', { method: 'POST', key: keyA, headers, body: orderBody('Someone Else') });
    expect(different.status).toBe(409);
    expect(await prisma.order.count()).toBe(1);
  });

  it('scopes an idempotency key to its site, so another site cannot replay or collide', async () => {
    const headers = { 'idempotency-key': 'shared-key-across-sites' };
    const onA = await call('orders', { method: 'POST', key: keyA, body: orderBody('Alpha Buyer'), headers });
    expect(onA.status).toBe(201);
    const onB = await call('orders', { method: 'POST', key: keyB, body: orderBody('Beta Buyer', stockItemB), headers });
    // Site B's identical key creates its OWN order — it does not replay site A's.
    expect(onB.status).toBe(201);
    expect((onB.body.data as { id: string }).id).not.toBe((onA.body.data as { id: string }).id);
    expect(await prisma.order.count()).toBe(2);
  });
});

describe('provider callbacks — invalid state is rejected and never settles a payment', () => {
  it('rejects a bKash callback whose state does not match a stored payment', async () => {
    const result = await call('payments/bkash/callback?state=forged-state-value&paymentID=forged&status=success&signature=forged', {});
    expect(result.status).not.toBe(200);
    expect(await prisma.ecommercePayment.count({ where: { status: 'PAID' } })).toBe(0);
  });

  it('rejects a bKash callback with no parameters at all', async () => {
    const result = await call('payments/bkash/callback', {});
    expect(result.status).not.toBe(200);
    expect(await prisma.ecommercePayment.count({ where: { status: 'PAID' } })).toBe(0);
  });

  it('rejects an SSLCommerz callback and IPN with forged values', async () => {
    const callback = await call('payments/sslcommerz/callback?state=forged-state&tran_id=FORGED&val_id=forged&status=VALID', {});
    const ipn = await call('payments/sslcommerz/ipn', { method: 'POST', body: { tran_id: 'FORGED', val_id: 'forged', status: 'VALID', amount: '900.00', currency: 'BDT' } });
    expect(callback.status).not.toBe(200);
    expect(ipn.status).not.toBe(200);
    expect(await prisma.ecommercePayment.count({ where: { status: 'PAID' } })).toBe(0);
  });

  it('does not let a browser-supplied API key or customer session authenticate a provider callback', async () => {
    // Supplying a perfectly valid site key must not change how the callback is
    // treated — it is guarded by provider state and verification, not by API keys.
    const result = await call('payments/bkash/callback?state=forged&paymentID=forged&status=success&signature=forged', { key: keyA });
    expect(result.status).not.toBe(200);
    expect(await prisma.ecommercePayment.count({ where: { status: 'PAID' } })).toBe(0);
  });

  it('refuses to start a bKash or SSLCommerz checkout when the gateway is not configured', async () => {
    const body = {
      items: [{ stockItemId: stockItemA, quantity: 1 }], customerName: 'Gateway Buyer', customerPhone: '01712345678',
      deliveryAddress: '1 Road', deliveryDistrict: 'Bogura', returnUrl: 'https://shop.example.test/complete',
    };
    const bkash = await call('payments/bkash', { method: 'POST', key: keyA, body, headers: { 'idempotency-key': 'gateway-bkash-1' } });
    const sslcommerz = await call('payments/sslcommerz', { method: 'POST', key: keyA, body, headers: { 'idempotency-key': 'gateway-ssl-1' } });
    expect(bkash.status).not.toBe(200);
    expect(sslcommerz.status).not.toBe(200);
    expect(await prisma.ecommercePayment.count()).toBe(0);
  });
});

describe('public tracking keys — restricted to intended events and origins', () => {
  async function seedTrackingKey(siteId: string, publicBaseUrl: string | null) {
    const key = `ec_track_${randomBytes(32).toString('base64url')}`;
    await prisma.ecommerceSite.update({ where: { id: siteId }, data: { publicBaseUrl } });
    // The publishable tracking key is stored only as a hash on the site's
    // analytics configuration. There is no separate enable flag: a null
    // `publicTokenHash` is what disables browser tracking.
    await prisma.ecommerceAnalyticsConfig.upsert({
      where: { siteId },
      create: { siteId, publicTokenHash: sha256(key) },
      update: { publicTokenHash: sha256(key) },
    });
    return key;
  }

  it('rejects a purchase event sent with a browser tracking key', async () => {
    const key = await seedTrackingKey(siteA, 'https://shop.example.test');
    const result = await call('tracking/events', {
      method: 'POST', key: readOnlyKeyA,
      headers: { 'x-ecommerce-public-tracking-key': key, origin: 'https://shop.example.test' },
      body: { eventName: 'Purchase', eventId: 'evt_1', pageUrl: 'https://shop.example.test/thanks', value: '900.00' },
    });
    expect(result.status).not.toBe(200);
  });

  it('rejects a browser tracking key used from a different origin', async () => {
    const key = await seedTrackingKey(siteA, 'https://shop.example.test');
    const result = await call('tracking/events', {
      method: 'POST', key: readOnlyKeyA,
      headers: { 'x-ecommerce-public-tracking-key': key, origin: 'https://attacker.example.test' },
      body: { eventName: 'PageView', eventId: 'evt_2', pageUrl: 'https://attacker.example.test/' },
    });
    expect(result.status).not.toBe(200);
  });

  it('fails closed when the site has no configured storefront URL', async () => {
    const key = await seedTrackingKey(siteA, null);
    const result = await call('tracking/events', {
      method: 'POST', key: readOnlyKeyA,
      headers: { 'x-ecommerce-public-tracking-key': key, origin: 'https://shop.example.test' },
      body: { eventName: 'PageView', eventId: 'evt_3', pageUrl: 'https://shop.example.test/' },
    });
    expect(result.status).not.toBe(200);
  });

  it('cannot use a browser tracking key to reach an authenticated operation', async () => {
    const key = await seedTrackingKey(siteA, 'https://shop.example.test');
    const result = await call('orders', { headers: { 'x-ecommerce-public-tracking-key': key, origin: 'https://shop.example.test' } });
    expect(result.status).toBe(401);
  });
});

describe('response hygiene — no secrets or cross-site data in responses', () => {
  it('never returns a credential secret or hash', async () => {
    for (const path of ['site', 'config', 'catalog/products', 'payments/methods', 'shipping/methods', 'pages', 'banners']) {
      const result = await call(path, { key: keyA });
      const serialized = JSON.stringify(result.body);
      expect(serialized, path).not.toMatch(/ec_(live|test|feed|track)_[A-Za-z0-9_-]{10,}/);
      expect(serialized, path).not.toMatch(/secretHash|secretCiphertext|tokenHash|passwordHash/);
      expect(serialized, path).not.toContain(keyA);
    }
  });

  it('never exposes store identities or internal stock buckets', async () => {
    const result = await call('catalog/products', { key: keyA });
    const serialized = JSON.stringify(result.body);
    expect(serialized).not.toContain(storeA);
    expect(serialized).not.toMatch(/BOOKED|DAMAGED|IN_TRANSIT|costPrice|supplier/);
  });

  it('never leaks another site’s identity in an error response', async () => {
    const result = await call(`catalog/products/${productB}`, { key: keyA });
    expect(result.status).toBe(404);
    expect(JSON.stringify(result.body)).not.toContain(siteB);
  });
});
