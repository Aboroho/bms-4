import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@prisma/client';

import { createTestClient } from './setup';
import { createCategory, createStore, createUserContext, resetDatabase, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/server';
import { createPurchase, editPurchase, getPurchaseDetail, updatePurchaseEdit } from '@/features/purchases/server';
import { purchaseProductsVariantsAction } from '@/features/purchases/server/picker.actions';
import { purchasePickerProducts } from '@/features/purchases/application/queries/picker';
import {
  purchaseEditSchema,
  purchaseFormEditSchema,
  purchaseSchema,
} from '@/features/purchases/schemas/purchases.schema';
import type { SessionUser } from '@/lib/auth/session';

/**
 * Purchase line items have NO arbitrary count cap.
 *
 * Creation, the line edit and the combined edit form all used to reject
 * documents beyond 200 lines, and the picker confirmation used to silently
 * truncate its selection to 50 products (`.slice(0, 50)`), dropping every
 * picked product beyond the cap. These tests prove:
 *
 *   - creation accepts > 200 DISTINCT line items (schema gate + service);
 *   - editing accepts > 200 lines through the line-edit schema AND the
 *     combined form-edit schema (both parse, both persist);
 *   - picker hydration never truncates: a selection far beyond 50 products
 *     comes back complete, in request order, across internal batches —
 *     through both the query and the server action that backs the picker.
 *
 * Duplicate items, quantities, permissions and cost handling are untouched —
 * the schemas still enforce "at least one quantity" and the service still
 * rejects duplicate stock items.
 */

/*
 * The picker action resolves its own user; tests drive it through an
 * in-memory session (the same pattern cross-store-authorization uses), so no
 * real cookie/session is needed.
 */
const actorState = vi.hoisted(() => ({ user: null as SessionUser | null }));

vi.mock('@/lib/auth/session', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/auth/session')>();
  return {
    ...original,
    getPermittedUser: async (): Promise<SessionUser> => {
      if (!actorState.user) throw new Error('test actor not set');
      return actorState.user;
    },
  };
});

let prisma: PrismaClient;
let admin: Awaited<ReturnType<typeof createUserContext>>;
let storeId: string;
let categoryId: string;

beforeAll(() => {
  prisma = createTestClient();
});

afterAll(async () => {
  await prisma.$disconnect();
});

beforeEach(async () => {
  await resetDatabase(prisma);
  storeId = (await createStore(prisma)).id;
  categoryId = (await createCategory(prisma)).id;
  admin = await createUserContext(prisma, { isSuperAdmin: true, storeIds: [storeId] });
  actorState.user = admin;
});

/**
 * One product carrying `count` distinct stock items. The items are seeded
 * directly because the service under test only requires existing items —
 * the "exactly one stock item per regular product" invariant is a creation
 * invariant, not a purchase one, and 210 catalogue round trips would prove
 * nothing extra.
 */
