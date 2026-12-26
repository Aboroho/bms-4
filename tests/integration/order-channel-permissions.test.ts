import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createCategory, createStore, createUserContext, resetDatabase, stockIn as seedStockIn, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/server';
import { createOrder } from '@/features/orders/server';
import { loadUser, type SessionUser } from '@/lib/auth/session';
import { ORDER_CHANNELS, ORDER_CHANNEL_PERMISSIONS, type OrderChannel } from '@/features/orders/domain/channels';

/*
 * Configurable order channels: `orders.create` opens the creation surface,
 * and each channel additionally needs its own capability in the TARGET store.
 * These tests drive the real command the way a modified browser request
 * would — building inputs directly — so they prove the server, not the form,
 * is what refuses an unauthorised channel.
 */

let prisma: PrismaClient;
let admin: Awaited<ReturnType<typeof createUserContext>>;
let storeA: string;
let storeB: string;
let stockItemId: string;

async function makeProduct(title: string): Promise<string> {
  const category = await createCategory(prisma);
  const { id } = await createProduct(admin, {
    title,
    baseSku: unique('CHN').toUpperCase(),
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
    variants: [{ sku: unique('VAR').toUpperCase(), label: null, attributeValueIds: {}, sellingPrice: '1000.00', cost: '600.00', isActive: true }],
  });
  return (await prisma.stockItem.findFirstOrThrow({ where: { productId: id } })).id;
}

function orderInput(storeId: string, channel: OrderChannel) {
  return {
    storeId,
    channel,
    orderDate: '',
    customerId: null,
    customerName: unique('Buyer'),
    customerPhone: '01712345678',
    customerAltPhone: null,
    saveCustomer: false,
    internalNote: null,
    deliveryAddress: '12 Test Road',
    deliveryDistrict: 'Bogura',
    deliveryUpazila: 'Sadar',
    deliveryNote: null,
    lines: [{ stockItemId, quantity: 1, unitPrice: '1000.00', discountType: null as null, discountValue: null as null }],
    deliveryCharge: '60.00',
    orderDiscountType: null as null,
    orderDiscountValue: null as null,
    amountPaid: null as null,
    idempotencyKey: unique('order-create'),
  };
}

/** A dashboard user whose store role directly holds orders.create + the given channels. */
async function channelUser(channels: OrderChannel[], storeIds: string[]): Promise<SessionUser> {
  return createUserContext(prisma, {
    permissions: ['orders.view', 'orders.create', ...channels.map((channel) => ORDER_CHANNEL_PERMISSIONS[channel])],
    storeIds,
  });
}

async function permissionRows(keys: string[], scope: 'GLOBAL' | 'STORE') {
  const rows = await Promise.all(
    keys.map((key) =>
      prisma.permission.upsert({
        where: { key },
        update: {},
        create: { key, label: key, group: 'Test', scope, riskLevel: 'STANDARD' },
      }),
    ),
  );
  return rows.map((row) => ({ permissionId: row.id }));
}

/**
 * A user with a DIFFERENT store role per store: `orders.create` everywhere,
 * but only the listed channel capabilities at each store. Built with verbatim
 * direct grants (the way a real Store Role looks) and loaded through the
 * production session loader, so effective sets derive exactly as live.
 */
async function perStoreChannelUser(channelsByStore: Record<string, OrderChannel[]>): Promise<SessionUser> {
  const globalRole = await prisma.role.create({
    data: {
      name: unique('GlobalRole'),
      scope: 'GLOBAL',
      rolePermissions: { create: await permissionRows(['products.lookup', 'customers.lookup'], 'GLOBAL') },
    },
  });
  const assignments: Array<{ storeId: string; roleId: string }> = [];
  for (const [storeId, channels] of Object.entries(channelsByStore)) {
    const role = await prisma.role.create({
      data: {
        name: unique('StoreRole'),
        scope: 'STORE',
        rolePermissions: {
          create: await permissionRows(
            ['orders.view', 'orders.create', 'inventory.stock.view', ...channels.map((channel) => ORDER_CHANNEL_PERMISSIONS[channel])],
            'STORE',
          ),
        },
      },
    });
    assignments.push({ storeId, roleId: role.id });
  }
  const user = await prisma.user.create({
    data: {
      name: 'Per Store User',
      email: `${unique('perstore')}@example.test`,
      username: unique('perstore'),
      globalRoleId: globalRole.id,
      storeRoleAssignments: { create: assignments },
    },
    select: { id: true },
  });
  const loaded = await loadUser(user.id);
  if (!loaded) throw new Error('test user missing');
  return { ...loaded, activeStoreId: storeA };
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
  storeA = (await createStore(prisma, undefined, { defaultDeliveryCharge: '60.00' })).id;
  storeB = (await createStore(prisma, undefined, { defaultDeliveryCharge: '60.00' })).id;
  stockItemId = await makeProduct(unique('Channel item'));
  await seedStockIn(prisma, { storeId: storeA, stockItemId, quantity: 50, actorName: admin.name });
  await seedStockIn(prisma, { storeId: storeB, stockItemId, quantity: 50, actorName: admin.name });
});

