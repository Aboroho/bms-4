import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { createTestClient } from './setup';
import {
  createCategory,
  createStore,
  createUserContext,
  resetDatabase,
  stockIn as seedStockIn,
  unique,
} from '../helpers/factories';
import { createProduct } from '@/features/catalogue/server';
import { createAdjustment, postAdjustment } from '@/features/inventory/application/commands/adjustments';
import { createTransfer, reverseTransfer } from '@/features/inventory/application/commands/transfers';
import { createExpense } from '@/features/expenses/application/commands';
import { createPurchase } from '@/features/purchases/application/commands/create-purchase';
import { storeAction } from '@/lib/action-guard';
import {
  effectivePermissionsOfRole,
  loadUser,
  resolveActiveStore,
  type SessionUser,
} from '@/lib/auth/session';
import type { PermissionKey } from '@/lib/permissions';

/**
 * Cross-store authorization regressions (first-production audit §3).
 *
 * The vulnerability: store-scoped operations were authorised against the
 * user's ACTIVE (selected) store plus mere membership in the target store.
 * A user holding a permission in Store A and membership — but not the
 * permission — in Store B could operate in Store B while Store A was
 * selected. Every case below pins the fixed behaviour at both the guard and
 * the application-command layers, for a user whose active store is A, who is
 * a member of B, and who lacks the permission in B.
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
let storeA: string;
let storeB: string;
let stockItemId: string;
let dbUserId: string;

async function makeProduct(title: string): Promise<string> {
  const category = await createCategory(prisma);
  const { id } = await createProduct(admin, {
    title,
    baseSku: unique('INV').toUpperCase(),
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

/**
 * An in-memory session for the shared DB test user: member of every listed
 * store, holding `permissionsByStore[storeId]` (expanded to the effective
 * set exactly like loadUser) in each, with `activeStoreId` selected.
 */
function sessionWith(permissionsByStore: Record<string, PermissionKey[]>, activeStoreId: string, globalPermissions: PermissionKey[] = []): SessionUser {
  const allStoreIds = [storeA, storeB];
  return {
    id: dbUserId,
    name: 'Cross Store Tester',
    email: 'cross-store@example.test',
    username: 'cross-store',
    phone: null,
    image: null,
    isSuperAdmin: false,
    globalRoleId: null,
    globalRoleName: null,
    globalPermissions: effectivePermissionsOfRole(globalPermissions, 'GLOBAL'),
    storeRoles: allStoreIds.map((storeId) => {
      const direct = permissionsByStore[storeId] ?? [];
      return {
        storeId,
        roleId: `test-role-${storeId}`,
        roleName: 'Test Role',
        permissions: effectivePermissionsOfRole(direct, 'STORE'),
        directPermissions: new Set(direct),
      };
    }),
    activeStoreId,
    mustChangePassword: false,
    themePreference: null,
  };
}

beforeAll(() => {
  prisma = createTestClient();
});

afterAll(async () => {
  await prisma.$disconnect();
});

beforeEach(async () => {
  actorState.user = null;
  await resetDatabase(prisma);
  admin = await createUserContext(prisma, { isSuperAdmin: true });
  storeA = (await createStore(prisma, undefined, { defaultDeliveryCharge: '60.00' })).id;
  storeB = (await createStore(prisma, undefined, { defaultDeliveryCharge: '60.00' })).id;
  const dbUser = await createUserContext(prisma, { storeIds: [storeA, storeB] });
  dbUserId = dbUser.id;
  stockItemId = await makeProduct(unique('Cross-store item'));
  await seedStockIn(prisma, { storeId: storeA, stockItemId, quantity: 10, actorName: admin.name });
  await seedStockIn(prisma, { storeId: storeB, stockItemId, quantity: 10, actorName: admin.name });
});

