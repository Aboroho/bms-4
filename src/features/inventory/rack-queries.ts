import 'server-only';

import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { ConflictError, DomainError, ForbiddenError, NotFoundError } from '@/lib/errors';
import { canAccessStore, type SessionUser, type StoreContext } from '@/lib/auth/session';
import type { PermissionKey } from '@/lib/permissions';
import { planRackPick } from '@/features/inventory/rack-policy';

const RACK_LIST_PERMISSIONS: PermissionKey[] = ['inventory.racks.view', 'inventory.racks.manage'];
const RACK_PENDING_PERMISSIONS: PermissionKey[] = ['inventory.racks.view', 'inventory.racks.in', 'inventory.racks.out'];

type PageInput = { storeId: string; q?: string; page: number; pageSize: number };
type RawCount = number | bigint | string | Prisma.Decimal;

function countValue(value: RawCount): number {
  return Number(value);
}

export function parseRackPageNumber(value: string): number {
  const page = Number(value);
  return Number.isSafeInteger(page) && page > 0 ? Math.min(page, 2_147_483_647) : 1;
}

function pageOffset(page: number, pageSize: number): number {
  const safePage = Number.isSafeInteger(page) && page > 0 ? Math.min(page, 2_147_483_647) : 1;
  const safePageSize = Number.isSafeInteger(pageSize) ? Math.min(100, Math.max(1, pageSize)) : 20;
  return (safePage - 1) * safePageSize;
}

async function requireStorePermission(user: SessionUser, storeId: string, allowed: PermissionKey[]): Promise<void> {
  if (!user.isAdministrator && !allowed.some((permission) => user.permissions.has(permission))) {
    throw new ForbiddenError('You do not have permission to view this rack page.');
  }
  if (!canAccessStore(user, storeId)) throw new ForbiddenError('You do not have access to that store.');
  const store = await prisma.store.findUnique({ where: { id: storeId }, select: { isActive: true } });
  if (!store) throw new NotFoundError('Store');
  if (!store.isActive) throw new DomainError('The selected store is inactive.', 'INACTIVE_STORE');
}

/** Resolves a rack-specific store choice stored on the user's profile metadata. */
export async function getRackStoreSelection(
  user: SessionUser,
  context: StoreContext,
  requestedStoreId?: string,
) {
  const allowed = new Set(context.stores.map((store) => store.id));
  const record = await prisma.user.findUnique({ where: { id: user.id }, select: { metadata: true } });
  const metadata = record?.metadata && typeof record.metadata === 'object' && !Array.isArray(record.metadata)
    ? record.metadata as Record<string, unknown>
    : {};
  const preferred = typeof metadata.rackStoreId === 'string' ? metadata.rackStoreId : null;
  const requested = requestedStoreId && allowed.has(requestedStoreId) ? requestedStoreId : null;
  const remembered = preferred && allowed.has(preferred) ? preferred : null;
  const active = context.activeStoreId !== 'all' && allowed.has(context.activeStoreId) ? context.activeStoreId : null;
  const storeId = requested ?? remembered ?? active ?? context.stores[0]?.id ?? '';
  return {
    storeId,
    store: context.stores.find((store) => store.id === storeId) ?? null,
    stores: context.stores,
  };
}

export type RackOption = { id: string; number: number };

export async function listRackOptions(user: SessionUser, storeId: string, permissions = RACK_PENDING_PERMISSIONS): Promise<RackOption[]> {
  await requireStorePermission(user, storeId, permissions);
  return prisma.inventoryRack.findMany({
    where: { storeId },
    orderBy: [{ number: 'asc' }, { id: 'asc' }],
    select: { id: true, number: true },
  });
}

export type RackSummaryRow = {
  id: string;
  number: number;
  version: number;
  totalItems: number;
  totalVariants: number;
};

