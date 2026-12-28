import 'server-only';
import { type Tx } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';
import { dec } from '@/lib/money';
import { ForbiddenError, NotFoundError, ValidationError } from '@/lib/errors';
import { CACHE_DOMAINS, invalidateCacheDomainsAfterCommit } from '@/lib/cache';
import { recordActivity } from '@/lib/activity';

import {
  conflictingDistrictAssignments,
  MAX_DELIVERY_GROUPS,
  storeDistrictKey,
} from '@/features/store-delivery/domain/store-delivery.policy';
import type { PermissionKey } from '@/lib/permissions';
import { canInStore } from '@/lib/auth/authorize';
import type { SessionUser } from '@/lib/auth/session';

/**
 * Store delivery charges are configuration, so they reuse the existing
 * `settings.manage` grant rather than introducing a second permission system.
 */
function assertPermission(user: SessionUser, storeId: string, permission: PermissionKey) {
  if (!canInStore(user, storeId, permission)) {
    throw new ForbiddenError(`You need the "${permission}" permission in that store to perform this action.`);
  }
}

type GroupInput = {
  name: string;
  priority: number;
  deliveryCharge: string;
  districts: string[];
};

type StoreSnapshot = {
  defaultDeliveryCharge: string;
  groups: Array<{ id: string; name: string; priority: number; deliveryCharge: string; districts: string[] }>;
};

async function requireStore(tx: Tx, storeId: string) {
  const store = await tx.store.findUnique({ where: { id: storeId }, select: { id: true, name: true, code: true } });
  if (!store) throw new NotFoundError('Store');
  return store;
}

async function snapshot(tx: Tx, storeId: string): Promise<StoreSnapshot> {
  const store = await tx.store.findUniqueOrThrow({
    where: { id: storeId },
    select: {
      defaultDeliveryCharge: true,
      deliveryChargeGroups: {
        orderBy: [{ priority: 'desc' }, { name: 'asc' }],
        select: {
          id: true,
          name: true,
          priority: true,
          deliveryCharge: true,
          districts: { orderBy: { district: 'asc' }, select: { district: true } },
        },
      },
    },
  });
  return {
    defaultDeliveryCharge: String(store.defaultDeliveryCharge),
    groups: store.deliveryChargeGroups.map((group) => ({
      id: group.id,
      name: group.name,
      priority: group.priority,
      deliveryCharge: String(group.deliveryCharge),
      districts: group.districts.map((entry) => entry.district),
    })),
  };
}

/**
 * Name, priority and district ownership are unique per store, so "the highest
 * priority group for a district" always has exactly one answer. The database
 * enforces priorities and district keys; assigning the same district to two
 * groups is rejected here with the owning group named.
 */
async function assertGroupRules(tx: Tx, storeId: string, input: GroupInput, groupId?: string) {
  const groups = await tx.storeDeliveryChargeGroup.findMany({
    where: { storeId },
    select: { id: true, name: true, priority: true, districts: { select: { district: true } } },
  });

  if (groups.length >= MAX_DELIVERY_GROUPS && !groupId) {
    throw new ValidationError(`A store can have at most ${MAX_DELIVERY_GROUPS} delivery groups.`);
  }
  const others = groups.filter((group) => group.id !== groupId);
  const samePriority = others.find((group) => group.priority === input.priority);
  if (samePriority) {
    throw new ValidationError(`Priority ${input.priority} is already used by "${samePriority.name}". Choose another priority.`, {
      priority: ['Priority must be unique for this store'],
    });
  }
  const sameName = others.find((group) => group.name.toLowerCase() === input.name.toLowerCase());
  if (sameName) {
    throw new ValidationError(`A delivery group named "${sameName.name}" already exists for this store.`, {
      name: ['Group names must be unique for this store'],
    });
  }
  const conflicts = conflictingDistrictAssignments(
    groups.map((group) => ({ id: group.id, name: group.name, districts: group.districts.map((entry) => entry.district) })),
    input.districts,
    groupId,
  );
  if (conflicts.length > 0) {
    const first = conflicts[0];
    throw new ValidationError(
      `${conflicts.map((conflict) => conflict.district).join(', ')} ${conflicts.length === 1 ? 'is' : 'are'} already assigned to "${first.groupName}". A district belongs to one group per store.`,
      { districts: [`Also assigned to "${first.groupName}"`] },
    );
  }
}

