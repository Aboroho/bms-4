import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';

import { createTestClient } from './setup';
import { createCategory, createStore, createUserContext, resetDatabase, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/server';
import type {
  CellValue,
  SpreadsheetBatchMutation,
  SpreadsheetService,
  WorksheetInfo,
} from '@/features/integrations/domain/service-contracts';
import {
  countHistoricalOrders,
  getSpreadsheetSyncManagerData,
  processOrderSpreadsheetOutbox,
  removeDestination,
  retryFailedSync,
  saveDestination,
  triggerHistoricalSync,
  type SpreadsheetServiceResolver,
} from '@/features/order-spreadsheet-sync/server';

/**
 * Order -> Google Sheets synchronization against the real database and the
 * real worker, with an in-memory SpreadsheetService replacing Google.
 * Covers: trigger enqueue gating/coalescing, append-once/update-in-place,
 * duplicate-code conflicts (no writes), order-code changes, independent
 * multi-workbook failure + targeted retry, historical backfill, permission
 * and store isolation, and row-preserving destination removal.
 */

// ---------------------------------------------------------------------------
// In-memory spreadsheet fake
// ---------------------------------------------------------------------------

function columnToIndex(letters: string): number {
  let value = 0;
  for (const ch of letters) value = value * 26 + (ch.charCodeAt(0) - 64);
  return value - 1;
}

function parseRange(range: string): { title: string; col: number; row: number } {
  const match = range.match(/^(?:'((?:[^']|'')+)'|([^!]+))!([A-Z]+)(\d+)?(?::([A-Z]+)(\d+)?)?$/);
  if (!match) throw new Error(`FakeSheets cannot parse range: ${range}`);
  const title = (match[1] ?? match[2] ?? '').replace(/''/g, "'");
  return {
    title,
    col: columnToIndex(match[3]!),
    row: match[4] ? Number(match[4]) : 1,
  };
}

class FakeSheets implements SpreadsheetService {
  applyCalls = 0;
  readCalls = 0;
  failNextApplyWith: unknown = null;
  private grids = new Map<string, CellValue[][]>();

  constructor(
    private spreadsheetId: string,
    private title: string,
    private worksheets: WorksheetInfo[],
    seedRows: CellValue[][] = [],
  ) {
    this.grids.set(worksheets[0]?.title ?? 'Orders', seedRows.map((row) => [...row]));
  }

  grid(title = 'Orders'): CellValue[][] {
    return this.grids.get(title) ?? [];
  }

  seed(title: string, rows: CellValue[][]): void {
    this.grids.set(title, rows.map((row) => [...row]));
  }

  private rows(spreadsheetId: string, title: string): CellValue[][] {
    if (spreadsheetId !== this.spreadsheetId) throw Object.assign(new Error('Not found'), { providerStatus: 404 });
    let rows = this.grids.get(title);
    if (!rows) {
      rows = [];
      this.grids.set(title, rows);
    }
    return rows;
  }

  async getSpreadsheetMetadata(spreadsheetId: string) {
    if (spreadsheetId !== this.spreadsheetId) throw Object.assign(new Error('Not found'), { providerStatus: 404 });
    return { spreadsheetId: this.spreadsheetId, title: this.title, worksheets: this.worksheets };
  }

  async listWorksheets(spreadsheetId: string) {
    return (await this.getSpreadsheetMetadata(spreadsheetId)).worksheets;
  }

  async createSpreadsheet(): Promise<never> {
    throw new Error('not implemented in fake');
  }

  async readRange(request: { spreadsheetId: string; range: string }) {
    const { title, col, row } = parseRange(request.range);
    const rows = this.rows(request.spreadsheetId, title);
    const values: CellValue[][] = [];
    for (let r = row - 1; r < rows.length; r += 1) values.push([rows[r]?.[col] ?? null]);
    return { range: request.range, values };
  }

  async readRanges(request: { spreadsheetId: string; ranges: string[] }) {
    this.readCalls += 1;
    const out = [];
    for (const range of request.ranges) out.push(await this.readRange({ spreadsheetId: request.spreadsheetId, range }));
    return out;
  }