export async function listRackPage(user: SessionUser, input: PageInput): Promise<{ rows: RackSummaryRow[]; total: number }> {
  await requireStorePermission(user, input.storeId, RACK_LIST_PERMISSIONS);
  const q = input.q?.trim() ?? '';
  const filter = q ? Prisma.sql`AND CAST(ir."number" AS TEXT) ILIKE ${`%${q}%`}` : Prisma.empty;
  const offset = pageOffset(input.page, input.pageSize);
  const take = Math.min(100, Math.max(1, Math.floor(input.pageSize)));
  const [rawRows, rawTotal] = await Promise.all([
    prisma.$queryRaw<Array<{ id: string; number: number; version: number; totalItems: RawCount; totalVariants: RawCount }>>`
      SELECT ir."id", ir."number", ir."version",
        COALESCE(SUM(rs."quantity"), 0) AS "totalItems",
        COUNT(DISTINCT rs."stockItemId") AS "totalVariants"
      FROM "InventoryRack" ir
      LEFT JOIN "RackStock" rs ON rs."rackId" = ir."id" AND rs."quantity" > 0
      WHERE ir."storeId" = ${input.storeId} ${filter}
      GROUP BY ir."id", ir."number", ir."version"
      ORDER BY ir."number" ASC, ir."id" ASC
      LIMIT ${take} OFFSET ${offset}
    `,
    prisma.$queryRaw<Array<{ total: RawCount }>>`
      SELECT COUNT(*) AS total FROM "InventoryRack" ir
      WHERE ir."storeId" = ${input.storeId} ${filter}
    `,
  ]);
  const canViewStock = user.isAdministrator || user.permissions.has('inventory.racks.view');
  return {
    rows: rawRows.map((row) => ({
      ...row,
      totalItems: canViewStock ? countValue(row.totalItems) : 0,
      totalVariants: canViewStock ? countValue(row.totalVariants) : 0,
    })),
    total: countValue(rawTotal[0]?.total ?? 0),
  };
}

export async function getRackCardDetails(user: SessionUser, storeId: string, rackId: string) {
  await requireStorePermission(user, storeId, ['inventory.racks.view']);
  const rack = await prisma.inventoryRack.findFirst({
    where: { id: rackId, storeId },
    select: { id: true, number: true },
  });
  if (!rack) throw new NotFoundError('Rack');
  const rows = await prisma.rackStock.findMany({
    where: { rackId, quantity: { gt: 0 } },
    orderBy: [{ stockItem: { title: 'asc' } }, { stockItem: { sku: 'asc' } }],
    select: {
      stockItemId: true,
      quantity: true,
      stockItem: {
        select: {
          sku: true,
          title: true,
          variantLabel: true,
          imageUrl: true,
          productId: true,
          product: { select: { primaryImage: true } },
          variant: { select: { imageUrl: true } },
        },
      },
    },
  });
  return {
    rack,
    items: rows.map(({ stockItemId, quantity, stockItem }) => ({
      stockItemId,
      quantity,
      sku: stockItem.sku,
      title: stockItem.title,
      variantLabel: stockItem.variantLabel,
      productId: stockItem.productId,
      imageUrl: stockItem.imageUrl ?? stockItem.variant?.imageUrl ?? stockItem.product.primaryImage,
    })),
  };
}

export type RackVariantSummary = {
  id: string;
  sku: string;
  title: string;
  variantLabel: string | null;
  productId: string;
  imageUrl: string | null;
  onHand: number;
  rackCount: number;
  pendingIn: number;
  pendingOut: number;
};

