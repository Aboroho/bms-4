import 'server-only';

import { prisma, type Tx } from '@/lib/db';
import { withTransaction, isUniqueConstraintError } from '@/lib/db-utils';
import { ConflictError, DomainError, NotFoundError, ValidationError } from '@/lib/errors';
import { recordActivity } from '@/lib/activity';
import type { SessionUser } from '@/lib/auth/session';
import { can, requireGlobalPermission } from '@/lib/auth/authorize';
import { matchesPermanentDeleteConfirmation, storeLifecycleState, type StorePurgePreview } from '@/features/admin/domain/store-lifecycle';
import { buildStorePurgePreview, purgeStoreTx } from './store-purge';

/**
 * Store management (Administration → Store Management).
 *
 * The lifecycle is Active ⇄ Inactive → Deleted (soft) → Inactive (restore)
 * or → permanently deleted. Every action here requires the GLOBAL
 * `stores.manage` permission; the server-side guards are the authorization,
 * the UI merely mirrors them. Soft deletion never touches an associated
 * record — only permanent deletion removes data, through the transactional
 * purge engine and only from the Deleted view after a typed confirmation.
 */

export type StoreInput = {
  name: string;
  code: string;
  type: 'STORE' | 'WAREHOUSE';
  address: string | null;
  phone: string | null;
  defaultDeliveryCharge: string;
};

function requireStoreManager(actor: SessionUser): void {
  requireGlobalPermission(actor, 'stores.manage');
}

function normalizedCode(code: string): string {
  return code.trim().toUpperCase();
}

async function assertCodeAvailable(tx: Tx, code: string, exceptStoreId?: string): Promise<void> {
  const existing = await tx.store.findUnique({ where: { code }, select: { id: true } });
  if (existing && existing.id !== exceptStoreId) {
    throw new ConflictError(`The store code "${code}" is already in use. Choose another code.`);
  }
}

async function loadStoreOrThrow(tx: Tx, storeId: string) {
  const store = await tx.store.findUnique({
    where: { id: storeId },
    select: {
      id: true, name: true, code: true, type: true, address: true, phone: true,
      defaultDeliveryCharge: true, isActive: true, deletedAt: true, deletedById: true, deletedByName: true,
    },
  });
  if (!store) throw new NotFoundError('Store');
  return store;
}

const storeSnapshot = (store: { name: string; code: string; type: string; address: string | null; phone: string | null; isActive: boolean; deletedAt: Date | null; defaultDeliveryCharge: unknown }) => ({
  name: store.name,
  code: store.code,
  type: store.type,
  address: store.address,
  phone: store.phone,
  isActive: store.isActive,
  deletedAt: store.deletedAt,
  defaultDeliveryCharge: String(store.defaultDeliveryCharge),
});

// ---------------------------------------------------------------------------
// Creation and editing
// ---------------------------------------------------------------------------

export async function createStoreRecord(actor: SessionUser, input: StoreInput): Promise<{ id: string }> {
  requireStoreManager(actor);
  const code = normalizedCode(input.code);
  if (!code) throw new ValidationError('Enter a store code.', { code: ['Enter a store code'] });
  try {
    return await withTransaction(async (tx) => {
      await assertCodeAvailable(tx, code);
      const store = await tx.store.create({
        data: {
          name: input.name.trim(),
          code,
          type: input.type,
          address: input.address,
          phone: input.phone,
          defaultDeliveryCharge: input.defaultDeliveryCharge,
          isActive: true,
        },
        select: { id: true, name: true, code: true, type: true, address: true, phone: true, isActive: true, deletedAt: true, defaultDeliveryCharge: true },
      });
      await recordActivity(tx, actor, {
        module: 'stores',
        action: 'CREATE',
        entityType: 'Store',
        entityId: store.id,
        entityRef: store.code,
        storeId: store.id,
        afterData: storeSnapshot(store),
      });
      return { id: store.id };
    });
  } catch (error) {
    // The unique index is the final authority on duplicate codes.
    if (isUniqueConstraintError(error)) throw new ConflictError(`The store code "${code}" is already in use. Choose another code.`);
    throw error;
  }
}