describe('channel permission mapping', () => {
  it('maps every supported channel to its own STORE capability', () => {
    expect([...ORDER_CHANNELS].sort()).toEqual(['FACEBOOK', 'IN_STORE', 'OTHER', 'WEBSITE']);
    expect(ORDER_CHANNEL_PERMISSIONS).toEqual({
      FACEBOOK: 'orders.create.facebook',
      IN_STORE: 'orders.create.in_store',
      OTHER: 'orders.create.other',
      WEBSITE: 'orders.create.website',
    });
  });
});

describe('server-side channel enforcement', () => {
  it('allows only the granted channel for a single-channel user', async () => {
    const user = await channelUser(['FACEBOOK'], [storeA]);
    const created = await createOrder(user, orderInput(storeA, 'FACEBOOK'));
    expect(created.code).toContain('ORD-');
    await expect(createOrder(user, orderInput(storeA, 'IN_STORE'))).rejects.toThrow(
      'You do not have permission to create In store orders at this store.',
    );
    await expect(createOrder(user, orderInput(storeA, 'OTHER'))).rejects.toThrow(
      'You do not have permission to create Other orders at this store.',
    );
    await expect(createOrder(user, orderInput(storeA, 'WEBSITE'))).rejects.toThrow(
      'You do not have permission to create Website orders at this store.',
    );
  });

  it('allows every channel — including manual Website — when all four are granted', async () => {
    const user = await channelUser([...ORDER_CHANNELS], [storeA]);
    for (const channel of ORDER_CHANNELS) {
      const created = await createOrder(user, orderInput(storeA, channel));
      const order = await prisma.order.findUniqueOrThrow({
        where: { id: created.id },
        select: { channel: true, ecommerceOrder: { select: { id: true } } },
      });
      expect(order.channel).toBe(channel);
      if (channel === 'WEBSITE') {
        // A manually entered website order carries no Ecommerce-site link: the
        // website permission is what authorised it, not an integration.
        expect(order.ecommerceOrder).toBeNull();
      }
    }
  });

  it('rejects every channel when the role holds orders.create but no channel capability', async () => {
    const user = await channelUser([], [storeA]);
    for (const channel of ORDER_CHANNELS) {
      await expect(createOrder(user, orderInput(storeA, channel))).rejects.toMatchObject({ name: 'ForbiddenError' });
    }
  });

  it('checks the capability against the target store, not the selected store', async () => {
    const user = await perStoreChannelUser({ [storeA]: ['FACEBOOK'], [storeB]: [] });
    // Facebook is granted at store A only.
    await expect(createOrder(user, orderInput(storeA, 'FACEBOOK'))).resolves.toMatchObject({ code: expect.stringContaining('ORD-') });
    await expect(createOrder(user, orderInput(storeB, 'FACEBOOK'))).rejects.toThrow(
      'You do not have permission to create Facebook orders at this store.',
    );
    // And In store is granted nowhere for this user, whichever store is active.
    await expect(createOrder(user, orderInput(storeA, 'IN_STORE'))).rejects.toThrow(
      'You do not have permission to create In store orders at this store.',
    );
  });

  it('still refuses a store the user is not assigned to at all', async () => {
    const user = await channelUser([...ORDER_CHANNELS], [storeA]);
    await expect(createOrder(user, orderInput(storeB, 'FACEBOOK'))).rejects.toThrow(
      'You are not assigned to that store for order creation.',
    );
  });

  it('lets an authenticated Ecommerce placement through without any dashboard channel capability', async () => {
    // The integration is the authority for its own orders: the channel is
    // forced to WEBSITE by the credential-bound context, and no dashboard
    // permission is consulted.
    const site = await prisma.ecommerceSite.create({
      data: { name: 'Channel Test Storefront', slug: unique('site') },
      select: { id: true },
    });
    const actor = await channelUser([], [storeA]);
    const created = await createOrder(actor, orderInput(storeA, 'WEBSITE'), undefined, { siteId: site.id });
    const order = await prisma.order.findUniqueOrThrow({
      where: { id: created.id },
      select: { channel: true, ecommerceOrder: { select: { siteId: true } } },
    });
    expect(order.channel).toBe('WEBSITE');
    expect(order.ecommerceOrder?.siteId).toBe(site.id);
  });
});