  async writeRange(request: { spreadsheetId: string; range: string; values: CellValue[][] }) {
    const { title, col, row } = parseRange(request.range);
    const rows = this.rows(request.spreadsheetId, title);
    request.values.forEach((line, lineIndex) => {
      const target = row - 1 + lineIndex;
      while (rows.length <= target) rows.push([]);
      line.forEach((cell, cellIndex) => {
        rows[target]![col + cellIndex] = cell;
      });
    });
  }

  async appendRows(request: { spreadsheetId: string; range: string; values: CellValue[][] }) {
    const { title } = parseRange(request.range);
    const rows = this.rows(request.spreadsheetId, title);
    for (const line of request.values) rows.push([...line]);
  }

  async applyBatchMutations(request: { spreadsheetId: string; mutations: SpreadsheetBatchMutation[] }) {
    this.applyCalls += 1;
    if (this.failNextApplyWith) {
      const failure = this.failNextApplyWith;
      this.failNextApplyWith = null;
      throw failure;
    }
    for (const mutation of request.mutations) {
      const rows = this.rows(request.spreadsheetId, mutation.worksheetTitle);
      if (mutation.type === 'updateRow') {
        const target = mutation.row - 1;
        while (rows.length <= target) rows.push([]);
        for (const cell of mutation.cells) rows[target]![cell.columnIndex] = cell.value;
      } else {
        // Emulate spreadsheets.values.append: search for the table starting
        // at the anchored first data row and append after its last row.
        const line: CellValue[] = Array.from({ length: mutation.startColumnIndex }, () => '');
        line.push(...mutation.values);
        const anchor = Math.max(0, (mutation.startRow ?? 1) - 1);
        let target = anchor;
        for (let r = rows.length - 1; r >= anchor; r -= 1) {
          const row = rows[r]!;
          const hasValue = row.some(
            (cell, index) => index >= mutation.startColumnIndex && cell !== null && cell !== '' && cell !== undefined,
          );
          if (hasValue) {
            target = r + 1;
            break;
          }
        }
        while (rows.length <= target) rows.push([]);
        rows[target] = line;
      }
    }
  }

  async clearRange(): Promise<void> {}

  async exportSpreadsheet(): Promise<never> {
    throw new Error('not implemented in fake');
  }
}

function ordersWorksheet(): WorksheetInfo {
  return { sheetId: 0, title: 'Orders', index: 0, rowCount: 1000, columnCount: 26 };
}

const MAPPINGS = [
  { columnIndex: 0, template: '{{order.code}}' },
  { columnIndex: 1, template: '{{customer.name}}' },
  { columnIndex: 2, template: '{{order.status}}' },
  { columnIndex: 3, template: '{{financial.collectable}}' },
];

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

let prisma: PrismaClient;
let admin: Awaited<ReturnType<typeof createUserContext>>;
let stockItemId: string;

async function makeProduct(): Promise<string> {
  const category = await createCategory(prisma);
  const { id } = await createProduct(admin, {
    title: unique('Sheet product'),
    baseSku: unique('SH-SKU').toUpperCase(),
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
    variants: [
      {
        sku: unique('SH-VAR').toUpperCase(),
        label: null,
        attributeValueIds: {},
        sellingPrice: '1000.00',
        cost: '600.00',
        isActive: true,
      },
    ],
  });
  return (await prisma.stockItem.findFirstOrThrow({ where: { productId: id } })).id;
}

async function makeOrder(storeId: string, customerName = 'Sheet Customer') {
  const code = unique('ORD').toUpperCase();
  const order = await prisma.order.create({
    data: {
      code,
      storeId,
      orderDate: new Date('2026-12-20T00:00:00.000Z'),
      customerName,
      customerPhone: '01712345678',
      status: 'PENDING',
      courierStatus: 'NOT_BOOKED',
      grossAmount: '1000.00',
      deliveryCharge: '60.00',
      lines: {
        create: {
          stockItemId,
          productTitle: 'Sheet product',
          sku: unique('SH-LINE').toUpperCase(),
          productType: 'REGULAR',
          listPrice: '1000.00',
          quantity: 1,
          unitPrice: '1000.00',
          lineTotal: '1000.00',
          productCostSnapshot: '600.00',
          status: 'PENDING',
        },
      },
    },
    select: { id: true, code: true },
  });
  return order;
}