async function replaceDistricts(tx: Tx, storeId: string, groupId: string, districts: string[]) {
  await tx.storeDeliveryChargeDistrict.deleteMany({ where: { groupId } });
  if (districts.length === 0) return;
  await tx.storeDeliveryChargeDistrict.createMany({
    data: districts.map((district) => ({
      storeId,
      groupId,
      district,
      districtKey: storeDistrictKey(district),
    })),
  });
}

async function auditStoreChange(
  tx: Tx,
  user: SessionUser,
  params: {
    action: string;
    storeId: string;
    storeName: string;
    storeCode: string;
    reason: string;
    before: StoreSnapshot;
    after: StoreSnapshot;
  },
) {
  await recordActivity(tx, user, {
    module: 'settings',
    action: params.action,
    entityType: 'Store',
    entityId: params.storeId,
    entityRef: params.storeCode,
    storeId: params.storeId,
    reason: params.reason,
    beforeData: { storeName: params.storeName, ...params.before },
    afterData: { storeName: params.storeName, ...params.after },
  });
}

async function refreshDeliveryCaches() {
  await invalidateCacheDomainsAfterCommit([CACHE_DOMAINS.ecommercePublicConfig]);
}

/** Save the store's fallback delivery charge. */
export async function updateStoreDefaultDeliveryCharge(
  user: SessionUser,
  input: { storeId: string; defaultDeliveryCharge: string },
) {
  assertPermission(user, input.storeId, 'store.delivery.manage');
  const result = await withTransaction(async (tx) => {
    const store = await requireStore(tx, input.storeId);
    const before = await snapshot(tx, store.id);
    if (dec(before.defaultDeliveryCharge).toFixed(2) === dec(input.defaultDeliveryCharge).toFixed(2)) {
      return { storeId: store.id, changed: false };
    }
    await tx.store.update({ where: { id: store.id }, data: { defaultDeliveryCharge: input.defaultDeliveryCharge } });
    const after = await snapshot(tx, store.id);
    await auditStoreChange(tx, user, {
      action: 'STORE_DELIVERY_DEFAULT_UPDATE',
      storeId: store.id,
      storeName: store.name,
      storeCode: store.code,
      reason: 'Default delivery charge changes apply to future quotes and orders; existing orders keep their stored charge.',
      before,
      after,
    });
    return { storeId: store.id, changed: true };
  });
  if (result.changed) await refreshDeliveryCaches();
  return result;
}

export async function createStoreDeliveryGroup(user: SessionUser, input: GroupInput & { storeId: string }) {
  assertPermission(user, input.storeId, 'store.delivery.manage');
  const result = await withTransaction(async (tx) => {
    const store = await requireStore(tx, input.storeId);
    await assertGroupRules(tx, store.id, input);
    const before = await snapshot(tx, store.id);
    const created = await tx.storeDeliveryChargeGroup.create({
      data: { storeId: store.id, name: input.name, priority: input.priority, deliveryCharge: input.deliveryCharge },
      select: { id: true },
    });
    await replaceDistricts(tx, store.id, created.id, input.districts);
    const after = await snapshot(tx, store.id);
    await auditStoreChange(tx, user, {
      action: 'STORE_DELIVERY_GROUP_CREATE',
      storeId: store.id,
      storeName: store.name,
      storeCode: store.code,
      reason: 'A store delivery-charge group was added.',
      before,
      after,
    });
    return { storeId: store.id, groupId: created.id };
  });
  await refreshDeliveryCaches();
  return result;
}

