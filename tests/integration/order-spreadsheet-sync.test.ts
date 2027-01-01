import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';

import { createTestClient } from './setup';
import { createCategory, createStore, createUserContext, resetDatabase, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/server';
import type {
  CellValue,
  SpreadsheetBatchMutation,
  SpreadsheetRowDeletion,
  SpreadsheetRowInsertion,
  SpreadsheetService,
  WorksheetInfo,
} from '@/features/integrations/domain/service-contracts';
import { Client } from 'pg';

import {
  countHistoricalOrders,
  getSpreadsheetSyncManagerData,
  processOrderSpreadsheetOutbox,
  removeDestination,
  retryFailedSync,
  saveDestination,
  triggerHistoricalSync,
  tryAcquireDestinationLocks,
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
  /** Artificial latency inside apply, to widen race windows in concurrency tests. */
  applyDelayMs = 0;
  /** When set, applyBatchMutations blocks until this resolves (worker paused mid-write). */
  applyGate: Promise<void> | null = null;
  /** Invoked when an apply starts (before any gate), for test synchronization. */
  onApplyStart: (() => void) | null = null;
  /** Throw once when a mutation targets this worksheet title (partial-batch failures). */
  failOnceForWorksheetTitle: string | null = null;
  failOnceStatus = 503;
  private failOnceUsed = false;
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

  async listSpreadsheets() {
    return { spreadsheets: [], nextPageToken: null, incomplete: false };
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
    this.onApplyStart?.();
    if (this.applyGate) await this.applyGate;
    if (this.applyDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, this.applyDelayMs));
    if (this.failNextApplyWith) {
      const failure = this.failNextApplyWith;
      this.failNextApplyWith = null;
      throw failure;
    }
    for (const mutation of request.mutations) {
      if (
        !this.failOnceUsed &&
        this.failOnceForWorksheetTitle &&
        mutation.worksheetTitle === this.failOnceForWorksheetTitle
      ) {
        this.failOnceUsed = true;
        throw Object.assign(new Error('Simulated provider failure'), { providerStatus: this.failOnceStatus });
      }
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

  insertCalls = 0;
  deleteCalls = 0;

  /**
   * Structural insertions applied in the GIVEN order against the evolving
   * grid, exactly like a real spreadsheet-level batchUpdate executing its
   * requests sequentially — callers plan indices accordingly.
   */
  async insertRows(request: { spreadsheetId: string; insertions: SpreadsheetRowInsertion[] }) {
    this.insertCalls += 1;
    const titleBySheetId = new Map(this.worksheets.map((worksheet) => [worksheet.sheetId, worksheet.title]));
    for (const insertion of request.insertions) {
      const title = titleBySheetId.get(insertion.worksheetId);
      if (!title) throw Object.assign(new Error('Unknown worksheet'), { providerStatus: 400 });
      const rows = this.rows(request.spreadsheetId, title);
      const blank: CellValue[][] = Array.from({ length: insertion.rowCount }, () => []);
      rows.splice(insertion.startRowIndex, 0, ...blank);
    }
  }

  /** Structural deletions applied in the GIVEN order (callers order descending per worksheet). */
  async deleteRows(request: { spreadsheetId: string; deletions: SpreadsheetRowDeletion[] }) {
    this.deleteCalls += 1;
    const titleBySheetId = new Map(this.worksheets.map((worksheet) => [worksheet.sheetId, worksheet.title]));
    for (const deletion of request.deletions) {
      const title = titleBySheetId.get(deletion.worksheetId);
      if (!title) throw Object.assign(new Error('Unknown worksheet'), { providerStatus: 400 });
      const rows = this.rows(request.spreadsheetId, title);
      rows.splice(deletion.rowIndex, deletion.rowCount);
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

function latch() {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

async function expireOutboxLease(orderId: string, scopeKey = '') {
  await prisma.$executeRaw`UPDATE "OrderSpreadsheetSyncOutbox" SET "leaseUntil" = CURRENT_TIMESTAMP - interval '1 second' WHERE "orderId" = ${orderId} AND "scopeKey" = ${scopeKey}`;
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

const HEADER_ROW = ['Order code', 'Customer', 'Status', 'Collectable'];

describe('independent scoped generations', () => {
  it('historical generation 8 for A does not suppress a later ordinary update', async () => {
    const store = await createStore(prisma);
    const order = await makeOrder(store.id, 'Original Name');
    const destA = await enableDestinationDirectly(store.id, { connectionId: 'conn-a', spreadsheetId: 'wb-a' });
    const destB = await enableDestinationDirectly(store.id, { connectionId: 'conn-b', spreadsheetId: 'wb-b' });
    const fakeA = new FakeSheets('wb-a', 'Book wb-a', [ordersWorksheet()], [HEADER_ROW]);
    const fakeB = new FakeSheets('wb-b', 'Book wb-b', [ordersWorksheet()], [HEADER_ROW]);
    const resolver = resolverFor({ 'conn-a': fakeA, 'conn-b': fakeB });

    // Eight destination-scoped historical runs for A only.
    for (let i = 0; i < 8; i += 1) {
      await triggerHistoricalSync(admin, { storeId: store.id, destinationId: destA.id });
      await processOrderSpreadsheetOutbox({ limit: 10, resolveService: resolver });
    }
    const stateA = await prisma.orderSpreadsheetSyncState.findUnique({
      where: { destinationId_orderId: { destinationId: destA.id, orderId: order.id } },
    });
    expect(stateA?.lastSyncedScopedGeneration).toBe(BigInt(8));
    expect(stateA?.lastSyncedGeneration).toBe(BigInt(0));
    // A's historical runs never touched B.
    expect(fakeB.grid()).toHaveLength(1);
    expect(
      await prisma.orderSpreadsheetSyncState.findUnique({
        where: { destinationId_orderId: { destinationId: destB.id, orderId: order.id } },
      }),
    ).toBeNull();

    // Ordinary update: the all-destinations generation starts low (independent
    // of A's scoped generation 8) and must still synchronize everywhere.
    await prisma.order.update({ where: { id: order.id }, data: { customerName: 'Renamed Buyer' } });
    const normalRow = await outboxRow(order.id, '');
    expect(normalRow).not.toBeNull();
    expect(normalRow!.generation).toBeLessThan(BigInt(8));

    await processOrderSpreadsheetOutbox({ limit: 10, resolveService: resolver });
    expect(fakeA.grid()[1]![1]).toBe('Renamed Buyer'); // updated, not skipped
    expect(fakeB.grid()[1]![1]).toBe('Renamed Buyer'); // appended with latest data
    expect(fakeA.grid()).toHaveLength(2);
    expect(fakeB.grid()).toHaveLength(2);
  });

  it('repeated historical sync does not suppress later ordinary changes', async () => {
    const store = await createStore(prisma);
    const dest = await enableDestinationDirectly(store.id);
    const fake = new FakeSheets('wb-a', 'Book wb-a', [ordersWorksheet()], [HEADER_ROW]);
    const resolver = resolverFor({ 'conn-a': fake });
    const order = await makeOrder(store.id, 'First Name');
    await processOrderSpreadsheetOutbox({ limit: 10, resolveService: resolver });
    expect(fake.grid()[1]![1]).toBe('First Name');

    await triggerHistoricalSync(admin, { storeId: store.id, destinationId: dest.id });
    await processOrderSpreadsheetOutbox({ limit: 10, resolveService: resolver });
    await triggerHistoricalSync(admin, { storeId: store.id, destinationId: dest.id });
    await processOrderSpreadsheetOutbox({ limit: 10, resolveService: resolver });

    await prisma.order.update({ where: { id: order.id }, data: { customerName: 'Later Name' } });
    await processOrderSpreadsheetOutbox({ limit: 10, resolveService: resolver });
    expect(fake.grid()).toHaveLength(2);
    expect(fake.grid()[1]![1]).toBe('Later Name');
  });

  it('configuration change re-syncs with the new mapping instead of skipping as already synced', async () => {
    const store = await createStore(prisma);
    const dest = await enableDestinationDirectly(store.id);
    const fake = new FakeSheets('wb-a', 'Book wb-a', [ordersWorksheet()], [HEADER_ROW]);
    const resolver = resolverFor({ 'conn-a': fake });
    const order = await makeOrder(store.id, 'Sheet Customer');
    await processOrderSpreadsheetOutbox({ limit: 10, resolveService: resolver });
    expect(fake.grid()[1]![1]).toBe('Sheet Customer');

    const editedMappings = MAPPINGS.map((m) =>
      m.columnIndex === 1 ? { ...m, template: '{{customer.name}} (synced)' } : m,
    );
    await saveDestination(
      admin,
      {
        storeId: store.id,
        destinationId: dest.id,
        connectionId: 'conn-a',
        spreadsheetId: 'wb-a',
        worksheetId: 0,
        headerRow: 1,
        dataStartRow: 2,
        matchingColumnIndex: 0,
        mappings: editedMappings,
      },
      { service: fake },
    );

    await prisma.order.update({ where: { id: order.id }, data: { customerPhone: '01812345678' } });
    await processOrderSpreadsheetOutbox({ limit: 10, resolveService: resolver });
    expect(fake.grid()).toHaveLength(2);
    expect(fake.grid()[1]![1]).toBe('Sheet Customer (synced)');
  });
});

describe('concurrent workers', () => {
  it('normal and destination-scoped rows for the same order+destination never duplicate the row', async () => {
    const store = await createStore(prisma);
    const dest = await enableDestinationDirectly(store.id);
    const fake = new FakeSheets('wb-a', 'Book wb-a', [ordersWorksheet()], [HEADER_ROW]);
    const resolver = resolverFor({ 'conn-a': fake });
    const order = await makeOrder(store.id); // ordinary ('') row queued by trigger
    await triggerHistoricalSync(admin, { storeId: store.id, destinationId: dest.id }); // scoped row

    const gate = latch();
    const started = latch();
    fake.applyGate = gate.promise;
    fake.onApplyStart = () => started.resolve();

    const first = processOrderSpreadsheetOutbox({ limit: 1, resolveService: resolver });
    await started.promise;

    // Second worker claims the scoped row but must defer on the
    // order+destination lock instead of racing a second append.
    const second = await processOrderSpreadsheetOutbox({ limit: 10, resolveService: resolver });
    expect(second.deferred).toBe(1);
    expect(fake.grid()).toHaveLength(1); // first write still gated

    gate.resolve();
    expect((await first).completed).toBe(1);
    await processOrderSpreadsheetOutbox({ limit: 10, resolveService: resolver });

    expect(fake.grid()).toHaveLength(2); // exactly ONE data row
    expect(fake.grid()[1]![0]).toBe(order.code);
  });

  it('two overlapping workers cannot both claim and write the same queue row', async () => {
    const store = await createStore(prisma);
    await enableDestinationDirectly(store.id);
    const fake = new FakeSheets('wb-a', 'Book wb-a', [ordersWorksheet()], [HEADER_ROW]);
    const resolver = resolverFor({ 'conn-a': fake });
    const order = await makeOrder(store.id);

    const gate = latch();
    const started = latch();
    fake.applyGate = gate.promise;
    fake.onApplyStart = () => started.resolve();

    const first = processOrderSpreadsheetOutbox({ limit: 10, resolveService: resolver });
    await started.promise;
    const second = await processOrderSpreadsheetOutbox({ limit: 10, resolveService: resolver });
    expect(second.claimed).toBe(0);

    gate.resolve();
    await first;
    await processOrderSpreadsheetOutbox({ limit: 10, resolveService: resolver });
    expect(fake.grid()).toHaveLength(2);
    expect(fake.grid()[1]![0]).toBe(order.code);
  });

  it('different orders process concurrently without deferring onto each other', async () => {
    const store = await createStore(prisma);
    await enableDestinationDirectly(store.id);
    const fake = new FakeSheets('wb-a', 'Book wb-a', [ordersWorksheet()], [HEADER_ROW]);
    fake.applyDelayMs = 30;
    const resolver = resolverFor({ 'conn-a': fake });
    await makeOrder(store.id, 'Order One');
    await makeOrder(store.id, 'Order Two');

    const [r1, r2] = await Promise.all([
      processOrderSpreadsheetOutbox({ limit: 1, resolveService: resolver }),
      processOrderSpreadsheetOutbox({ limit: 1, resolveService: resolver }),
    ]);
    expect(r1.deferred + r2.deferred).toBe(0);
    expect(r1.completed + r2.completed).toBe(2);
    expect(fake.grid()).toHaveLength(3);
  });

  it('different destinations for the same order process concurrently', async () => {
    const store = await createStore(prisma);
    const order = await makeOrder(store.id);
    const destA = await enableDestinationDirectly(store.id, { connectionId: 'conn-a', spreadsheetId: 'wb-a' });
    const destB = await enableDestinationDirectly(store.id, { connectionId: 'conn-b', spreadsheetId: 'wb-b' });
    const fakeA = new FakeSheets('wb-a', 'Book wb-a', [ordersWorksheet()], [HEADER_ROW]);
    const fakeB = new FakeSheets('wb-b', 'Book wb-b', [ordersWorksheet()], [HEADER_ROW]);
    fakeA.applyDelayMs = 30;
    fakeB.applyDelayMs = 30;
    const resolver = resolverFor({ 'conn-a': fakeA, 'conn-b': fakeB });
    await triggerHistoricalSync(admin, { storeId: store.id, destinationId: destA.id });
    await triggerHistoricalSync(admin, { storeId: store.id, destinationId: destB.id });

    const [ra, rb] = await Promise.all([
      processOrderSpreadsheetOutbox({ limit: 1, resolveService: resolver }),
      processOrderSpreadsheetOutbox({ limit: 1, resolveService: resolver }),
    ]);
    expect(ra.deferred + rb.deferred).toBe(0);
    expect(ra.completed + rb.completed).toBe(2);
    expect(fakeA.grid()).toHaveLength(2);
    expect(fakeB.grid()).toHaveLength(2);
    expect(fakeA.grid()[1]![0]).toBe(order.code);
    expect(fakeB.grid()[1]![0]).toBe(order.code);
  });
});

describe('partial Google write recovery', () => {
  function archiveWorksheet(): WorksheetInfo {
    return { sheetId: 1, title: 'Archive', index: 1, rowCount: 1000, columnCount: 26 };
  }

  async function setupTwoWorksheets() {
    const store = await createStore(prisma);
    const destA = await enableDestinationDirectly(store.id, {
      connectionId: 'conn-a',
      spreadsheetId: 'wb-a',
      worksheetId: 0,
      worksheetTitle: 'Orders',
    });
    const destB = await enableDestinationDirectly(store.id, {
      connectionId: 'conn-a',
      spreadsheetId: 'wb-a',
      worksheetId: 1,
      worksheetTitle: 'Archive',
    });
    const fake = new FakeSheets('wb-a', 'Book wb-a', [ordersWorksheet(), archiveWorksheet()], [HEADER_ROW]);
    fake.seed('Archive', [HEADER_ROW]);
    return { store, destA, destB, fake, resolver: resolverFor({ 'conn-a': fake }) };
  }

  it('append partial success: A recorded successful, B failed, retry completes B without duplicating A', async () => {
    const { store, destA, destB, fake, resolver } = await setupTwoWorksheets();
    fake.failOnceForWorksheetTitle = 'Archive';
    fake.failOnceStatus = 503;
    const order = await makeOrder(store.id);

    const first = await processOrderSpreadsheetOutbox({ limit: 10, resolveService: resolver });
    expect(first.failed).toBe(1);
    expect(fake.grid('Orders')).toHaveLength(2);
    expect(fake.grid('Archive')).toHaveLength(1);

    const stateA = await prisma.orderSpreadsheetSyncState.findUnique({
      where: { destinationId_orderId: { destinationId: destA.id, orderId: order.id } },
    });
    const stateB = await prisma.orderSpreadsheetSyncState.findUnique({
      where: { destinationId_orderId: { destinationId: destB.id, orderId: order.id } },
    });
    expect(stateA?.lastError).toBeNull();
    expect(stateA?.lastSyncedOrderCode).toBe(order.code);
    expect(stateB?.lastError).not.toBeNull();

    const retried = await retryFailedSync(admin, { storeId: store.id, destinationId: destB.id });
    expect(retried.requeued).toBe(1);
    await processOrderSpreadsheetOutbox({ limit: 10, resolveService: resolver });

    expect(fake.grid('Archive')).toHaveLength(2);
    expect(fake.grid('Archive')[1]![0]).toBe(order.code);
    expect(fake.grid('Orders')).toHaveLength(2); // A not appended again
  });

  it('update partial success: Orders updates, Archive fails, retry updates Archive only', async () => {
    const { store, destA, destB, fake, resolver } = await setupTwoWorksheets();
    const order = await makeOrder(store.id, 'Sheet Customer');
    await processOrderSpreadsheetOutbox({ limit: 10, resolveService: resolver });
    expect(fake.grid('Orders')[1]![1]).toBe('Sheet Customer');
    expect(fake.grid('Archive')[1]![1]).toBe('Sheet Customer');

    fake.failOnceForWorksheetTitle = 'Archive';
    fake.failOnceStatus = 500;
    await prisma.order.update({ where: { id: order.id }, data: { customerName: 'Updated Buyer' } });
    await processOrderSpreadsheetOutbox({ limit: 10, resolveService: resolver });

    expect(fake.grid('Orders')[1]![1]).toBe('Updated Buyer');
    expect(fake.grid('Archive')[1]![1]).toBe('Sheet Customer'); // stale until retry
    const stateA = await prisma.orderSpreadsheetSyncState.findUnique({
      where: { destinationId_orderId: { destinationId: destA.id, orderId: order.id } },
    });
    const stateB = await prisma.orderSpreadsheetSyncState.findUnique({
      where: { destinationId_orderId: { destinationId: destB.id, orderId: order.id } },
    });
    expect(stateA?.lastError).toBeNull();
    expect(stateB?.lastError).not.toBeNull();

    await retryFailedSync(admin, { storeId: store.id, destinationId: destB.id });
    await processOrderSpreadsheetOutbox({ limit: 10, resolveService: resolver });
    expect(fake.grid('Archive')[1]![1]).toBe('Updated Buyer');
    expect(fake.grid('Orders')).toHaveLength(2);
    expect(fake.grid('Archive')).toHaveLength(2);
  });
});

describe('retry lease safety', () => {
  async function setupScopedFailure() {
    const store = await createStore(prisma);
    const order = await makeOrder(store.id);
    const dest = await enableDestinationDirectly(store.id);
    const fake = new FakeSheets('wb-a', 'Book wb-a', [ordersWorksheet()], [HEADER_ROW]);
    const resolver = resolverFor({ 'conn-a': fake });
    await triggerHistoricalSync(admin, { storeId: store.id, destinationId: dest.id });
    fake.failNextApplyWith = Object.assign(new Error('Quota exceeded'), { providerStatus: 429 });
    await processOrderSpreadsheetOutbox({ limit: 10, resolveService: resolver });
    await expireOutboxLease(order.id, dest.id);
    return { store, order, dest, fake, resolver };
  }

  it('retry during an active scoped lease preserves the lease and defers behind it', async () => {
    const { store, order, dest, fake, resolver } = await setupScopedFailure();

    const gate = latch();
    const started = latch();
    fake.applyGate = gate.promise;
    fake.onApplyStart = () => started.resolve();
    const worker = processOrderSpreadsheetOutbox({ limit: 10, resolveService: resolver });
    await started.promise;

    const leased = await outboxRow(order.id, dest.id);
    expect(leased?.leaseToken).not.toBeNull();
    expect(leased?.generation).toBe(BigInt(1));

    const retried = await retryFailedSync(admin, { storeId: store.id, destinationId: dest.id });
    expect(retried.requeued).toBe(1);
    expect(retried.deferred).toBe(1);
    const afterRetry = await outboxRow(order.id, dest.id);
    expect(afterRetry?.leaseToken).toBe(leased!.leaseToken);
    expect(afterRetry?.leaseUntil?.getTime()).toBe(leased!.leaseUntil!.getTime());
    expect(afterRetry?.generation).toBe(BigInt(2));

    gate.resolve();
    await worker;
    const afterWorker = await outboxRow(order.id, dest.id);
    expect(afterWorker?.isPending).toBe(true); // generation 2 still to process
    expect(afterWorker?.leaseToken).toBeNull();

    await processOrderSpreadsheetOutbox({ limit: 10, resolveService: resolver });
    expect(fake.grid()).toHaveLength(2);
    expect(fake.grid()[1]![0]).toBe(order.code);
  });

  it('retry clears an expired lease so the work is immediately claimable', async () => {
    const { store, order, dest, fake, resolver } = await setupScopedFailure();
    await prisma.$executeRaw`
      UPDATE "OrderSpreadsheetSyncOutbox"
      SET "leaseToken" = 'stale-token', "leaseUntil" = CURRENT_TIMESTAMP - interval '1 minute'
      WHERE "orderId" = ${order.id} AND "scopeKey" = ${dest.id}`;

    const retried = await retryFailedSync(admin, { storeId: store.id, destinationId: dest.id });
    expect(retried.requeued).toBe(1);
    expect(retried.deferred).toBe(0);
    expect((await outboxRow(order.id, dest.id))?.leaseToken).toBeNull();

    await processOrderSpreadsheetOutbox({ limit: 10, resolveService: resolver });
    expect(fake.grid()).toHaveLength(2);
    expect(fake.grid()[1]![0]).toBe(order.code);
  });

  it('two simultaneous retries bump generation twice and never steal the active lease', async () => {
    const { store, order, dest } = await setupScopedFailure();
    await prisma.$executeRaw`
      UPDATE "OrderSpreadsheetSyncOutbox"
      SET "leaseToken" = 'active-token', "leaseUntil" = CURRENT_TIMESTAMP + interval '5 minutes'
      WHERE "orderId" = ${order.id} AND "scopeKey" = ${dest.id}`;
    const genBefore = (await outboxRow(order.id, dest.id))!.generation;

    const [a, b] = await Promise.all([
      retryFailedSync(admin, { storeId: store.id, destinationId: dest.id }),
      retryFailedSync(admin, { storeId: store.id, destinationId: dest.id }),
    ]);
    expect(a.requeued).toBe(1);
    expect(b.requeued).toBe(1);
    expect(a.deferred).toBe(1);
    expect(b.deferred).toBe(1);

    const row = await outboxRow(order.id, dest.id);
    expect(row?.generation).toBe(genBefore + BigInt(2));
    expect(row?.leaseToken).toBe('active-token');
  });

  it('retrying destination A never requeues B and never erases successful state', async () => {
    const store = await createStore(prisma);
    const destA = await enableDestinationDirectly(store.id, { connectionId: 'conn-a', spreadsheetId: 'wb-a' });
    const destB = await enableDestinationDirectly(store.id, { connectionId: 'conn-b', spreadsheetId: 'wb-b' });
    const fakeA = new FakeSheets('wb-a', 'Book wb-a', [ordersWorksheet()], [HEADER_ROW]);
    const fakeB = new FakeSheets('wb-b', 'Book wb-b', [ordersWorksheet()], [HEADER_ROW]);
    fakeB.failNextApplyWith = Object.assign(new Error('Quota exceeded'), { providerStatus: 429 });
    const resolver = resolverFor({ 'conn-a': fakeA, 'conn-b': fakeB });
    const order = await makeOrder(store.id);
    await processOrderSpreadsheetOutbox({ limit: 10, resolveService: resolver });

    const stateA = await prisma.orderSpreadsheetSyncState.findUnique({
      where: { destinationId_orderId: { destinationId: destA.id, orderId: order.id } },
    });
    expect(stateA?.lastSyncedOrderCode).toBe(order.code);
    expect(stateA?.lastError).toBeNull();

    expect((await retryFailedSync(admin, { storeId: store.id, destinationId: destA.id })).requeued).toBe(0);
    expect(await outboxRow(order.id, destA.id)).toBeNull();

    const stateAAfter = await prisma.orderSpreadsheetSyncState.findUnique({
      where: { destinationId_orderId: { destinationId: destA.id, orderId: order.id } },
    });
    expect(stateAAfter?.lastSyncedOrderCode).toBe(order.code);
    expect(stateAAfter?.lastError).toBeNull();

    expect((await retryFailedSync(admin, { storeId: store.id, destinationId: destB.id })).requeued).toBe(1);
    expect(await outboxRow(order.id, destB.id)).not.toBeNull();
    expect(await outboxRow(order.id, destA.id)).toBeNull();
  });
});

describe('stale worker generation guards', () => {
  it('a stale worker permanent failure cannot park the newer generation', async () => {
    const store = await createStore(prisma);
    await enableDestinationDirectly(store.id);
    const fake = new FakeSheets('wb-a', 'Book wb-a', [ordersWorksheet()], [HEADER_ROW]);
    const resolver = resolverFor({ 'conn-a': fake });
    const order = await makeOrder(store.id, 'First Name');
    const genAtClaim = (await outboxRow(order.id))!.generation;

    const gate = latch();
    const started = latch();
    fake.applyGate = gate.promise;
    fake.onApplyStart = () => started.resolve();
    fake.failNextApplyWith = Object.assign(new Error('Forbidden'), { providerStatus: 403 });
    const worker = processOrderSpreadsheetOutbox({ limit: 10, resolveService: resolver });
    await started.promise;

    await prisma.order.update({ where: { id: order.id }, data: { customerName: 'Second Name' } });
    expect((await outboxRow(order.id))?.generation).toBe(genAtClaim + BigInt(1));

    gate.resolve();
    await worker; // permanent failure against the OLD snapshot

    const after = await outboxRow(order.id);
    expect(after?.parkedAt).toBeNull(); // newer generation NOT parked
    expect(after?.isPending).toBe(true);
    expect(after?.generation).toBe(genAtClaim + BigInt(1));

    await processOrderSpreadsheetOutbox({ limit: 10, resolveService: resolver });
    expect(fake.grid()).toHaveLength(2);
    expect(fake.grid()[1]![1]).toBe('Second Name');
  });

  it('a stale worker success cannot complete the newer generation', async () => {
    const store = await createStore(prisma);
    await enableDestinationDirectly(store.id);
    const fake = new FakeSheets('wb-a', 'Book wb-a', [ordersWorksheet()], [HEADER_ROW]);
    const resolver = resolverFor({ 'conn-a': fake });
    const order = await makeOrder(store.id, 'First Name');
    const genAtClaim = (await outboxRow(order.id))!.generation;

    const gate = latch();
    const started = latch();
    fake.applyGate = gate.promise;
    fake.onApplyStart = () => started.resolve();
    const worker = processOrderSpreadsheetOutbox({ limit: 10, resolveService: resolver });
    await started.promise;

    await prisma.order.update({ where: { id: order.id }, data: { customerName: 'Second Name' } });
    gate.resolve();
    await worker;

    const after = await outboxRow(order.id);
    expect(after?.isPending).toBe(true); // newer generation still pending
    expect(after?.generation).toBe(genAtClaim + BigInt(1));
    expect(after?.processedGeneration).toBe(genAtClaim);
    expect(after?.leaseToken).toBeNull();
    expect(fake.grid()[1]![1]).toBe('First Name'); // stale snapshot was written

    await processOrderSpreadsheetOutbox({ limit: 10, resolveService: resolver });
    expect(fake.grid()).toHaveLength(2);
    expect(fake.grid()[1]![1]).toBe('Second Name');
  });

  it('a stale worker retryable release leaves the newer generation immediately claimable', async () => {
    const store = await createStore(prisma);
    await enableDestinationDirectly(store.id);
    const fake = new FakeSheets('wb-a', 'Book wb-a', [ordersWorksheet()], [HEADER_ROW]);
    const resolver = resolverFor({ 'conn-a': fake });
    const order = await makeOrder(store.id, 'First Name');
    const genAtClaim = (await outboxRow(order.id))!.generation;

    const gate = latch();
    const started = latch();
    fake.applyGate = gate.promise;
    fake.onApplyStart = () => started.resolve();
    fake.failNextApplyWith = Object.assign(new Error('Quota exceeded'), { providerStatus: 429 });
    const worker = processOrderSpreadsheetOutbox({ limit: 10, resolveService: resolver });
    await started.promise;

    await prisma.order.update({ where: { id: order.id }, data: { customerName: 'Second Name' } });
    gate.resolve();
    await worker;

    const after = await outboxRow(order.id);
    expect(after?.generation).toBe(genAtClaim + BigInt(1));
    expect(after?.isPending).toBe(true);
    expect(after?.leaseToken).toBeNull();
    expect(after?.leaseUntil === null || after!.leaseUntil! <= new Date()).toBe(true);

    await processOrderSpreadsheetOutbox({ limit: 10, resolveService: resolver });
    expect(fake.grid()).toHaveLength(2);
    expect(fake.grid()[1]![1]).toBe('Second Name');
  });
});

describe('destination lock integrity (P1 coverage / P2 cleanup)', () => {
  /** A separate PG session for holding/probing advisory locks like another worker would. */
  async function probeClient(): Promise<Client> {
    const client = new Client({ connectionString: process.env.DATABASE_URL });
    await client.connect();
    return client;
  }

  function advisoryLockKey(orderId: string, destinationId: string): string {
    return `bms-sheet-sync:${orderId}:${destinationId}`;
  }

  it('a destination enabled between claim-time and the under-lock reload is processed WITH its lock', async () => {
    const store = await createStore(prisma);
    await enableDestinationDirectly(store.id, { connectionId: 'conn-a', spreadsheetId: 'wb-a' });
    // Disabled at claim time: the claim-time lock set will NOT include it.
    const destB = await enableDestinationDirectly(store.id, {
      connectionId: 'conn-b',
      spreadsheetId: 'wb-b',
      isEnabled: false,
    });
    const fakeA = new FakeSheets('wb-a', 'Book wb-a', [ordersWorksheet()], [HEADER_ROW]);
    const fakeB = new FakeSheets('wb-b', 'Book wb-b', [ordersWorksheet()], [HEADER_ROW]);
    const resolver = resolverFor({ 'conn-a': fakeA, 'conn-b': fakeB });
    const order = await makeOrder(store.id);

    const result = await processOrderSpreadsheetOutbox({
      limit: 10,
      resolveService: resolver,
      // Race-window mutation: enable the disabled destination AFTER the
      // claim-time destination set was loaded and locked, BEFORE the
      // under-lock reload — exactly the P1 window.
      afterLocksAcquired: async () => {
        await prisma.orderSpreadsheetDestination.update({
          where: { id: destB.id },
          data: { isEnabled: true },
        });
      },
    });

    expect(result.deferred).toBe(0);
    expect(result.completed).toBe(1);
    // The newly enabled destination was processed — it must never be
    // processed without its advisory lock; the coverage re-check acquires
    // it (uncontended here) before any write.
    expect(fakeA.grid()).toHaveLength(2);
    expect(fakeB.grid()).toHaveLength(2);
    expect(fakeB.grid()[1]![0]).toBe(order.code);
  });

  it('defers the whole lease instead of processing a destination whose lock is held elsewhere', async () => {
    const store = await createStore(prisma);
    await enableDestinationDirectly(store.id, { connectionId: 'conn-a', spreadsheetId: 'wb-a' });
    const destB = await enableDestinationDirectly(store.id, {
      connectionId: 'conn-b',
      spreadsheetId: 'wb-b',
      isEnabled: false,
    });
    const fakeA = new FakeSheets('wb-a', 'Book wb-a', [ordersWorksheet()], [HEADER_ROW]);
    const fakeB = new FakeSheets('wb-b', 'Book wb-b', [ordersWorksheet()], [HEADER_ROW]);
    const resolver = resolverFor({ 'conn-a': fakeA, 'conn-b': fakeB });
    const order = await makeOrder(store.id);

    const probe = await probeClient();
    try {
      const result = await processOrderSpreadsheetOutbox({
        limit: 10,
        resolveService: resolver,
        afterLocksAcquired: async () => {
          // Enable B and hold its (order, destination) lock from another
          // session, as a concurrent worker legitimately would.
          await prisma.orderSpreadsheetDestination.update({
            where: { id: destB.id },
            data: { isEnabled: true },
          });
          const held = await probe.query('SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS locked', [
            advisoryLockKey(order.id, destB.id),
          ]);
          expect(held.rows[0]?.locked).toBe(true);
        },
      });

      // The worker refuses to process the uncovered destination: the whole
      // lease is deferred — nothing is written, not even the locked destination A.
      expect(result.deferred).toBe(1);
      expect(result.completed).toBe(0);
      expect(fakeA.grid()).toHaveLength(1);
      expect(fakeB.grid()).toHaveLength(1);
      const row = await outboxRow(order.id);
      expect(row?.isPending).toBe(true);
      expect(row?.lastError).toBe('destination-lock-busy');
    } finally {
      await probe.query('SELECT pg_advisory_unlock(hashtextextended($1, 0))', [
        advisoryLockKey(order.id, destB.id),
      ]).catch(() => undefined);
      await probe.end().catch(() => undefined);
    }

    // Once the contending lock is gone, the retry completes both destinations.
    await processOrderSpreadsheetOutbox({ limit: 10, resolveService: resolver });
    expect(fakeA.grid()).toHaveLength(2);
    expect(fakeB.grid()).toHaveLength(2);
    expect(fakeB.grid()[1]![0]).toBe(order.code);
  });

  it('releases locks acquired before a mid-acquisition failure and never leaves stale session locks (P2)', async () => {
    const workerClient = await probeClient();
    const other = await probeClient();
    try {
      // Sabotage the second try-lock to simulate the connection failing
      // right after the first advisory lock was acquired.
      const original = workerClient.query.bind(workerClient);
      let calls = 0;
      (workerClient as unknown as { query: typeof workerClient.query }).query = (async (
        ...args: Parameters<typeof workerClient.query>
      ) => {
        calls += 1;
        if (calls === 2) throw new Error('connection dropped mid-acquisition');
        return original(...(args as Parameters<typeof workerClient.query>));
      }) as typeof workerClient.query;

      const key1 = 'bms-sheet-sync:test-p2:key-1';
      const key2 = 'bms-sheet-sync:test-p2:key-2';
      let unsafeCleanups = 0;
      const handle = await tryAcquireDestinationLocks(workerClient, [key1, key2], () => {
        unsafeCleanups += 1;
      });

      expect(handle).toBeNull();
      // The release of key1 succeeded through the still-alive connection,
      // so the caller was not told the cleanup was unsafe.
      expect(unsafeCleanups).toBe(0);

      // No stale session-level lock: another session acquires key1 immediately.
      const probe = await other.query('SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS locked', [key1]);
      expect(probe.rows[0]?.locked).toBe(true);
      await other.query('SELECT pg_advisory_unlock(hashtextextended($1, 0))', [key1]);
    } finally {
      await workerClient.end().catch(() => undefined);
      await other.end().catch(() => undefined);
    }
  });

  it('reports unsafe cleanup (connection must be ended) when the release itself fails after a partial acquisition', async () => {
    const workerClient = await probeClient();
    const other = await probeClient();
    try {
      const original = workerClient.query.bind(workerClient);
      let calls = 0;
      (workerClient as unknown as { query: typeof workerClient.query }).query = (async (
        ...args: Parameters<typeof workerClient.query>
      ) => {
        calls += 1;
        // Fail the second try-lock AND the cleanup unlock of key1.
        if (calls === 2 || calls === 3) throw new Error('connection unusable');
        return original(...(args as Parameters<typeof workerClient.query>));
      }) as typeof workerClient.query;

      const key1 = 'bms-sheet-sync:test-p2b:key-1';
      const key2 = 'bms-sheet-sync:test-p2b:key-2';
      let unsafeCleanups = 0;
      const handle = await tryAcquireDestinationLocks(workerClient, [key1, key2], () => {
        unsafeCleanups += 1;
      });
      expect(handle).toBeNull();
      // Cleanup could not unlock key1: the caller is told to end the
      // dedicated connection so the stale session lock dies with it.
      expect(unsafeCleanups).toBe(1);

      // key1 is still locked on the (now doomed) worker session — ending the
      // connection, exactly what the worker does on unsafe cleanup, releases it.
      await workerClient.end().catch(() => undefined);
      const probe = await other.query('SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS locked', [key1]);
      expect(probe.rows[0]?.locked).toBe(true);
      await other.query('SELECT pg_advisory_unlock(hashtextextended($1, 0))', [key1]);
    } finally {
      await workerClient.end().catch(() => undefined);
      await other.end().catch(() => undefined);
    }
  });
});