export async function listRackVariantPage(user: SessionUser, input: PageInput): Promise<{ rows: RackVariantSummary[]; total: number }> {
  await requireStorePermission(user, input.storeId, ['inventory.racks.view']);
  const q = input.q?.trim() ?? '';
  const filter = q
    ? Prisma.sql`AND (si."sku" ILIKE ${`%${q}%`} OR si."title" ILIKE ${`%${q}%`} OR COALESCE(si."variantLabel", '') ILIKE ${`%${q}%`})`
    : Prisma.empty;
  const offset = pageOffset(input.page, input.pageSize);
  const take = Math.min(100, Math.max(1, Math.floor(input.pageSize)));
  const [rawRows, rawTotal] = await Promise.all([
    prisma.$queryRaw<Array<{
      id: string;
      sku: string;
      title: string;
      variantLabel: string | null;
      productId: string;
      imageUrl: string | null;
      onHand: RawCount;
      rackCount: RawCount;
      pendingIn: RawCount;
      pendingOut: RawCount;
    }>>`
      SELECT si."id", si."sku", si."title", si."variantLabel", si."productId",
        COALESCE(si."imageUrl", pv."imageUrl", p."primaryImage") AS "imageUrl",
        COALESCE(b."onHand", 0) AS "onHand",
        COALESCE(r."rackCount", 0) AS "rackCount",
        COALESCE(rp."pendingIn", 0) AS "pendingIn",
        COALESCE(rp."pendingOut", 0) AS "pendingOut"
      FROM "StockItem" si
      INNER JOIN "Product" p ON p."id" = si."productId"
      LEFT JOIN "ProductVariant" pv ON pv."id" = si."variantId"
      LEFT JOIN (
        SELECT "stockItemId", SUM("quantity") AS "onHand"
        FROM "InventoryBalance"
        WHERE "storeId" = ${input.storeId} AND "bucket" IN ('AVAILABLE', 'BOOKED')
        GROUP BY "stockItemId"
      ) b ON b."stockItemId" = si."id"
      LEFT JOIN (
        SELECT rs."stockItemId", COUNT(*) AS "rackCount", SUM(rs."quantity") AS "rackQuantity"
        FROM "RackStock" rs
        INNER JOIN "InventoryRack" ir ON ir."id" = rs."rackId"
        WHERE ir."storeId" = ${input.storeId} AND rs."quantity" > 0
        GROUP BY rs."stockItemId"
      ) r ON r."stockItemId" = si."id"
      LEFT JOIN "RackPending" rp ON rp."storeId" = ${input.storeId} AND rp."stockItemId" = si."id"
      WHERE (COALESCE(b."onHand", 0) > 0 OR COALESCE(r."rackQuantity", 0) > 0 OR COALESCE(rp."pendingIn", 0) > 0 OR COALESCE(rp."pendingOut", 0) > 0)
        ${filter}
      ORDER BY si."title" ASC, si."variantLabel" ASC, si."sku" ASC
      LIMIT ${take} OFFSET ${offset}
    `,
    prisma.$queryRaw<Array<{ total: RawCount }>>`
      SELECT COUNT(*) AS total FROM (
        SELECT si."id"
        FROM "StockItem" si
        LEFT JOIN (
          SELECT "stockItemId", SUM("quantity") AS "onHand"
          FROM "InventoryBalance"
          WHERE "storeId" = ${input.storeId} AND "bucket" IN ('AVAILABLE', 'BOOKED')
          GROUP BY "stockItemId"
        ) b ON b."stockItemId" = si."id"
        LEFT JOIN (
          SELECT rs."stockItemId", SUM(rs."quantity") AS "rackQuantity"
          FROM "RackStock" rs
          INNER JOIN "InventoryRack" ir ON ir."id" = rs."rackId"
          WHERE ir."storeId" = ${input.storeId} AND rs."quantity" > 0
          GROUP BY rs."stockItemId"
        ) r ON r."stockItemId" = si."id"
        LEFT JOIN "RackPending" rp ON rp."storeId" = ${input.storeId} AND rp."stockItemId" = si."id"
        WHERE (COALESCE(b."onHand", 0) > 0 OR COALESCE(r."rackQuantity", 0) > 0 OR COALESCE(rp."pendingIn", 0) > 0 OR COALESCE(rp."pendingOut", 0) > 0)
          ${filter}
      ) variants
    `,
  ]);
  return {
    rows: rawRows.map((row) => ({
      ...row,
      onHand: countValue(row.onHand),
      rackCount: countValue(row.rackCount),
      pendingIn: countValue(row.pendingIn),
      pendingOut: countValue(row.pendingOut),
    })),
    total: countValue(rawTotal[0]?.total ?? 0),
  };
}

