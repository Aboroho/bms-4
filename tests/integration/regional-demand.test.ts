import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createCategory, createStore, createUserContext, resetDatabase, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/server';
import { getRegionalProductDemand } from '@/features/reports/server';

let prisma: PrismaClient;
let admin: Awaited<ReturnType<typeof createUserContext>>;
let storeA: string;
let storeB: string;
let productAId: string;
let stockItemAId: string;
let stockItemBId: string;

const RANGE = { from: '2026-01-01', to: '2026-12-31' };
const IN_RANGE = new Date('2026-06-15T12:00:00.000Z');

type SeedOrder = {
  district: string | null;
  upazila: string | null;
  storeId?: string;
  channel?: 'FACEBOOK' | 'IN_STORE';
  quantity?: number;
  lineTotal?: string;
  lineStatus?: 'DELIVERED' | 'PENDING' | 'RETURNED' | 'EXCHANGED';
  orderStatus?: 'PENDING' | 'DELIVERED' | 'CANCELLED';
  orderDate?: Date;
  stockItemId?: string;
  sku?: string;
};

let sequence = 0;
function seedData(input: SeedOrder) {
  sequence += 1;
  const orderId = randomUUID();
  const now = new Date();
  const quantity = input.quantity ?? 1;
  return {
    order: {
      id: orderId,
      code: `RD-${String(sequence).padStart(6, '0')}`,
      storeId: input.storeId ?? storeA,
      channel: input.channel ?? 'FACEBOOK',
      orderDate: input.orderDate ?? IN_RANGE,
      status: input.orderStatus ?? 'PENDING',
      customerName: 'Regional Buyer',
      deliveryDistrict: input.district,
      deliveryUpazila: input.upazila,
      createdAt: now,
      updatedAt: now,
    },
    line: {
      id: randomUUID(),
      orderId,
      stockItemId: input.stockItemId ?? stockItemAId,
      position: 0,
      productTitle: 'Regional Product',
      sku: input.sku ?? 'RD-SKU',
      productType: 'REGULAR' as const,
      listPrice: '1000.00',
      quantity,
      unitPrice: '1000.00',
      lineTotal: input.lineTotal ?? '1000.00',
      status: input.lineStatus ?? 'DELIVERED',
      createdAt: now,
      updatedAt: now,
    },
  };
}

async function seedOrders(inputs: SeedOrder[]) {
  const seeded = inputs.map(seedData);
  await prisma.order.createMany({ data: seeded.map((row) => row.order) });
  await prisma.orderLine.createMany({ data: seeded.map((row) => row.line) });
}

async function makeProduct(skuPrefix: string) {
  const category = await createCategory(prisma);
  const { id } = await createProduct(admin, {
    title: unique('RegionalProduct'),
    baseSku: unique(skuPrefix).toUpperCase(),
    productType: 'REGULAR',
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
    variants: [],
  });
  return { productId: id, stockItemId: (await prisma.stockItem.findFirstOrThrow({ where: { productId: id } })).id };
}

beforeAll(async () => {
  prisma = createTestClient();
});

afterAll(async () => {
  await prisma.$disconnect();
});

beforeEach(async () => {
  await resetDatabase(prisma);
  sequence = 0;
  admin = await createUserContext(prisma, { isSuperAdmin: true });
  storeA = (await createStore(prisma, unique('RegionStoreA'), { defaultDeliveryCharge: '60.00' })).id;
  storeB = (await createStore(prisma, unique('RegionStoreB'), { defaultDeliveryCharge: '60.00' })).id;
  const productA = await makeProduct('RDPA');
  productAId = productA.productId;
  stockItemAId = productA.stockItemId;
  stockItemBId = (await makeProduct('RDPB')).stockItemId;
});