describe('action-guard target-store authorisation (auto-detected)', () => {
  it('denies a storeId-targeted action when the permission is held only in the active store', async () => {
    const actor = sessionWith({ [storeA]: ['inventory.adjust'] }, storeA);
    actorState.user = actor;
    let handlerCalls = 0;
    const action = storeAction(
      { permissions: ['inventory.adjust'], schema: z.object({ storeId: z.string().min(1) }), module: 'inventory', action: 'ADJUST', entityType: 'InventoryAdjustment' },
      async ({ storeId }) => {
        handlerCalls += 1;
        return { storeId };
      },
    );

    const denied = await action({ storeId: storeB });
    expect(denied).toMatchObject({ ok: false, code: 'FORBIDDEN' });
    expect(handlerCalls).toBe(0);

    const allowed = await action({ storeId: storeA });
    expect(allowed).toMatchObject({ ok: true, data: { storeId: storeA } });
    expect(handlerCalls).toBe(1);
  });

  it('changing the active store does not grant a permission the user lacks there', async () => {
    actorState.user = sessionWith({ [storeA]: ['inventory.adjust'] }, storeB);
    const action = storeAction(
      { permissions: ['inventory.adjust'], schema: z.object({ storeId: z.string().min(1) }), module: 'inventory', action: 'ADJUST', entityType: 'InventoryAdjustment' },
      async ({ storeId }) => ({ storeId }),
    );
    expect(await action({ storeId: storeB })).toMatchObject({ ok: false, code: 'FORBIDDEN' });
    expect(await action({ storeId: storeA })).toMatchObject({ ok: true });
  });

  it('requires the permission in BOTH from/to stores of a transfer-shaped payload', async () => {
    actorState.user = sessionWith({ [storeA]: ['transfers.create'] }, storeA);
    let handlerCalls = 0;
    const action = storeAction(
      { permissions: ['transfers.create'], schema: z.object({ fromStoreId: z.string().min(1), toStoreId: z.string().min(1) }), module: 'transfers', action: 'POST', entityType: 'Transfer' },
      async () => {
        handlerCalls += 1;
        return { ok: true };
      },
    );

    expect(await action({ fromStoreId: storeA, toStoreId: storeB })).toMatchObject({ ok: false, code: 'FORBIDDEN' });
    expect(await action({ fromStoreId: storeB, toStoreId: storeA })).toMatchObject({ ok: false, code: 'FORBIDDEN' });
    expect(handlerCalls).toBe(0);

    actorState.user = sessionWith({ [storeA]: ['transfers.create'], [storeB]: ['transfers.create'] }, storeA);
    expect(await action({ fromStoreId: storeA, toStoreId: storeB })).toMatchObject({ ok: true });
    expect(handlerCalls).toBe(1);
  });
});

describe('inventory adjustment commands authorise the owning store', () => {
  const draftInput = (storeId: string) => ({
    storeId,
    reasonKind: 'DAMAGE_RECOVERY' as const,
    reason: 'Damaged stock found during count',
    lines: [{ stockItemId, sourceBucket: 'DAMAGED' as const, destinationBucket: 'AVAILABLE' as const, quantity: 1 }],
  });

  it('rejects creation in a member store lacking the permission, allows it where held', async () => {
    const actor = sessionWith({ [storeA]: ['inventory.adjust'] }, storeA);
    await expect(createAdjustment(actor, draftInput(storeB))).rejects.toThrow(/"inventory\.adjust" permission in that store/);

    const created = await createAdjustment(actor, draftInput(storeA));
    expect(created.status).toBe('DRAFT');
  });

  it('rejects posting a draft that lives in another store', async () => {
    const actor = sessionWith({ [storeA]: ['inventory.adjust'] }, storeA);
    const foreign = await createAdjustment(admin as unknown as SessionUser, draftInput(storeB));
    await expect(postAdjustment(actor, foreign.id)).rejects.toThrow(/"inventory\.adjust" permission in that store/);
  });
});