export async function getVariantRackDetails(user: SessionUser, storeId: string, stockItemId: string) {
  await requireStorePermission(user, storeId, ['inventory.racks.view']);
  const stockItem = await prisma.stockItem.findUnique({
    where: { id: stockItemId },
    select: { id: true, sku: true, productId: true },
  });
  if (!stockItem) throw new NotFoundError('Variant');
  const rows = await prisma.rackStock.findMany({
    where: { stockItemId, quantity: { gt: 0 }, rack: { storeId } },
    orderBy: [{ rack: { number: 'asc' } }, { rackId: 'asc' }],
    select: { quantity: true, rack: { select: { id: true, number: true } } },
  });
  return { stockItem, racks: rows.map((row) => ({ ...row.rack, quantity: row.quantity })) };
}

export type PendingRackRow = {
  stockItemId: string;
  sku: string;
  title: string;
  variantLabel: string | null;
  productId: string;
  imageUrl: string | null;
  pendingIn: number;
  pendingOut: number;
  version: number;
  rackStocks: Array<{ rackId: string; rackNumber: number; quantity: number; version: number }>;
};

export async function listPendingRackPage(
  user: SessionUser,
  input: PageInput & { task: 'IN' | 'OUT' },
): Promise<{ rows: PendingRackRow[]; total: number }> {
  await requireStorePermission(user, input.storeId, RACK_PENDING_PERMISSIONS);
  if (input.task === 'IN' && !user.isAdministrator && !user.permissions.has('inventory.racks.view') && !user.permissions.has('inventory.racks.in')) {
    throw new ForbiddenError('You do not have permission to view rack-in work.');
  }
  if (input.task === 'OUT' && !user.isAdministrator && !user.permissions.has('inventory.racks.view') && !user.permissions.has('inventory.racks.out')) {
    throw new ForbiddenError('You do not have permission to view rack-out work.');
  }
  const q = input.q?.trim() ?? '';
  const where: Prisma.RackPendingWhereInput = {
    storeId: input.storeId,
    ...(input.task === 'IN' ? { pendingIn: { gt: 0 } } : { pendingOut: { gt: 0 } }),
    ...(q ? {
      stockItem: {
        OR: [
          { sku: { contains: q, mode: 'insensitive' } },
          { title: { contains: q, mode: 'insensitive' } },
          { variantLabel: { contains: q, mode: 'insensitive' } },
        ],
      },
    } : {}),
  };
  const [records, total] = await Promise.all([
    prisma.rackPending.findMany({
      where,
      orderBy: [{ stockItem: { title: 'asc' } }, { stockItem: { sku: 'asc' } }],
      skip: pageOffset(input.page, input.pageSize),
      take: Math.min(100, Math.max(1, Math.floor(input.pageSize))),
      select: {
        stockItemId: true,
        pendingIn: true,
        pendingOut: true,
        version: true,
        stockItem: {
          select: {
            sku: true,
            title: true,
            variantLabel: true,
            imageUrl: true,
            productId: true,
            product: { select: { primaryImage: true } },
            variant: { select: { imageUrl: true } },
          },
        },
      },
    }),
    prisma.rackPending.count({ where }),
  ]);
  const visibleItemIds = records.map((row) => row.stockItemId);
  const stockRows = input.task === 'OUT' && visibleItemIds.length ? await prisma.rackStock.findMany({
    where: { stockItemId: { in: visibleItemIds }, quantity: { gt: 0 }, rack: { storeId: input.storeId } },
    orderBy: [{ rack: { number: 'asc' } }, { rackId: 'asc' }],
    select: { stockItemId: true, rackId: true, quantity: true, version: true, rack: { select: { number: true } } },
  }) : [];
  const stocksByItem = new Map<string, Array<{ rackId: string; rackNumber: number; quantity: number; version: number }>>();
  for (const stock of stockRows) {
    const itemStocks = stocksByItem.get(stock.stockItemId) ?? [];
    itemStocks.push({ rackId: stock.rackId, rackNumber: stock.rack.number, quantity: stock.quantity, version: stock.version });
    stocksByItem.set(stock.stockItemId, itemStocks);
  }
  return {
    rows: records.map((row) => ({
      stockItemId: row.stockItemId,
      sku: row.stockItem.sku,
      title: row.stockItem.title,
      variantLabel: row.stockItem.variantLabel,
      productId: row.stockItem.productId,
      imageUrl: row.stockItem.imageUrl ?? row.stockItem.variant?.imageUrl ?? row.stockItem.product.primaryImage,
      pendingIn: row.pendingIn,
      pendingOut: row.pendingOut,
      version: row.version,
      rackStocks: stocksByItem.get(row.stockItemId) ?? [],
    })),
    total,
  };
}