describe('regional demand aggregation', () => {
  it('keeps district totals complete when a district has more than 200 upazilas', async () => {
    // 205 distinct upazilas in one district, each with one delivered order
    // of 2 units at 2000.00. The previous upazila-first aggregation capped
    // the row set at 200 BEFORE summing, silently losing 5 upazilas.
    await seedOrders(
      Array.from({ length: 205 }, (_, index) => ({
        district: 'AlphaDistrict',
        upazila: `Upazila-${String(index + 1).padStart(3, '0')}`,
        quantity: 2,
        lineTotal: '2000.00',
      })),
    );
    await seedOrders([
      { district: 'BetaDistrict', upazila: 'Beta-1', quantity: 7, lineTotal: '7000.00' },
      { district: 'BetaDistrict', upazila: 'Beta-2', quantity: 7, lineTotal: '7000.00' },
      { district: 'BetaDistrict', upazila: 'Beta-3', quantity: 7, lineTotal: '7000.00' },
    ]);

    const districtRows = await getRegionalProductDemand({ storeIds: [storeA] }, RANGE);
    const alpha = districtRows.find((row) => row.region === 'AlphaDistrict');
    expect(alpha).toMatchObject({
      upazila: null,
      orders: 205,
      demandUnits: 410,
      realisedUnits: 410,
      realisedRevenue: '410000.00',
    });
    const beta = districtRows.find((row) => row.region === 'BetaDistrict');
    expect(beta).toMatchObject({ orders: 3, demandUnits: 21, realisedUnits: 21, realisedRevenue: '21000.00' });

    // District totals must equal an unrestricted reference aggregation.
    expect(districtRows.reduce((total, row) => total + row.demandUnits, 0)).toBe(410 + 21);
    expect(districtRows.reduce((total, row) => total + row.orders, 0)).toBe(208);

    // Upazila mode is capped at 200 rows, ordered by demand.
    const upazilaRows = await getRegionalProductDemand({ storeIds: [storeA] }, RANGE, { groupBy: 'upazila' });
    expect(upazilaRows).toHaveLength(200);
    for (let i = 1; i < upazilaRows.length; i += 1) {
      expect(upazilaRows[i - 1]!.demandUnits).toBeGreaterThanOrEqual(upazilaRows[i]!.demandUnits);
    }
    expect(upazilaRows.every((row) => row.upazila !== null)).toBe(true);
  });

  it('sums multiple upazilas of one district in district mode and keeps them separate in upazila mode', async () => {
    await seedOrders([
      { district: 'Gamma', upazila: 'G1', quantity: 3, lineTotal: '3000.00' },
      { district: 'Gamma', upazila: 'G1', quantity: 1, lineTotal: '1000.00' },
      { district: 'Gamma', upazila: 'G2', quantity: 2, lineTotal: '2000.00' },
    ]);

    const districtRows = await getRegionalProductDemand({}, RANGE);
    expect(districtRows).toEqual([
      { region: 'Gamma', upazila: null, orders: 3, demandUnits: 6, realisedUnits: 6, realisedRevenue: '6000.00' },
    ]);

    const upazilaRows = await getRegionalProductDemand({}, RANGE, { groupBy: 'upazila' });
    expect(upazilaRows).toEqual([
      { region: 'Gamma', upazila: 'G1', orders: 2, demandUnits: 4, realisedUnits: 4, realisedRevenue: '4000.00' },
      { region: 'Gamma', upazila: 'G2', orders: 1, demandUnits: 2, realisedUnits: 2, realisedRevenue: '2000.00' },
    ]);
  });

  it('buckets missing or empty district/upazila values as Unknown', async () => {
    await seedOrders([
      { district: null, upazila: 'Somewhere', quantity: 2, lineTotal: '2000.00' },
      { district: '', upazila: '', quantity: 1, lineTotal: '1000.00' },
      { district: 'Delta', upazila: null, quantity: 4, lineTotal: '4000.00' },
    ]);

    const districtRows = await getRegionalProductDemand({}, RANGE);
    const unknown = districtRows.find((row) => row.region === 'Unknown');
    expect(unknown).toMatchObject({ orders: 2, demandUnits: 3, realisedRevenue: '3000.00' });
    expect(districtRows.find((row) => row.region === 'Delta')).toMatchObject({ orders: 1, demandUnits: 4 });

    const upazilaRows = await getRegionalProductDemand({}, RANGE, { groupBy: 'upazila' });
    expect(upazilaRows.find((row) => row.region === 'Delta')?.upazila).toBe('Unknown');
    expect(upazilaRows.find((row) => row.upazila === 'Somewhere')).toMatchObject({ region: 'Unknown', demandUnits: 2 });
  });

  it('honours date range, store scope, channel, and product filters; excludes cancelled orders', async () => {
    await seedOrders([
      { district: 'Filtered', upazila: 'InRange', quantity: 2, lineTotal: '2000.00' },
      { district: 'Filtered', upazila: 'TooOld', quantity: 5, lineTotal: '5000.00', orderDate: new Date('2025-06-15T12:00:00.000Z') },
      { district: 'Filtered', upazila: 'OtherStore', quantity: 7, lineTotal: '7000.00', storeId: storeB },
      { district: 'Filtered', upazila: 'InStoreChannel', quantity: 11, lineTotal: '11000.00', channel: 'IN_STORE' },
      { district: 'Filtered', upazila: 'OtherProduct', quantity: 13, lineTotal: '13000.00', stockItemId: stockItemBId },
      { district: 'Filtered', upazila: 'Cancelled', quantity: 17, lineTotal: '17000.00', orderStatus: 'CANCELLED' },
      // A returned line counts neither as demand nor as realised.
      { district: 'Filtered', upazila: 'ReturnedLine', quantity: 19, lineTotal: '19000.00', lineStatus: 'RETURNED' },
    ]);

    // Store + product scope, 2026: InRange (2) + InStoreChannel (11) count as
    // demand; the ReturnedLine order still counts in `orders` (the existing
    // COUNT(DISTINCT order) definition) but contributes no demand or revenue.
    const scoped = await getRegionalProductDemand({ storeIds: [storeA] }, RANGE, { productId: productAId });
    expect(scoped).toEqual([
      { region: 'Filtered', upazila: null, orders: 3, demandUnits: 13, realisedUnits: 13, realisedRevenue: '13000.00' },
    ]);

    const byChannel = await getRegionalProductDemand({ storeIds: [storeA], channel: 'IN_STORE' }, RANGE);
    expect(byChannel.find((row) => row.region === 'Filtered')).toMatchObject({ demandUnits: 11, orders: 1 });

    const wideRange = await getRegionalProductDemand({ storeIds: [storeA] }, { from: '2025-01-01', to: '2026-12-31' }, { productId: productAId });
    expect(wideRange.find((row) => row.region === 'Filtered')).toMatchObject({ orders: 4, demandUnits: 18 });

    const otherProduct = await getRegionalProductDemand({}, RANGE, { productId: 'nonexistent-product' });
    expect(otherProduct).toEqual([]);
  });

  it('keeps realised revenue exact to the cent (no float aggregation)', async () => {
    await seedOrders([
      { district: 'Precise', upazila: 'P1', quantity: 1, lineTotal: '1999.99' },
      { district: 'Precise', upazila: 'P2', quantity: 1, lineTotal: '1999.99' },
      { district: 'Precise', upazila: 'P3', quantity: 1, lineTotal: '1999.99' },
      { district: 'Precise', upazila: 'PendingLine', quantity: 3, lineTotal: '5555.55', lineStatus: 'PENDING' },
    ]);

    const rows = await getRegionalProductDemand({}, RANGE);
    expect(rows).toEqual([
      { region: 'Precise', upazila: null, orders: 4, demandUnits: 6, realisedUnits: 3, realisedRevenue: '5999.97' },
    ]);
  });
});
