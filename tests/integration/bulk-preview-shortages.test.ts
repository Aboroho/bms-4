import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createCategory, createStore, createUserContext, resetDatabase, stockIn as seedStockIn, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/server';
import { previewBulkStatus } from '@/features/orders/server';

/**
 * §10: the bulk-status preview preloads stock shortages for the whole
 * selection in one batched availability read (`stockShortagesForOrders`)
 * instead of querying per order. The preview must still classify every
 * order exactly as the per-order calculation did — PRE_ORDER lines get no
 * booking add-back, PENDING lines do — and must not fall back to the
 * per-order shortage query for any order in the selection.
 */


const shortageCalls = vi.hoisted(() => ({
  batched: 0,
  batchedOrderCounts: [] as number[],
  singles: 0,
}));

vi.mock('@/features/orders/application/queries/order-detail', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/features/orders/application/queries/order-detail')>();
  return {
    ...original,
    stockShortagesFor: async (...args: Parameters<typeof original.stockShortagesFor>) => {
      shortageCalls.singles += 1;
      return original.stockShortagesFor(...args);
    },
    stockShortagesForOrders: async (...args: Parameters<typeof original.stockShortagesForOrders>) => {
      shortageCalls.batched += 1;
      shortageCalls.batchedOrderCounts.push(args[0]?.length ?? 0);
      return original.stockShortagesForOrders(...args);
    },
  };
});

let prisma: PrismaClient;
let actor: Awaited<ReturnType<typeof createUserContext>>;
let storeId: string;
let stockItemId: string;
let sku: string;
let title: string;

beforeAll(() => {
  prisma = createTestClient();
});

afterAll(async () => {
  await prisma.$disconnect();
});

beforeEach(async () => {
  await resetDatabase(prisma);
  actor = await createUserContext(prisma, { isSuperAdmin: true });
  storeId = (await createStore(prisma)).id;
  const category = await createCategory(prisma);
  const { id } = await createProduct(actor, {
    title: unique('Shortage item'),
    baseSku: unique('SHO').toUpperCase(),
    productType: 'REGULAR',
    categoryId: category.id,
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
  });
  const item = await prisma.stockItem.findFirstOrThrow({ where: { productId: id } });
  stockItemId = item.id;
  sku = item.sku;
  title = item.title;
  // Exactly 2 units AVAILABLE; the seeded orders below book nothing.
  await seedStockIn(prisma, { storeId, stockItemId, quantity: 2, actorName: actor.name });
});

/** Seeded order with one line (defaults: PRE_ORDER order, PRE_ORDER line). */
async function seedOrder(status: 'PRE_ORDER' | 'PENDING', lineStatus: 'PRE_ORDER' | 'PENDING', quantity: number) {
  return prisma.order.create({
    data: {
      code: unique('SHO-ORD').toUpperCase(),
      storeId,
      orderDate: new Date(),
      status,
      customerName: 'Shortage buyer',
      customerPhone: '01700000000',
      lines: {
        create: [{
          stockItemId, position: 0, productTitle: title, variantLabel: null, sku,
          productType: 'REGULAR', listPrice: '500.00', quantity,
          unitPrice: '500.00', lineTotal: '500.00', status: lineStatus,
        }],
      },
    },
  });
}

describe('bulk preview shortage preloading (§10)', () => {
  it('blocks short pre-orders and passes covered pendings, with the pre-order reason', async () => {
    const shortA = await seedOrder('PRE_ORDER', 'PRE_ORDER', 5);
    const shortB = await seedOrder('PRE_ORDER', 'PRE_ORDER', 3);
    const covered = await seedOrder('PRE_ORDER', 'PRE_ORDER', 2);
    const pending = await seedOrder('PENDING', 'PENDING', 2);

    const preview = await previewBulkStatus(actor, {
      orderIds: [shortA.id, shortB.id, covered.id, pending.id],
      target: 'CONFIRMED',
    });

    expect(preview.eligible.map((entry) => entry.orderId).sort()).toEqual([covered.id, pending.id].sort());
    expect(preview.blocked.map((entry) => entry.orderId).sort()).toEqual([shortA.id, shortB.id].sort());
    for (const blocked of preview.blocked) {
      expect(blocked.reason).toMatch(/cannot leave Pre-order/);
      expect(blocked.reason).toMatch(/available/);
    }
  });

  it('loads shortages once for the whole selection instead of per order', async () => {
    shortageCalls.batched = 0;
    shortageCalls.batchedOrderCounts = [];
    shortageCalls.singles = 0;

    const small: string[] = [];
    for (let index = 0; index < 2; index += 1) small.push((await seedOrder('PENDING', 'PENDING', 1)).id);
    await previewBulkStatus(actor, { orderIds: small, target: 'CONFIRMED' });
    expect(shortageCalls).toEqual({ batched: 1, batchedOrderCounts: [2], singles: 0 });

    const large: string[] = [...small];
    for (let index = 0; index < 10; index += 1) large.push((await seedOrder('PENDING', 'PENDING', 1)).id);
    await previewBulkStatus(actor, { orderIds: large, target: 'CONFIRMED' });
    expect(shortageCalls).toEqual({ batched: 2, batchedOrderCounts: [2, 12], singles: 0 });
  });
});
