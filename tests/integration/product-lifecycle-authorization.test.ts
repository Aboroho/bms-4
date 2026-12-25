import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@prisma/client';

import { createTestClient } from './setup';
import { createCategory, createStore, createUserContext, resetDatabase, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/server';
import {
  activateProductAction,
  archiveProductAction,
  deactivateProductAction,
  restoreProductAction,
} from '@/features/catalogue/server/actions';
import type { SessionUser } from '@/lib/auth/session';

/**
 * Product lifecycle authorization, on the server.
 *
 * The Product List and Product Detail now offer Activate, Deactivate, Archive
 * and Restore from one shared menu built by `productLifecycleActions`, which
 * hides what the viewer may not do. That is convenience only. These tests go
 * through the real server actions with the real action guard, and assert that
 * the permission is enforced there — a viewer who never sees the control must
 * still be refused when they call the action directly, and the product must be
 * left exactly as it was.
 *
 * Only the existing keys are used: `products.archive` covers Deactivate and
 * Archive, `products.restore` covers Activate and Restore.
 */

const actorState = vi.hoisted(() => ({ user: null as SessionUser | null }));

// `revalidatePath` needs a Next request scope, which these tests do not have.
vi.mock('next/cache', async (importOriginal) => {
  const original = await importOriginal<typeof import('next/cache')>();
  return { ...original, revalidatePath: () => undefined, revalidateTag: () => undefined };
});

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
let admin: SessionUser & { __roleId: string };
let storeA: string;
let categoryId: string;

async function makeProduct(title: string): Promise<string> {
  const { id } = await createProduct(admin, {
    title,
    baseSku: unique('LCY').toUpperCase(),
    productType: 'REGULAR' as const,
    categoryId,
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
  } as never);
  return id;
}

const statusOf = async (id: string) => (await prisma.product.findUnique({ where: { id }, select: { status: true } }))!.status;

/** A user who can read products but holds neither lifecycle key. */
async function readOnlyUser(): Promise<SessionUser> {
  return (await createUserContext(prisma, {
    globalPermissions: ['products.view', 'products.lookup'],
    storeIds: [storeA],
  })) as never as SessionUser;
}

beforeAll(() => {
  prisma = createTestClient();
});
afterAll(async () => {
  await prisma.$disconnect();
});
beforeEach(async () => {
  await resetDatabase(prisma);
  storeA = (await createStore(prisma, unique('LcyStore'))).id;
  admin = (await createUserContext(prisma, { isSuperAdmin: true, storeIds: [storeA] })) as never;
  categoryId = (await createCategory(prisma, 'Lifecycle category')).id;
  actorState.user = null;
});

describe('Activate and Deactivate are authorized on the server', () => {
  it('refuses Deactivate to a viewer without products.archive, and changes nothing', async () => {
    const productId = await makeProduct('Refused deactivate');
    actorState.user = await readOnlyUser();

    const result = await deactivateProductAction({ productId, reason: 'Trying it on' });

    expect(result.ok).toBe(false);
    expect(result.ok === false && result.code).toBe('FORBIDDEN');
    expect(await statusOf(productId)).toBe('ACTIVE');
    // The sellable stock items were not touched either.
    const items = await prisma.stockItem.findMany({ where: { productId }, select: { isActive: true } });
    expect(items.every((item) => item.isActive)).toBe(true);
  });

  it('refuses Activate to a viewer without products.restore, and changes nothing', async () => {
    const productId = await makeProduct('Refused activate');
    actorState.user = admin;
    await deactivateProductAction({ productId, reason: 'Set up as inactive' });
    expect(await statusOf(productId)).toBe('INACTIVE');

    actorState.user = await readOnlyUser();
    const result = await activateProductAction({ productId });

    expect(result.ok).toBe(false);
    expect(result.ok === false && result.code).toBe('FORBIDDEN');
    expect(await statusOf(productId)).toBe('INACTIVE');
  });

  it('allows Deactivate to a viewer who holds products.archive', async () => {
    const productId = await makeProduct('Allowed deactivate');
    actorState.user = (await createUserContext(prisma, {
      globalPermissions: ['products.view', 'products.lookup', 'products.archive'],
      storeIds: [storeA],
    })) as never as SessionUser;

    const result = await deactivateProductAction({ productId, reason: 'Seasonal stop' });

    expect(result.ok).toBe(true);
    expect(await statusOf(productId)).toBe('INACTIVE');
    // History is preserved; only sellability is switched off.
    const items = await prisma.stockItem.findMany({ where: { productId }, select: { isActive: true } });
    expect(items.every((item) => item.isActive)).toBe(false);
  });

  it('allows Activate to a viewer who holds products.restore', async () => {
    const productId = await makeProduct('Allowed activate');
    actorState.user = admin;
    await deactivateProductAction({ productId, reason: 'Set up as inactive' });

    actorState.user = (await createUserContext(prisma, {
      globalPermissions: ['products.view', 'products.lookup', 'products.restore'],
      storeIds: [storeA],
    })) as never as SessionUser;
    const result = await activateProductAction({ productId });

    expect(result.ok).toBe(true);
    expect(await statusOf(productId)).toBe('ACTIVE');
  });

  it('keeps the two keys independent', async () => {
    const productId = await makeProduct('Independent keys');
    actorState.user = (await createUserContext(prisma, {
      globalPermissions: ['products.view', 'products.lookup', 'products.restore'],
      storeIds: [storeA],
    })) as never as SessionUser;

    // May restore, may NOT deactivate or archive.
    const deactivate = await deactivateProductAction({ productId, reason: 'Should be refused' });
    expect(deactivate.ok === false && deactivate.code).toBe('FORBIDDEN');
    const archive = await archiveProductAction({ productId, reason: 'Should be refused too' });
    expect(archive.ok === false && archive.code).toBe('FORBIDDEN');
    expect(await statusOf(productId)).toBe('ACTIVE');
  });

  it('refuses Archive and Restore to an unpermitted viewer, and keeps the product archived', async () => {
    const archivedId = await makeProduct('Archived product');
    actorState.user = admin;
    await archiveProductAction({ productId: archivedId, reason: 'Archived for the test' });
    expect(await statusOf(archivedId)).toBe('ARCHIVED');

    actorState.user = await readOnlyUser();
    const restore = await restoreProductAction({ productId: archivedId });
    expect(restore.ok === false && restore.code).toBe('FORBIDDEN');
    expect(await statusOf(archivedId)).toBe('ARCHIVED');

    const activeId = await makeProduct('Active product');
    const archive = await archiveProductAction({ productId: activeId, reason: 'Should be refused' });
    expect(archive.ok === false && archive.code).toBe('FORBIDDEN');
    expect(await statusOf(activeId)).toBe('ACTIVE');
  });

  it('records a permission denial in the activity log rather than failing silently', async () => {
    const productId = await makeProduct('Denial logged');
    actorState.user = await readOnlyUser();

    await deactivateProductAction({ productId, reason: 'Should be refused' });

    const denial = await prisma.activityLog.findFirst({ where: { action: 'PERMISSION_DENIED', module: 'products' } });
    expect(denial).toBeTruthy();
    expect(denial!.reason).toContain('products.archive');
  });
});