async function enableDestinationDirectly(
  storeId: string,
  input: {
    connectionId?: string;
    spreadsheetId?: string;
    worksheetId?: number;
    worksheetTitle?: string;
    isEnabled?: boolean;
    headerRow?: number;
    dataStartRow?: number;
  } = {},
) {
  const connectionId = input.connectionId ?? 'conn-a';
  const spreadsheetId = input.spreadsheetId ?? 'wb-a';
  const profile = await prisma.orderSpreadsheetProfile.upsert({
    where: { storeId },
    create: { storeId, enabled: true, createdById: admin.id },
    update: { enabled: true },
    select: { id: true },
  });
  return prisma.orderSpreadsheetDestination.create({
    data: {
      profileId: profile.id,
      connectionId,
      spreadsheetId,
      spreadsheetTitle: `Book ${input.spreadsheetId}`,
      worksheetId: input.worksheetId ?? 0,
      worksheetTitle: input.worksheetTitle ?? 'Orders',
      headerRow: input.headerRow ?? 1,
      dataStartRow: input.dataStartRow ?? 2,
      matchingColumnIndex: 0,
      mappings: MAPPINGS,
      isEnabled: input.isEnabled ?? true,
    },
    select: { id: true },
  });
}

function resolverFor(fakes: Record<string, FakeSheets>): SpreadsheetServiceResolver {
  return async ({ connectionId }) => {
    const fake = fakes[connectionId];
    if (!fake) throw Object.assign(new Error('Unknown connection'), { providerStatus: 404 });
    return fake;
  };
}

async function outboxRow(orderId: string, scopeKey = '') {
  return prisma.orderSpreadsheetSyncOutbox.findUnique({
    where: { orderId_scopeKey: { orderId, scopeKey } },
  });
}

// ---------------------------------------------------------------------------
// Suite
// ---------------------------------------------------------------------------

beforeAll(async () => {
  prisma = createTestClient();
});