describe('inter-store transfers require the permission in both stores', () => {
  it('rejects creation when only one side grants transfers.create', async () => {
    const oneSided = sessionWith({ [storeA]: ['transfers.create'] }, storeA);
    await expect(
      createTransfer(oneSided, {
        fromStoreId: storeA,
        toStoreId: storeB,
        lines: [{ stockItemId, quantity: 1 }],
      }),
    ).rejects.toThrow(/"transfers\.create" permission in both stores/);
  });

  it('passes authorisation (then fails validation) when both sides grant it', async () => {
    const bothSides = sessionWith({ [storeA]: ['transfers.create'], [storeB]: ['transfers.create'] }, storeA);
    await expect(
      createTransfer(bothSides, { fromStoreId: storeA, toStoreId: storeB, lines: [] }),
    ).rejects.toThrow(/at least one line/);
  });

  it('rejects reversal when only one original store grants transfers.reverse', async () => {
    const posted = await createTransfer(admin as unknown as SessionUser, {
      fromStoreId: storeA,
      toStoreId: storeB,
      lines: [{ stockItemId, quantity: 1 }],
    });
    const oneSided = sessionWith({ [storeA]: ['transfers.reverse'] }, storeA);
    await expect(
      reverseTransfer(oneSided, { transferId: posted.id, reason: 'Sent to the wrong store' }),
    ).rejects.toThrow(/"transfers\.reverse" permission in both stores/);

    const bothSides = sessionWith({ [storeA]: ['transfers.reverse'], [storeB]: ['transfers.reverse'] }, storeA);
    const reversed = await reverseTransfer(bothSides, { transferId: posted.id, reason: 'Sent to the wrong store' });
    expect(reversed.code).toMatch(/^TR-/);
  });
});

describe('expense and purchase creation authorise the target store', () => {
  it('rejects an expense created into a member store lacking expenses.create', async () => {
    const actor = sessionWith({ [storeA]: ['expenses.create'] }, storeA);
    const base = { type: 'OTHER' as const, amount: '10.00', notes: null, salaryUserId: null, idempotencyKey: unique('expense-create') };
    await expect(createExpense(actor, { ...base, storeId: storeB })).rejects.toThrow(/"expenses\.create" permission in that store/);
    const created = await createExpense(actor, { ...base, storeId: storeA });
    expect(created.storeId).toBe(storeA);
  });

  it('rejects a purchase created into a member store lacking purchases.create', async () => {
    // purchases.create also requires the GLOBAL products.lookup prerequisite.
    const actor = sessionWith({ [storeA]: ['purchases.create'] }, storeA, ['products.lookup']);
    const base = {
      purchaseDate: '',
      vendorId: null,
      vendorName: 'Acme Supply',
      vendorContactPerson: null,
      vendorPhone: null,
      vendorEmail: null,
      vendorAddress: null,
      invoiceNo: 'INV-X',
      declaredTotal: null,
      extraCharge: null,
      note: null,
      lines: [{ stockItemId, quantity: 1, unitCost: '500.00' }],
      idempotencyKey: unique('purchase-create'),
    };
    await expect(createPurchase(actor, { ...base, storeId: storeB })).rejects.toThrow(/"purchases\.create" permission in that store/);
    const created = await createPurchase(actor, { ...base, storeId: storeA });
    expect(created.code).toMatch(/^PUR-/);
  });
});

describe('inactive and deleted stores cannot be reached through a stale active-store selection', () => {
  it('loadUser drops inactive/deleted assignments and resolveActiveStore falls back', async () => {
    const storeC = (await createStore(prisma)).id;
    const storeD = (await createStore(prisma)).id;
    await prisma.userStoreRole.createMany({
      data: [
        { userId: dbUserId, storeId: storeC, roleId: admin.__roleId },
        { userId: dbUserId, storeId: storeD, roleId: admin.__roleId },
      ],
    });
    await prisma.store.update({ where: { id: storeC }, data: { isActive: false } });
    await prisma.store.update({ where: { id: storeD }, data: { deletedAt: new Date() } });

    const loaded = await loadUser(dbUserId);
    expect(loaded).toBeTruthy();
    const assigned = loaded!.storeRoles.map((role) => role.storeId);
    expect(assigned).toContain(storeA);
    expect(assigned).toContain(storeB);
    expect(assigned).not.toContain(storeC);
    expect(assigned).not.toContain(storeD);

    // A stale cookie naming the inactive (or deleted) store must not resolve to it.
    expect(await resolveActiveStore(loaded!, storeC)).not.toBe(storeC);
    expect(await resolveActiveStore(loaded!, storeD)).not.toBe(storeD);
    expect(await resolveActiveStore(loaded!, storeC)).toBe(loaded!.storeRoles[0]?.storeId);
  });
});