export async function createRackOutPlan(
  user: SessionUser,
  input: { storeId: string; stockItemId: string; expectedPendingVersion: number; expectedPendingOut: number },
) {
  await requireStorePermission(user, input.storeId, ['inventory.racks.out']);
  const pending = await prisma.rackPending.findUnique({
    where: { storeId_stockItemId: { storeId: input.storeId, stockItemId: input.stockItemId } },
    select: { pendingOut: true, version: true },
  });
  if (!pending || pending.version !== input.expectedPendingVersion || pending.pendingOut !== input.expectedPendingOut) {
    throw new ConflictError('Pending rack-out quantity changed. Refresh the page before generating a plan.');
  }
  const stock = await prisma.rackStock.findMany({
    where: { stockItemId: input.stockItemId, quantity: { gt: 0 }, rack: { storeId: input.storeId } },
    orderBy: [{ rack: { number: 'asc' } }, { rackId: 'asc' }],
    select: { rackId: true, quantity: true, version: true, rack: { select: { number: true } } },
  });
  const plan = planRackPick(pending.pendingOut, stock.map((row) => ({
    rackId: row.rackId,
    rackNumber: row.rack.number,
    quantity: row.quantity,
    version: row.version,
  })));
  return {
    storeId: input.storeId,
    stockItemId: input.stockItemId,
    expectedPendingVersion: pending.version,
    expectedPendingOut: pending.pendingOut,
    requested: plan.requested,
    planned: plan.planned,
    shortfall: plan.shortfall,
    rows: plan.rows.map((row) => ({
      rackId: row.rackId,
      rackNumber: row.rackNumber,
      quantity: row.quantityToPick,
      expectedRackQuantity: row.quantity,
      expectedStockVersion: row.version ?? 0,
    })),
  };
}

export type RackSuggestionRow = RackVariantSummary & {
  quantity: number;
  blockedByPending: boolean;
  plan: Array<{ rackId: string; rackNumber: number; quantity: number }>;
  shortfall: number;
};