export async function updateStoreDeliveryGroup(user: SessionUser, input: GroupInput & { groupId: string }) {
  const result = await withTransaction(async (tx) => {
    const existing = await tx.storeDeliveryChargeGroup.findUnique({
      where: { id: input.groupId },
      select: { id: true, storeId: true },
    });
    if (!existing) throw new NotFoundError('Delivery group');
    assertPermission(user, existing.storeId, 'store.delivery.manage');
    const store = await requireStore(tx, existing.storeId);
    await assertGroupRules(tx, store.id, input, existing.id);
    const before = await snapshot(tx, store.id);
    await tx.storeDeliveryChargeGroup.update({
      where: { id: existing.id },
      data: { name: input.name, priority: input.priority, deliveryCharge: input.deliveryCharge },
    });
    await replaceDistricts(tx, store.id, existing.id, input.districts);
    const after = await snapshot(tx, store.id);
    await auditStoreChange(tx, user, {
      action: 'STORE_DELIVERY_GROUP_UPDATE',
      storeId: store.id,
      storeName: store.name,
      storeCode: store.code,
      reason: 'A store delivery-charge group changed. The new rates apply to future quotes and orders.',
      before,
      after,
    });
    return { storeId: store.id, groupId: existing.id };
  });
  await refreshDeliveryCaches();
  return result;
}

export async function deleteStoreDeliveryGroup(user: SessionUser, input: { groupId: string }) {
  const result = await withTransaction(async (tx) => {
    const existing = await tx.storeDeliveryChargeGroup.findUnique({
      where: { id: input.groupId },
      select: { id: true, name: true, storeId: true, districts: { select: { district: true } } },
    });
    if (!existing) throw new NotFoundError('Delivery group');
    assertPermission(user, existing.storeId, 'store.delivery.manage');
    const store = await requireStore(tx, existing.storeId);
    const before = await snapshot(tx, store.id);
    await tx.storeDeliveryChargeGroup.delete({ where: { id: existing.id } });
    const after = await snapshot(tx, store.id);
    await auditStoreChange(tx, user, {
      action: 'STORE_DELIVERY_GROUP_DELETE',
      storeId: store.id,
      storeName: store.name,
      storeCode: store.code,
      reason: 'A store delivery-charge group was deleted; its districts now follow the store default charge.',
      before,
      after,
    });
    return { storeId: store.id, deleted: existing.name, districts: existing.districts.map((entry) => entry.district) };
  });
  await refreshDeliveryCaches();
  return result;
}

/**
 * Accessible priority ordering: swap the group's priority with its nearest
 * neighbour. No drag-and-drop, so this works from a keyboard and on a phone.
 */
export async function moveStoreDeliveryGroup(
  user: SessionUser,
  input: { groupId: string; direction: 'up' | 'down' },
) {
  const result = await withTransaction(async (tx) => {
    const existing = await tx.storeDeliveryChargeGroup.findUnique({
      where: { id: input.groupId },
      select: { id: true, storeId: true, priority: true },
    });
    if (!existing) throw new NotFoundError('Delivery group');
    assertPermission(user, existing.storeId, 'store.delivery.manage');
    const store = await requireStore(tx, existing.storeId);
    const neighbour = await tx.storeDeliveryChargeGroup.findFirst({
      where: {
        storeId: store.id,
        id: { not: existing.id },
        priority: input.direction === 'up' ? { gt: existing.priority } : { lt: existing.priority },
      },
      orderBy: { priority: input.direction === 'up' ? 'asc' : 'desc' },
      select: { id: true, priority: true },
    });
    if (!neighbour) {
      return { storeId: store.id, moved: false };
    }
    const before = await snapshot(tx, store.id);
    // Two updates inside one transaction: the unique (storeId, priority) index is
    // deferred to the commit, and both rows move together.
    await tx.storeDeliveryChargeGroup.update({ where: { id: existing.id }, data: { priority: -1 } });
    await tx.storeDeliveryChargeGroup.update({ where: { id: neighbour.id }, data: { priority: existing.priority } });
    await tx.storeDeliveryChargeGroup.update({ where: { id: existing.id }, data: { priority: neighbour.priority } });
    const after = await snapshot(tx, store.id);
    await auditStoreChange(tx, user, {
      action: 'STORE_DELIVERY_GROUP_REORDER',
      storeId: store.id,
      storeName: store.name,
      storeCode: store.code,
      reason: 'Delivery-group priorities were reordered.',
      before,
      after,
    });
    return { storeId: store.id, moved: true };
  });
  if (result.moved) await refreshDeliveryCaches();
  return result;
}
