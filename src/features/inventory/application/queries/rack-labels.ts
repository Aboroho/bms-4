import 'server-only';

import { Prisma } from '@prisma/client';

import { prisma } from '@/lib/db';
import { DomainError, ForbiddenError } from '@/lib/errors';
import { getStoresWithPermission, type PermissionSubject } from '@/lib/auth/authorize';

import { MAX_RACK_LABEL_SELECTION } from '@/features/inventory/domain/rack-labels';

/**
 * Rack label search: racks from the whole database, never only the selected
 * store, but strictly limited to the stores the caller is authorized for.
 * Authorization is `inventory.racks.view` only — printing labels needs no
 * rack-manage rights — and the store set is always resolved from the session,
 * never from the client.
 */

export type RackLabelRackRow = {
  id: string;
  number: number;
  storeName: string;
};

export type RackLabelSearchInput = {
  q?: string;
  /** Optional store filter; must be one of the caller's authorized stores. */
  storeId?: string | null;
  page: number;
  pageSize?: number;
};

/**
 * Store ids whose racks this user may list: every active store for a Super
 * Administrator, otherwise exactly the stores where they hold
 * `inventory.racks.view`. Empty means the page is unreachable.
 */
export async function rackLabelStoreIds(user: PermissionSubject): Promise<string[]> {
  if (user.isSuperAdmin) {
    const stores = await prisma.store.findMany({ where: { isActive: true, deletedAt: null }, select: { id: true } });
    return stores.map((store) => store.id);
  }
  return getStoresWithPermission(user, 'inventory.racks.view');
}

async function authorizedStoreFilter(user: PermissionSubject, storeId?: string | null): Promise<string[]> {
  const authorized = await rackLabelStoreIds(user);
  if (authorized.length === 0) throw new ForbiddenError('You do not have permission to view racks.');
  if (!storeId) return authorized;
  if (!authorized.includes(storeId)) throw new ForbiddenError('You do not have permission to view racks in that store.');
  return [storeId];
}

/** Number search with the same `ILIKE` semantics as the rack list page. */
function numberSqlFilter(q: string) {
  return q ? Prisma.sql`AND CAST(ir."number" AS TEXT) ILIKE ${`%${q}%`}` : Prisma.empty;
}

async function authorizedStoreSql(user: PermissionSubject, storeId?: string | null): Promise<Prisma.Sql> {
  const storeIds = await authorizedStoreFilter(user, storeId);
  return Prisma.sql`ir."storeId" IN (${Prisma.join(storeIds)})`;
}

/** Paginated rack search for the rack label printer. */
export async function searchRackLabelRacks(
  user: PermissionSubject,
  input: RackLabelSearchInput,
): Promise<{ rows: RackLabelRackRow[]; total: number; page: number; pageCount: number }> {
  const storeSql = await authorizedStoreSql(user, input.storeId);
  const q = (input.q ?? '').trim();
  const filter = numberSqlFilter(q);
  const pageSize = Math.min(100, Math.max(1, Math.floor(input.pageSize ?? 24) || 24));
  const page = Math.max(1, Math.floor(input.page) || 1);

  const [rows, rawTotal] = await Promise.all([
    prisma.$queryRaw<Array<{ id: string; number: number; storeName: string }>>`
      SELECT ir."id", ir."number", s."name" AS "storeName"
      FROM "InventoryRack" ir
      JOIN "Store" s ON s."id" = ir."storeId"
      WHERE ${storeSql} ${filter}
      ORDER BY ir."number" ASC, ir."id" ASC
      LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}
    `,
    prisma.$queryRaw<Array<{ total: bigint }>>`
      SELECT COUNT(*) AS total
      FROM "InventoryRack" ir
      WHERE ${storeSql} ${filter}
    `,
  ]);

  const total = Number(rawTotal[0]?.total ?? 0);
  return {
    rows,
    total,
    page,
    pageCount: Math.max(1, Math.ceil(total / pageSize)),
  };
}

/**
 * The ENTIRE matching rack set for "Select all". Server-side by design: the
 * loaded page must never bound a selection. Capped so the payload stays small.
 */
export async function listAllRackLabelRacks(
  user: PermissionSubject,
  input: { q?: string; storeId?: string | null },
): Promise<{ racks: { id: string; number: number }[] }> {
  const storeSql = await authorizedStoreSql(user, input.storeId);
  const filter = numberSqlFilter((input.q ?? '').trim());

  const racks = await prisma.$queryRaw<Array<{ id: string; number: number }>>`
    SELECT ir."id", ir."number"
    FROM "InventoryRack" ir
    WHERE ${storeSql} ${filter}
    ORDER BY ir."number" ASC, ir."id" ASC
    LIMIT ${MAX_RACK_LABEL_SELECTION + 1}
  `;
  if (racks.length > MAX_RACK_LABEL_SELECTION) {
    throw new DomainError(
      `More than ${MAX_RACK_LABEL_SELECTION} racks match. Narrow the search or pick a store before selecting all.`,
      'RACK_LABEL_SELECTION_TOO_LARGE',
    );
  }
  return { racks };
}

/** Authorized stores with names, for the page's store filter. */
export async function listRackLabelStores(user: PermissionSubject): Promise<{ id: string; name: string }[]> {
  const storeIds = await rackLabelStoreIds(user);
  if (storeIds.length === 0) return [];
  return prisma.store.findMany({
    where: { id: { in: storeIds }, isActive: true, deletedAt: null },
    select: { id: true, name: true },
    orderBy: { name: 'asc' },
  });
}