export async function listRackSuggestionPage(user: SessionUser, input: PageInput): Promise<{ rows: RackSuggestionRow[]; total: number }> {
  await requireStorePermission(user, input.storeId, ['inventory.racks.view']);
  const q = input.q?.trim() ?? '';
  const filter = q
    ? Prisma.sql`AND (si."sku" ILIKE ${`%${q}%`} OR si."title" ILIKE ${`%${q}%`} OR COALESCE(si."variantLabel", '') ILIKE ${`%${q}%`})`
    : Prisma.empty;
  const offset = pageOffset(input.page, input.pageSize);
  const take = Math.min(100, Math.max(1, Math.floor(input.pageSize)));
  const demandSql = Prisma.sql`
    SELECT ol."stockItemId", SUM(ol."quantity") AS "quantity"
    FROM "OrderLine" ol
    INNER JOIN "Order" o ON o."id" = ol."orderId"
    WHERE o."storeId" = ${input.storeId}
      AND o."status" = 'READY_TO_DISPATCH'
      AND ol."status" = 'READY_TO_DISPATCH'
    GROUP BY ol."stockItemId"
  `;
  const [rawRows, rawTotal] = await Promise.all([
    prisma.$queryRaw<Array<{
      id: string;
      sku: string;
      title: string;
      variantLabel: string | null;
      productId: string;
      imageUrl: string | null;
      quantity: RawCount;
      pendingIn: RawCount;
      pendingOut: RawCount;
    }>>`
      SELECT si."id", si."sku", si."title", si."variantLabel", si."productId",
        COALESCE(si."imageUrl", pv."imageUrl", p."primaryImage") AS "imageUrl",
        demand."quantity", COALESCE(rp."pendingIn", 0) AS "pendingIn", COALESCE(rp."pendingOut", 0) AS "pendingOut"
      FROM (${demandSql}) AS demand
      INNER JOIN "StockItem" si ON si."id" = demand."stockItemId"
      INNER JOIN "Product" p ON p."id" = si."productId"
      LEFT JOIN "ProductVariant" pv ON pv."id" = si."variantId"
      LEFT JOIN "RackPending" rp ON rp."storeId" = ${input.storeId} AND rp."stockItemId" = si."id"
      WHERE 1 = 1 ${filter}
      ORDER BY si."title" ASC, si."variantLabel" ASC, si."sku" ASC
      LIMIT ${take} OFFSET ${offset}
    `,
    prisma.$queryRaw<Array<{ total: RawCount }>>`
      SELECT COUNT(*) AS total FROM (
        SELECT demand."stockItemId"
        FROM (${demandSql}) AS demand
        INNER JOIN "StockItem" si ON si."id" = demand."stockItemId"
        WHERE 1 = 1 ${filter}
      ) matches
    `,
  ]);
  const rows = rawRows.map((row) => ({
    id: row.id,
    sku: row.sku,
    title: row.title,
    variantLabel: row.variantLabel,
    productId: row.productId,
    imageUrl: row.imageUrl,
    quantity: countValue(row.quantity),
    onHand: 0,
    rackCount: 0,
    pendingIn: countValue(row.pendingIn),
    pendingOut: countValue(row.pendingOut),
    blockedByPending: countValue(row.pendingIn) > 0 || countValue(row.pendingOut) > 0,
    plan: [] as Array<{ rackId: string; rackNumber: number; quantity: number }>,
    shortfall: 0,
  }));
  const itemIds = rows.map((row) => row.id);
  const rackStock = itemIds.length ? await prisma.rackStock.findMany({
    where: { stockItemId: { in: itemIds }, quantity: { gt: 0 }, rack: { storeId: input.storeId } },
    orderBy: [{ rack: { number: 'asc' } }, { rackId: 'asc' }],
    select: { stockItemId: true, rackId: true, quantity: true, rack: { select: { number: true } } },
  }) : [];
  const candidatesByItem = new Map<string, Array<{ rackId: string; rackNumber: number; quantity: number }>>();
  for (const row of rackStock) {
    const candidates = candidatesByItem.get(row.stockItemId) ?? [];
    candidates.push({ rackId: row.rackId, rackNumber: row.rack.number, quantity: row.quantity });
    candidatesByItem.set(row.stockItemId, candidates);
  }
  for (const row of rows) {
    if (row.blockedByPending) continue;
    const planned = planRackPick(row.quantity, candidatesByItem.get(row.id) ?? []);
    row.plan = planned.rows.map(({ rackId, rackNumber, quantityToPick }) => ({ rackId, rackNumber, quantity: quantityToPick }));
    row.shortfall = planned.shortfall;
  }
  return { rows, total: countValue(rawTotal[0]?.total ?? 0) };
}

export type RackTransferItem = {
  stockItemId: string;
  sku: string;
  title: string;
  variantLabel: string | null;
  imageUrl: string | null;
  quantityA: number;
  quantityB: number;
  versionA: number;
  versionB: number;
};