export async function updateStoreRecord(actor: SessionUser, storeId: string, input: StoreInput): Promise<{ id: string }> {
  requireStoreManager(actor);
  const code = normalizedCode(input.code);
  if (!code) throw new ValidationError('Enter a store code.', { code: ['Enter a store code'] });
  try {
    return await withTransaction(async (tx) => {
      const store = await loadStoreOrThrow(tx, storeId);
      if (store.deletedAt) throw new DomainError('Restore the store before editing it.', 'STORE_DELETED');
      await assertCodeAvailable(tx, code, storeId);
      const updated = await tx.store.update({
        where: { id: storeId },
        data: {
          name: input.name.trim(),
          code,
          type: input.type,
          address: input.address,
          phone: input.phone,
          defaultDeliveryCharge: input.defaultDeliveryCharge,
        },
        select: { id: true, name: true, code: true, type: true, address: true, phone: true, isActive: true, deletedAt: true, defaultDeliveryCharge: true },
      });
      await recordActivity(tx, actor, {
        module: 'stores',
        action: 'UPDATE',
        entityType: 'Store',
        entityId: storeId,
        entityRef: updated.code,
        storeId,
        beforeData: storeSnapshot(store),
        afterData: storeSnapshot(updated),
      });
      return { id: storeId };
    });
  } catch (error) {
    if (isUniqueConstraintError(error)) throw new ConflictError(`The store code "${code}" is already in use. Choose another code.`);
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Activation
// ---------------------------------------------------------------------------

export async function setStoreActiveState(actor: SessionUser, storeId: string, isActive: boolean): Promise<{ id: string }> {
  requireStoreManager(actor);
  return withTransaction(async (tx) => {
    const store = await loadStoreOrThrow(tx, storeId);
    if (store.deletedAt) {
      throw new DomainError(
        isActive
          ? 'A deleted store cannot be activated. Restore it first, then activate it from the Inactive view.'
          : 'This store is already deleted.',
        'STORE_DELETED',
      );
    }
    if (store.isActive === isActive) return { id: storeId };
    const updated = await tx.store.update({ where: { id: storeId }, data: { isActive }, select: { name: true, code: true, type: true, address: true, phone: true, isActive: true, deletedAt: true, defaultDeliveryCharge: true } });
    await recordActivity(tx, actor, {
      module: 'stores',
      action: isActive ? 'ACTIVATE' : 'DEACTIVATE',
      entityType: 'Store',
      entityId: storeId,
      entityRef: store.code,
      storeId,
      beforeData: { isActive: store.isActive },
      afterData: { isActive: updated.isActive },
    });
    return { id: storeId };
  });
}

// ---------------------------------------------------------------------------
// Soft deletion and restoration
// ---------------------------------------------------------------------------

/**
 * Moves an INACTIVE store to Deleted. Nothing but the deletion marker and its
 * audit columns is written: the store and every associated record,
 * relationship, inventory entry and historical transaction stay exactly as
 * they are. The session, scope and selector layers exclude deleted stores.
 */
export async function softDeleteStore(actor: SessionUser, storeId: string): Promise<{ id: string }> {
  requireStoreManager(actor);
  return withTransaction(async (tx) => {
    const store = await loadStoreOrThrow(tx, storeId);
    if (store.deletedAt) throw new DomainError('This store is already in Deleted.', 'ALREADY_DELETED');
    if (store.isActive) {
      throw new DomainError('An active store cannot be deleted. Deactivate it first, then move it to Deleted.', 'STORE_MUST_BE_INACTIVE');
    }
    const deletedAt = new Date();
    await tx.store.update({
      where: { id: storeId },
      data: { deletedAt, deletedById: actor.id, deletedByName: actor.name },
    });
    await recordActivity(tx, actor, {
      module: 'stores',
      action: 'SOFT_DELETE',
      entityType: 'Store',
      entityId: storeId,
      entityRef: store.code,
      storeId,
      beforeData: { isActive: store.isActive, deletedAt: null },
      afterData: { isActive: false, deletedAt, deletedById: actor.id, deletedByName: actor.name },
      reason: `Store "${store.name}" moved to Deleted. All records were preserved.`,
    });
    return { id: storeId };
  });
}

/**
 * Restores a deleted store to the Inactive view. The deletion marker is
 * cleared; the store stays inactive and must be activated separately before
 * it becomes operational again.
 */
export async function restoreStore(actor: SessionUser, storeId: string): Promise<{ id: string }> {
  requireStoreManager(actor);
  return withTransaction(async (tx) => {
    const store = await loadStoreOrThrow(tx, storeId);
    if (!store.deletedAt) throw new DomainError('This store is not deleted.', 'NOT_DELETED');
    await tx.store.update({
      where: { id: storeId },
      data: { deletedAt: null, deletedById: null, deletedByName: null, isActive: false },
    });
    await recordActivity(tx, actor, {
      module: 'stores',
      action: 'RESTORE',
      entityType: 'Store',
      entityId: storeId,
      entityRef: store.code,
      storeId,
      beforeData: { deletedAt: store.deletedAt, deletedById: store.deletedById, deletedByName: store.deletedByName },
      afterData: { deletedAt: null, isActive: false },
      reason: `Store "${store.name}" restored to Inactive. Activate it separately to make it operational.`,
    });
    return { id: storeId };
  });
}

// ---------------------------------------------------------------------------
// Permanent deletion
// ---------------------------------------------------------------------------

/** What a permanent deletion would remove, and what blocks it. */
export async function getStorePurgePreview(actor: SessionUser, storeId: string): Promise<StorePurgePreview> {
  requireStoreManager(actor);
  return withTransaction((tx) => buildStorePurgePreview(tx, storeId));
}

/**
 * Permanently deletes a DELETED store and all data it owns. Requires the
 * typed confirmation (the store's name or code) and refuses to run while any
 * cross-store dependency would corrupt another store's stock, accounting or
 * history. Runs entirely in one transaction and records a global audit event
 * without retaining the store's operational data.
 */
export async function permanentlyDeleteStore(
  actor: SessionUser,
  storeId: string,
  confirmText: string,
): Promise<{ id: string; purged: StorePurgePreview['counts'] }> {
  requireStoreManager(actor);
  return withTransaction(async (tx) => {
    const store = await loadStoreOrThrow(tx, storeId);
    if (!store.deletedAt) {
      throw new DomainError(
        store.isActive
          ? 'An active store cannot be permanently deleted. Deactivate it, move it to Deleted, then delete it permanently.'
          : 'Move the store to Deleted before deleting it permanently.',
        'STORE_NOT_DELETED',
      );
    }
    if (!matchesPermanentDeleteConfirmation(confirmText, store)) {
      throw new ValidationError('The confirmation text does not match. Type the store name or code exactly to confirm.', {
        confirmText: ['Type the store name or code exactly to confirm.'],
      });
    }
    const purged = await purgeStoreTx(tx, actor, { id: store.id, name: store.name, code: store.code });
    return { id: storeId, purged };
  });
}

// ---------------------------------------------------------------------------
// Management list (three views)
// ---------------------------------------------------------------------------

export type ManagedStoreRow = {
  id: string;
  name: string;
  code: string;
  type: 'STORE' | 'WAREHOUSE';
  address: string | null;
  phone: string | null;
  defaultDeliveryCharge: string;
  isActive: boolean;
  deletedAt: Date | null;
  deletedByName: string | null;
  createdAt: Date;
  state: ReturnType<typeof storeLifecycleState>;
  userAssignmentCount: number;
};

export type ManagedStoresView = {
  active: ManagedStoreRow[];
  inactive: ManagedStoreRow[];
  deleted: ManagedStoreRow[];
};

/** Every store grouped into the three management views, with per-view counts. */
export async function listManagedStores(actor: SessionUser): Promise<ManagedStoresView> {
  requireStoreManager(actor);
  const stores = await prisma.store.findMany({
    orderBy: { name: 'asc' },
    select: {
      id: true, name: true, code: true, type: true, address: true, phone: true,
      defaultDeliveryCharge: true, isActive: true, deletedAt: true, deletedByName: true, createdAt: true,
      _count: { select: { storeRoleAssignments: true } },
    },
  });
  const rows: ManagedStoreRow[] = stores.map((store) => ({
    id: store.id,
    name: store.name,
    code: store.code,
    type: store.type,
    address: store.address,
    phone: store.phone,
    defaultDeliveryCharge: store.defaultDeliveryCharge.toString(),
    isActive: store.isActive,
    deletedAt: store.deletedAt,
    deletedByName: store.deletedByName,
    createdAt: store.createdAt,
    state: storeLifecycleState(store),
    userAssignmentCount: store._count.storeRoleAssignments,
  }));
  return {
    active: rows.filter((row) => row.state === 'ACTIVE'),
    inactive: rows.filter((row) => row.state === 'INACTIVE'),
    deleted: rows.filter((row) => row.state === 'DELETED'),
  };
}

/** True when the actor may open Store Management (UI convenience). */
export function canManageStores(actor: SessionUser): boolean {
  return can(actor, 'stores.manage');
}