async function bulkStockItems(count: number): Promise<string[]> {
  const category = await createCategory(prisma);
  const { id: productId } = await createProduct(admin, {
    title: unique('Bulk product'),
    baseSku: unique('BULK').toUpperCase(),
    productType: 'REGULAR',
    categoryId: category.id,
    brandId: null,
    description: null,
    sellingPrice: '100.00',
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
  const token = unique('ITM').toUpperCase();
  await prisma.stockItem.createMany({
    data: Array.from({ length: count - 1 }, (_, index) => ({
      sku: `${token}-${String(index).padStart(3, '0')}`,
      productId,
      title: `Bulk item ${index}`,
      listPrice: '100.00',
      sellingPrice: '100.00',
      currentCost: '5.00',
    })),
  });
  const items = await prisma.stockItem.findMany({
    where: { productId },
    select: { id: true },
    orderBy: { sku: 'asc' },
  });
  expect(items).toHaveLength(count);
  return items.map((item) => item.id);
}

function baseInput() {
  return {
    storeId,
    purchaseDate: '',
    vendorId: null,
    vendorName: 'Acme Supply',
    vendorContactPerson: null,
    vendorPhone: null,
    vendorEmail: null,
    vendorAddress: null,
    invoiceNo: null,
    declaredTotal: null,
    extraCharge: null,
    note: null,
  };
}

describe('purchase creation with more than 200 distinct line items', () => {
  it('accepts 210 distinct lines: the schema parses and the service persists every one', async () => {
    const itemIds = await bulkStockItems(210);
    expect(itemIds.length).toBeGreaterThan(200);

    const input = {
      ...baseInput(),
      lines: itemIds.map((stockItemId, index) => ({ stockItemId, quantity: 1 + (index % 3), unitCost: '5.00' })),
      idempotencyKey: unique('purchase-bulk'),
    };
    // The schema is the gate that used to reject this shape with
    // "Too many lines"; parsing proves the cap is gone.
    const parsed = purchaseSchema.parse(input);

    const created = await createPurchase(admin, parsed);
    const detail = await getPurchaseDetail(created.id, admin);
    expect(detail.lines).toHaveLength(210);
    expect(detail.lines.map((line) => line.orderedQuantity).reduce((total, quantity) => total + quantity, 0))
      .toBe(itemIds.reduce((total, _, index) => total + 1 + (index % 3), 0));
    // Every ordered unit is In air: the movements stay complete at scale.
    expect(detail.lines.every((line) => line.orderedQuantity > 0)).toBe(true);
  });

  it('still rejects duplicate items and zero-quantity-only submissions at any size', async () => {
    const itemIds = await bulkStockItems(3);
    const duplicate = {
      ...baseInput(),
      lines: [
        { stockItemId: itemIds[0]!, quantity: 1, unitCost: null },
        { stockItemId: itemIds[0]!, quantity: 2, unitCost: null },
      ],
      idempotencyKey: unique('purchase-dup'),
    };
    const parsed = purchaseSchema.parse(duplicate); // schema has no duplicate check by design
    await expect(createPurchase(admin, parsed)).rejects.toThrow(/same item appears twice/i);

    const empty = purchaseSchema.safeParse({ ...baseInput(), lines: itemIds.map((id) => ({ stockItemId: id, quantity: 0, unitCost: null })), idempotencyKey: unique('purchase-empty') });
    expect(empty.success).toBe(false);
  });
});

describe('purchase editing with more than 200 lines', () => {
  it('the line-edit schema and service accept 210 lines', async () => {
    const itemIds = await bulkStockItems(210);
    const created = await createPurchase(admin, {
      ...baseInput(),
      lines: itemIds.map((stockItemId) => ({ stockItemId, quantity: 1, unitCost: '5.00' })),
      idempotencyKey: unique('purchase-edit'),
    } as never);
    const before = await getPurchaseDetail(created.id, admin);
    expect(before.lines).toHaveLength(210);

    const editInput = {
      purchaseId: created.id,
      expectedVersion: before.version,
      lines: before.lines.map((line) => ({
        id: line.id,
        stockItemId: line.stockItemId,
        quantity: line.orderedQuantity + 2,
        unitCost: '6.00',
      })),
    };
    const parsed = purchaseEditSchema.parse(editInput);
    await editPurchase(admin, parsed);

    const after = await getPurchaseDetail(created.id, admin);
    expect(after.lines).toHaveLength(210);
    expect(after.version).toBeGreaterThan(before.version);
    expect(after.lines.every((line) => line.orderedQuantity === 3)).toBe(true);
  });

  it('the combined edit-form schema accepts 210 lines and saves header + lines together', async () => {
    const itemIds = await bulkStockItems(210);
    const created = await createPurchase(admin, {
      ...baseInput(),
      lines: itemIds.map((stockItemId) => ({ stockItemId, quantity: 2, unitCost: '5.00' })),
      idempotencyKey: unique('purchase-form-edit'),
    } as never);
    const before = await getPurchaseDetail(created.id, admin);

    const formInput = {
      purchaseId: created.id,
      expectedVersion: before.version,
      header: {
        purchaseDate: '2026-02-01',
        vendorId: null,
        vendorName: 'Renamed Vendor',
        vendorContactPerson: null,
        vendorPhone: null,
        vendorEmail: null,
        vendorAddress: null,
        invoiceNo: 'INV-BULK-1',
        declaredTotal: null,
        extraCharge: null,
        note: null,
      },
      lines: before.lines.map((line) => ({
        id: line.id,
        stockItemId: line.stockItemId,
        quantity: line.orderedQuantity + 1,
        unitCost: '7.00',
      })),
    };
    const parsed = purchaseFormEditSchema.parse(formInput);
    // Exactly the wiring the server action performs.
    await updatePurchaseEdit(
      admin,
      { purchaseId: parsed.purchaseId, expectedVersion: parsed.expectedVersion, ...parsed.header },
      { purchaseId: parsed.purchaseId, expectedVersion: parsed.expectedVersion, lines: parsed.lines },
    );

    const after = await getPurchaseDetail(created.id, admin);
    expect(after.vendorName).toBe('Renamed Vendor');
    expect(after.lines).toHaveLength(210);
    expect(after.version).toBeGreaterThan(before.version);
    expect(after.lines.every((line) => line.orderedQuantity === 3)).toBe(true);
  });
});

describe('picker hydration beyond the old 50-product cap', () => {
  async function bulkProducts(count: number): Promise<string[]> {
    const token = unique('PKR').toUpperCase();
    await prisma.product.createMany({
      data: Array.from({ length: count }, (_, index) => ({
        title: `Picker product ${index}`,
        slug: `${token.toLowerCase()}-p${index}-${unique('s')}`,
        baseSku: `${token}-${String(index).padStart(3, '0')}`,
        productType: 'REGULAR' as const,
        categoryId,
        sellingPrice: '100.00',
      })),
    });
    const products = await prisma.product.findMany({
      where: { baseSku: { startsWith: `${token}-` } },
      select: { id: true, baseSku: true },
      orderBy: { baseSku: 'asc' },
    });
    expect(products).toHaveLength(count);
    await prisma.stockItem.createMany({
      data: products.map((product) => ({
        sku: product.baseSku,
        productId: product.id,
        title: product.baseSku,
        listPrice: '100.00',
        sellingPrice: '100.00',
        currentCost: '5.00',
      })),
    });
    return products.map((product) => product.id);
  }

  it('hydrates a 60-product selection completely, in request order, across batches', async () => {
    const productIds = await bulkProducts(60);
    const requested = [...productIds].reverse(); // crosses the internal batch boundary

    const hydrated = await purchasePickerProducts(requested, { includeCost: true });
    expect(hydrated).toHaveLength(60);
    expect(hydrated.map((product) => product.id)).toEqual(requested);
    expect(hydrated.every((product) => product.variants.length === 1)).toBe(true);
    // Costs flow through for an authorized caller, and nothing was dropped
    // or reordered.
    expect(hydrated.every((product) => typeof product.variants[0]!.defaultUnitCost === 'string')).toBe(true);
  });

  it('the server action hydrates the whole (deduplicated) selection without a cap', async () => {
    const productIds = await bulkProducts(60);
    // 70 entries: the 60 real selections plus 10 repeated ids.
    const requested = [...productIds, ...productIds.slice(0, 10)];

    const result = await purchaseProductsVariantsAction(requested);
    if (!result.ok) throw new Error(result.error ?? 'action failed');
    expect(result.data).toHaveLength(60);
    // Request order is restored after dedupe: the first occurrence wins.
    expect(result.data.map((product) => product.id)).toEqual(productIds);
  });

  it('an empty selection still hydrates to nothing', async () => {
    expect(await purchasePickerProducts([])).toEqual([]);
    const result = await purchaseProductsVariantsAction(['', '   ']);
    if (!result.ok) throw new Error(result.error ?? 'action failed');
    expect(result.data).toEqual([]);
  });
});