export async function listRackTransferItems(
  user: SessionUser,
  input: PageInput & { rackAId: string; rackBId: string },
): Promise<{ rows: RackTransferItem[]; total: number }> {
  await requireStorePermission(user, input.storeId, ['inventory.racks.transfer']);
  if (input.rackAId === input.rackBId) throw new ConflictError('Choose two different racks.');
  const racks = await prisma.inventoryRack.findMany({
    where: { id: { in: [input.rackAId, input.rackBId] }, storeId: input.storeId },
    select: { id: true },
  });
  if (racks.length !== 2) throw new ConflictError('Both racks must belong to the selected store.');
  const q = input.q?.trim() ?? '';
  const filter = q
    ? Prisma.sql`AND (si."sku" ILIKE ${`%${q}%`} OR si."title" ILIKE ${`%${q}%`} OR COALESCE(si."variantLabel", '') ILIKE ${`%${q}%`})`
    : Prisma.empty;
  const offset = pageOffset(input.page, input.pageSize);
  const take = Math.min(100, Math.max(1, Math.floor(input.pageSize)));
  const [rawRows, rawTotal] = await Promise.all([
    prisma.$queryRaw<Array<{
      stockItemId: string;
      sku: string;
      title: string;
      variantLabel: string | null;
      imageUrl: string | null;
      quantityA: RawCount;
      quantityB: RawCount;
      versionA: RawCount;
      versionB: RawCount;
    }>>`
      SELECT si."id" AS "stockItemId", si."sku", si."title", si."variantLabel",
        COALESCE(si."imageUrl", pv."imageUrl", p."primaryImage") AS "imageUrl",
        SUM(CASE WHEN rs."rackId" = ${input.rackAId} THEN rs."quantity" ELSE 0 END) AS "quantityA",
        SUM(CASE WHEN rs."rackId" = ${input.rackBId} THEN rs."quantity" ELSE 0 END) AS "quantityB",
        COALESCE(MAX(CASE WHEN rs."rackId" = ${input.rackAId} THEN rs."version" END), 0) AS "versionA",
        COALESCE(MAX(CASE WHEN rs."rackId" = ${input.rackBId} THEN rs."version" END), 0) AS "versionB"
      FROM "RackStock" rs
      INNER JOIN "StockItem" si ON si."id" = rs."stockItemId"
      INNER JOIN "Product" p ON p."id" = si."productId"
      LEFT JOIN "ProductVariant" pv ON pv."id" = si."variantId"
      WHERE rs."rackId" IN (${input.rackAId}, ${input.rackBId}) ${filter}
      GROUP BY si."id", si."sku", si."title", si."variantLabel", si."imageUrl", pv."imageUrl", p."primaryImage"
      HAVING SUM(rs."quantity") > 0
      ORDER BY si."title" ASC, si."variantLabel" ASC, si."sku" ASC
      LIMIT ${take} OFFSET ${offset}
    `,
    prisma.$queryRaw<Array<{ total: RawCount }>>`
      SELECT COUNT(*) AS total FROM (
        SELECT rs."stockItemId"
        FROM "RackStock" rs
        INNER JOIN "StockItem" si ON si."id" = rs."stockItemId"
        WHERE rs."rackId" IN (${input.rackAId}, ${input.rackBId}) AND rs."quantity" > 0 ${filter}
        GROUP BY rs."stockItemId"
      ) variants
    `,
  ]);
  return {
    rows: rawRows.map((row) => ({
      stockItemId: row.stockItemId,
      sku: row.sku,
      title: row.title,
      variantLabel: row.variantLabel,
      imageUrl: row.imageUrl,
      quantityA: countValue(row.quantityA),
      quantityB: countValue(row.quantityB),
      versionA: countValue(row.versionA),
      versionB: countValue(row.versionB),
    })),
    total: countValue(rawTotal[0]?.total ?? 0),
  };
}