beforeEach(async () => {
  await resetDatabase(prisma);
  admin = await createUserContext(prisma, { isSuperAdmin: true });
  stockItemId = await makeProduct();
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe('trigger enqueue gating', () => {
  it('queues order changes only while an enabled destination exists, coalescing generations', async () => {
    const store = await createStore(prisma);
    const destination = await enableDestinationDirectly(store.id);

    const order = await makeOrder(store.id);
    const first = await outboxRow(order.id);
    expect(first?.isPending).toBe(true);
    // Order + line inserts in one creation enqueue exactly one coalesced row;
    // generation is >= 1 (both triggers fire inside the creation transaction).
    const generationAfterCreate = first!.generation;
    expect(generationAfterCreate).toBeGreaterThanOrEqual(BigInt(1));

    await prisma.order.update({ where: { id: order.id }, data: { customerName: 'Renamed' } });
    expect((await outboxRow(order.id))?.generation).toBe(generationAfterCreate + BigInt(1));

    await prisma.orderSpreadsheetDestination.update({
      where: { id: destination.id },
      data: { isEnabled: false },
    });
    await prisma.order.update({ where: { id: order.id }, data: { customerName: 'Renamed Again' } });
    expect((await outboxRow(order.id))?.generation).toBe(generationAfterCreate + BigInt(1));

    // A store without a destination never queues.
    const otherStore = await createStore(prisma);
    const otherOrder = await makeOrder(otherStore.id);
    expect(await outboxRow(otherOrder.id)).toBeNull();
  });
});

describe('worker append/update', () => {
  it('appends a new order once via the save command config, then updates in place', async () => {
    const store = await createStore(prisma);
    const fake = new FakeSheets('wb-a', 'Book wb-a', [ordersWorksheet()], [['Order code', 'Customer', 'Status', 'Collectable']]);
    const saved = await saveDestination(
      admin,
      {
        storeId: store.id,
        connectionId: 'conn-a',
        spreadsheetId: 'wb-a',
        worksheetId: 0,
        headerRow: 1,
        dataStartRow: 2,
        matchingColumnIndex: 0,
        mappings: MAPPINGS,
      },
      { service: fake },
    );
    expect(saved.worksheetTitle).toBe('Orders');

    const order = await makeOrder(store.id, 'First Buyer');
    const resolver = resolverFor({ 'conn-a': fake });
    const firstRun = await processOrderSpreadsheetOutbox({ limit: 10, resolveService: resolver });
    expect(firstRun.completed).toBe(1);
    expect(fake.grid()).toHaveLength(2);
    expect(fake.grid()[1]!.slice(0, 2)).toEqual([order.code, 'First Buyer']);
    expect(typeof fake.grid()[1]![3]).toBe('number'); // native money value, written RAW

    const state = await prisma.orderSpreadsheetSyncState.findUnique({
      where: { destinationId_orderId: { destinationId: saved.id, orderId: order.id } },
    });
    expect(state?.lastSyncedOrderCode).toBe(order.code);
    expect(state?.lastError).toBeNull();

    // No changes: nothing is claimed, nothing is re-appended.
    const callsAfterSync = fake.applyCalls;
    await processOrderSpreadsheetOutbox({ limit: 10, resolveService: resolver });
    expect(fake.applyCalls).toBe(callsAfterSync);

    await prisma.order.update({ where: { id: order.id }, data: { customerName: 'Second Buyer' } });
    await processOrderSpreadsheetOutbox({ limit: 10, resolveService: resolver });
    expect(fake.grid()).toHaveLength(2);
    expect(fake.grid()[1]!.slice(0, 2)).toEqual([order.code, 'Second Buyer']);
  });

  it('syncs cancellation as a normal in-place update', async () => {
    const store = await createStore(prisma);
    await enableDestinationDirectly(store.id);
    const fake = new FakeSheets('wb-a', 'Book wb-a', [ordersWorksheet()], [['Order code', 'Customer', 'Status', 'Collectable']]);
    const resolver = resolverFor({ 'conn-a': fake });
    const order = await makeOrder(store.id);
    await processOrderSpreadsheetOutbox({ limit: 10, resolveService: resolver });
    const statusBefore = fake.grid()[1]![2];

    await prisma.order.update({ where: { id: order.id }, data: { status: 'CANCELLED', cancelReason: 'Customer asked' } });
    await processOrderSpreadsheetOutbox({ limit: 10, resolveService: resolver });
    expect(fake.grid()).toHaveLength(2);
    expect(fake.grid()[1]![2]).not.toBe(statusBefore);
    expect(String(fake.grid()[1]![2])).toContain('ancel');
  });
});

describe('conflicts and code changes', () => {
  it('writes nothing and records a conflict when the code appears twice in the sheet', async () => {
    const store = await createStore(prisma);
    const destination = await enableDestinationDirectly(store.id);
    const order = await makeOrder(store.id);
    const fake = new FakeSheets('wb-a', 'Book wb-a', [ordersWorksheet()], [
      ['Order code', 'Customer', 'Status', 'Collectable'],
      [order.code, 'Duplicate One', 'Pending', 1],
      [order.code, 'Duplicate Two', 'Pending', 2],
    ]);
    const result = await processOrderSpreadsheetOutbox({ limit: 10, resolveService: resolverFor({ 'conn-a': fake }) });
    expect(result.conflicts).toBe(1);
    expect(fake.applyCalls).toBe(0);
    expect(fake.grid()).toHaveLength(3);

    const log = await prisma.orderSpreadsheetSyncLog.findFirst({
      where: { destinationId: destination.id, outcome: 'CONFLICT' },
    });
    expect(log?.errorCode).toBe('DUPLICATE_ORDER_CODE');
    const state = await prisma.orderSpreadsheetSyncState.findUnique({
      where: { destinationId_orderId: { destinationId: destination.id, orderId: order.id } },
    });
    expect(state?.lastError).toContain(order.code);
  });

  it('updates the previously synced row after an order-code change', async () => {
    const store = await createStore(prisma);
    await enableDestinationDirectly(store.id);
    const fake = new FakeSheets('wb-a', 'Book wb-a', [ordersWorksheet()], [['Order code', 'Customer', 'Status', 'Collectable']]);
    const resolver = resolverFor({ 'conn-a': fake });
    const order = await makeOrder(store.id);
    await processOrderSpreadsheetOutbox({ limit: 10, resolveService: resolver });
    expect(fake.grid()[1]![0]).toBe(order.code);

    const newCode = unique('ORD').toUpperCase();
    await prisma.order.update({ where: { id: order.id }, data: { code: newCode } });
    await processOrderSpreadsheetOutbox({ limit: 10, resolveService: resolver });
    expect(fake.grid()).toHaveLength(2);
    expect(fake.grid()[1]![0]).toBe(newCode);
  });
});

describe('independent destinations and targeted retry', () => {
  it('isolates a failing workbook and never repeats the successful one on retry', async () => {
    const store = await createStore(prisma);
    await enableDestinationDirectly(store.id, { connectionId: 'conn-a', spreadsheetId: 'wb-a' });
    await enableDestinationDirectly(store.id, { connectionId: 'conn-b', spreadsheetId: 'wb-b' });
    const fakeA = new FakeSheets('wb-a', 'Book wb-a', [ordersWorksheet()], [['Order code', 'Customer', 'Status', 'Collectable']]);
    const fakeB = new FakeSheets('wb-b', 'Book wb-b', [ordersWorksheet()], [['Order code', 'Customer', 'Status', 'Collectable']]);
    fakeB.failNextApplyWith = Object.assign(new Error('Quota exceeded'), { providerStatus: 429 });
    const resolver = resolverFor({ 'conn-a': fakeA, 'conn-b': fakeB });

    const order = await makeOrder(store.id);
    const first = await processOrderSpreadsheetOutbox({ limit: 10, resolveService: resolver });
    expect(first.failed).toBe(1);
    expect(fakeA.grid()).toHaveLength(2);
    expect(fakeB.grid()).toHaveLength(1); // header only — nothing written
    const failureLog = await prisma.orderSpreadsheetSyncLog.findFirst({ where: { outcome: 'FAILURE' } });
    expect(failureLog?.errorCode).toBe('RATE_LIMITED');

    const retried = await retryFailedSync(admin, { storeId: store.id });
    expect(retried.requeued).toBe(1);
    const aCalls = fakeA.applyCalls;
    await processOrderSpreadsheetOutbox({ limit: 10, resolveService: resolver });
    expect(fakeB.grid()).toHaveLength(2);
    expect(fakeB.grid()[1]![0]).toBe(order.code);
    expect(fakeA.applyCalls).toBe(aCalls); // successful destination not repeated
    expect(fakeA.grid()).toHaveLength(2);
  });
});

describe('historical backfill', () => {
  it('queues pre-existing orders explicitly and fills their rows', async () => {
    const store = await createStore(prisma);
    const first = await makeOrder(store.id, 'Early One');
    const second = await makeOrder(store.id, 'Early Two');
    expect(await outboxRow(first.id)).toBeNull();

    await enableDestinationDirectly(store.id);
    expect(await countHistoricalOrders(admin, { storeId: store.id })).toBe(2);
    const triggered = await triggerHistoricalSync(admin, { storeId: store.id });
    expect(triggered.enqueued).toBe(2);

    const fake = new FakeSheets('wb-a', 'Book wb-a', [ordersWorksheet()], [['Order code', 'Customer', 'Status', 'Collectable']]);
    await processOrderSpreadsheetOutbox({ limit: 10, resolveService: resolverFor({ 'conn-a': fake }) });
    const codes = fake.grid().slice(1).map((row) => row[0]);
    expect(codes).toEqual(expect.arrayContaining([first.code, second.code]));
    expect(codes).toHaveLength(2);
  });
});

describe('permissions, isolation, and removal', () => {
  it('denies management without orders.spreadsheet.manage and isolates stores', async () => {
    const storeA = await createStore(prisma);
    const storeB = await createStore(prisma);
    const limited = await createUserContext(prisma, {
      storePermissions: ['orders.view'],
      storeIds: [storeA.id],
    });
    await expect(
      getSpreadsheetSyncManagerData(limited, storeA.id),
    ).rejects.toThrow(/permission/i);
    await expect(
      saveDestination(limited, {
        storeId: storeA.id,
        connectionId: 'conn-a',
        spreadsheetId: 'wb-a',
        worksheetId: 0,
        headerRow: 1,
        dataStartRow: 2,
        matchingColumnIndex: 0,
        mappings: MAPPINGS,
      }),
    ).rejects.toThrow(/permission/i);

    const permitted = await createUserContext(prisma, {
      permissions: ['orders.spreadsheet.manage'],
      storeIds: [storeA.id],
    });
    const data = await getSpreadsheetSyncManagerData(permitted, storeA.id);
    expect(data.store.id).toBe(storeA.id);
    await expect(getSpreadsheetSyncManagerData(permitted, storeB.id)).rejects.toThrow(/permission/i);
  });

  it('removes configuration without touching spreadsheet rows', async () => {
    const store = await createStore(prisma);
    const destination = await enableDestinationDirectly(store.id);
    const fake = new FakeSheets('wb-a', 'Book wb-a', [ordersWorksheet()], [['Order code', 'Customer', 'Status', 'Collectable']]);
    await makeOrder(store.id);
    await processOrderSpreadsheetOutbox({ limit: 10, resolveService: resolverFor({ 'conn-a': fake }) });
    expect(fake.grid()).toHaveLength(2);

    await removeDestination(admin, { storeId: store.id, destinationId: destination.id });
    expect(await prisma.orderSpreadsheetDestination.findUnique({ where: { id: destination.id } })).toBeNull();
    expect(fake.grid()).toHaveLength(2); // rows stay in Google Sheets
  });
});

describe('destination-targeted historical sync and retry', () => {
  it('historical sync for one destination never writes to the other destination', async () => {
    const store = await createStore(prisma);
    const first = await makeOrder(store.id, 'Early One');
    const second = await makeOrder(store.id, 'Early Two');

    const destA = await enableDestinationDirectly(store.id, { connectionId: 'conn-a', spreadsheetId: 'wb-a' });
    const destB = await enableDestinationDirectly(store.id, { connectionId: 'conn-b', spreadsheetId: 'wb-b' });
    const fakeA = new FakeSheets('wb-a', 'Book wb-a', [ordersWorksheet()], [['Order code', 'Customer', 'Status', 'Collectable']]);
    const fakeB = new FakeSheets('wb-b', 'Book wb-b', [ordersWorksheet()], [['Order code', 'Customer', 'Status', 'Collectable']]);

    const triggered = await triggerHistoricalSync(admin, { storeId: store.id, destinationId: destB.id });
    expect(triggered.enqueued).toBe(2);
    expect(await outboxRow(first.id, destB.id)).not.toBeNull();
    expect(await outboxRow(first.id, destA.id)).toBeNull();

    await processOrderSpreadsheetOutbox({ limit: 10, resolveService: resolverFor({ 'conn-a': fakeA, 'conn-b': fakeB }) });
    expect(fakeA.grid()).toHaveLength(1); // header only — untouched
    expect(fakeB.grid().slice(1).map((row) => row[0])).toEqual(expect.arrayContaining([first.code, second.code]));
    expect(fakeB.grid()).toHaveLength(3);
  });

  it('destination-scoped retry requeues only that destination', async () => {
    const store = await createStore(prisma);
    const destA = await enableDestinationDirectly(store.id, { connectionId: 'conn-a', spreadsheetId: 'wb-a' });
    const destB = await enableDestinationDirectly(store.id, { connectionId: 'conn-b', spreadsheetId: 'wb-b' });
    const fakeA = new FakeSheets('wb-a', 'Book wb-a', [ordersWorksheet()], [['Order code', 'Customer', 'Status', 'Collectable']]);
    const fakeB = new FakeSheets('wb-b', 'Book wb-b', [ordersWorksheet()], [['Order code', 'Customer', 'Status', 'Collectable']]);
    fakeB.failNextApplyWith = Object.assign(new Error('Quota exceeded'), { providerStatus: 429 });
    const resolver = resolverFor({ 'conn-a': fakeA, 'conn-b': fakeB });

    const order = await makeOrder(store.id);
    await processOrderSpreadsheetOutbox({ limit: 10, resolveService: resolver });
    expect(fakeA.grid()).toHaveLength(2);
    expect(fakeB.grid()).toHaveLength(1);

    // The healthy destination has nothing to retry.
    expect((await retryFailedSync(admin, { storeId: store.id, destinationId: destA.id })).requeued).toBe(0);
    expect((await retryFailedSync(admin, { storeId: store.id, destinationId: destB.id })).requeued).toBe(1);

    const aCalls = fakeA.applyCalls;
    await processOrderSpreadsheetOutbox({ limit: 10, resolveService: resolver });
    expect(fakeA.applyCalls).toBe(aCalls);
    expect(fakeB.grid()[1]![0]).toBe(order.code);
  });
});

describe('worksheet ownership across stores', () => {
  it('allows one BMS store per workbook+worksheet, allows other worksheets, and allows editing your own', async () => {
    const storeA = await createStore(prisma);
    const storeB = await createStore(prisma);
    const archive: WorksheetInfo = { sheetId: 1, title: 'Archive', index: 1, rowCount: 1000, columnCount: 26 };
    const fake = new FakeSheets('wb-a', 'Book wb-a', [ordersWorksheet(), archive], [['Order code', 'Customer', 'Status', 'Collectable']]);
    const baseInput = {
      connectionId: 'conn-a',
      spreadsheetId: 'wb-a',
      headerRow: 1,
      dataStartRow: 2,
      matchingColumnIndex: 0,
      mappings: MAPPINGS,
    };

    const saved = await saveDestination(
      admin,
      { ...baseInput, storeId: storeA.id, worksheetId: 0 },
      { service: fake },
    );

    // Another store cannot claim the same worksheet.
    await expect(
      saveDestination(admin, { ...baseInput, storeId: storeB.id, worksheetId: 0 }, { service: fake }),
    ).rejects.toThrow(/another BMS store/i);

    // A different worksheet in the same workbook is fine.
    const other = await saveDestination(
      admin,
      { ...baseInput, storeId: storeB.id, worksheetId: 1 },
      { service: fake },
    );
    expect(other.worksheetTitle).toBe('Archive');

    // The owning store can edit its own destination.
    const edited = await saveDestination(
      admin,
      { ...baseInput, storeId: storeA.id, worksheetId: 0, destinationId: saved.id, mappings: MAPPINGS },
      { service: fake },
    );
    expect(edited.id).toBe(saved.id);
  });
});

describe('order-code collision safety', () => {
  it('refuses to adopt or overwrite a row BMS never synced, and parks the conflict', async () => {
    const store = await createStore(prisma);
    const destination = await enableDestinationDirectly(store.id);
    const order = await makeOrder(store.id);
    const fake = new FakeSheets('wb-a', 'Book wb-a', [ordersWorksheet()], [
      ['Order code', 'Customer', 'Status', 'Collectable'],
      [order.code, 'Someone Else', 'Pending', 1],
    ]);
    const result = await processOrderSpreadsheetOutbox({ limit: 10, resolveService: resolverFor({ 'conn-a': fake }) });
    expect(result.conflicts).toBe(1);
    expect(result.parked).toBe(1);
    expect(fake.applyCalls).toBe(0);
    expect(fake.grid()[1]![1]).toBe('Someone Else');

    const log = await prisma.orderSpreadsheetSyncLog.findFirst({
      where: { destinationId: destination.id, outcome: 'CONFLICT' },
    });
    expect(log?.errorCode).toBe('UNOWNED_ORDER_CODE');
    const outbox = await outboxRow(order.id);
    expect(outbox?.parkedAt).not.toBeNull();
    expect(outbox?.parkReason).toBe('UNOWNED_ORDER_CODE');
  });

  it('never overwrites another row when a changed code collides with an existing row', async () => {
    const store = await createStore(prisma);
    await enableDestinationDirectly(store.id);
    const fake = new FakeSheets('wb-a', 'Book wb-a', [ordersWorksheet()], [['Order code', 'Customer', 'Status', 'Collectable']]);
    const resolver = resolverFor({ 'conn-a': fake });
    const order = await makeOrder(store.id, 'Original Buyer');
    await processOrderSpreadsheetOutbox({ limit: 10, resolveService: resolver });
    expect(fake.grid()[1]![0]).toBe(order.code);

    const newCode = unique('ORD').toUpperCase();
    // Another order's row already carries the new code.
    fake.seed('Orders', [
      ['Order code', 'Customer', 'Status', 'Collectable'],
      [order.code, 'Original Buyer', 'Pending', 1],
      [newCode, 'Other Buyer', 'Pending', 2],
    ]);
    await prisma.order.update({ where: { id: order.id }, data: { code: newCode } });
    const result = await processOrderSpreadsheetOutbox({ limit: 10, resolveService: resolver });
    expect(result.conflicts).toBe(1);
    expect(fake.grid()).toHaveLength(3);
    expect(fake.grid()[1]![0]).toBe(order.code); // our row untouched
    expect(fake.grid()[2]![1]).toBe('Other Buyer'); // their row untouched

    const log = await prisma.orderSpreadsheetSyncLog.findFirst({ where: { outcome: 'CONFLICT' } });
    expect(log?.errorCode).toBe('ORDER_CODE_COLLISION');
  });

  it('parks instead of appending when our previously synced row disappeared', async () => {
    const store = await createStore(prisma);
    await enableDestinationDirectly(store.id);
    const fake = new FakeSheets('wb-a', 'Book wb-a', [ordersWorksheet()], [['Order code', 'Customer', 'Status', 'Collectable']]);
    const resolver = resolverFor({ 'conn-a': fake });
    const order = await makeOrder(store.id);
    await processOrderSpreadsheetOutbox({ limit: 10, resolveService: resolver });
    expect(fake.grid()).toHaveLength(2);

    // Someone deleted our row in Google Sheets.
    fake.seed('Orders', [
      ['Order code', 'Customer', 'Status', 'Collectable'],
      ['ORD-OTHER', 'Other Buyer', 'Pending', 5],
    ]);
    await prisma.order.update({ where: { id: order.id }, data: { customerName: 'Renamed Buyer' } });
    const result = await processOrderSpreadsheetOutbox({ limit: 10, resolveService: resolver });
    expect(result.conflicts).toBe(1);
    expect(fake.grid()).toHaveLength(2); // nothing appended over unknown contents

    const log = await prisma.orderSpreadsheetSyncLog.findFirst({ where: { outcome: 'CONFLICT' } });
    expect(log?.errorCode).toBe('SYNCED_ROW_MISSING');
  });
});

describe('failure parking and revival', () => {
  it('parks non-retryable failures, skips them on later runs, and revives on manual retry', async () => {
    const store = await createStore(prisma);
    const destination = await enableDestinationDirectly(store.id);
    const fake = new FakeSheets('wb-a', 'Book wb-a', [ordersWorksheet()], [['Order code', 'Customer', 'Status', 'Collectable']]);
    fake.failNextApplyWith = Object.assign(new Error('Forbidden'), { providerStatus: 403 });
    const resolver = resolverFor({ 'conn-a': fake });

    const order = await makeOrder(store.id);
    const first = await processOrderSpreadsheetOutbox({ limit: 10, resolveService: resolver });
    expect(first.parked).toBe(1);
    expect(fake.grid()).toHaveLength(1);

    const parked = await outboxRow(order.id);
    expect(parked?.parkedAt).not.toBeNull();
    expect(parked?.parkReason).toBe('ACCESS_DENIED');

    // Parked work is not claimed again on later runs.
    const calls = fake.applyCalls;
    const second = await processOrderSpreadsheetOutbox({ limit: 10, resolveService: resolver });
    expect(second.claimed).toBe(0);
    expect(fake.applyCalls).toBe(calls);

    // Manual retry revives the row; the (now healthy) destination syncs once.
    expect((await retryFailedSync(admin, { storeId: store.id, destinationId: destination.id })).requeued).toBe(1);
    expect((await outboxRow(order.id, destination.id))?.parkedAt).toBeNull();
    const third = await processOrderSpreadsheetOutbox({ limit: 10, resolveService: resolver });
    expect(third.completed).toBe(1);
    expect(fake.grid()).toHaveLength(2);
    expect(fake.grid()[1]![0]).toBe(order.code);
  });

  it('honors headerRow/dataStartRow: appends at the configured first data row', async () => {
    const store = await createStore(prisma);
    await enableDestinationDirectly(store.id, { headerRow: 2, dataStartRow: 3 });
    const fake = new FakeSheets('wb-a', 'Book wb-a', [ordersWorksheet()], [
      ['Weekly report notes'],
      ['Order code', 'Customer', 'Status', 'Collectable'],
    ]);
    const order = await makeOrder(store.id);
    await processOrderSpreadsheetOutbox({ limit: 10, resolveService: resolverFor({ 'conn-a': fake }) });
    expect(fake.grid()).toHaveLength(3);
    expect(fake.grid()[0]![0]).toBe('Weekly report notes');
    expect(fake.grid()[2]![0]).toBe(order.code);
  });
});
