import 'server-only';

import { parseEngineRowGeneration } from '../services/engine-sync';

import { prisma } from '@/lib/db';
import { NotFoundError } from '@/lib/errors';
import { canInStore, requireStorePermission } from '@/lib/auth/authorize';
import type { SessionUser } from '@/lib/auth/session';
import { listAvailableConnections, type AvailableConnection } from '@/features/integrations/server';
import type { SpreadsheetColumnMapping } from '../../domain/mapping-policy';
import type { WorksheetRowGeneration } from '@/features/spreadsheet-automation/domain/worksheet-config';
import { spreadsheetSyncBacklog } from '../services/sync-worker';

export type SpreadsheetDestinationView = {
  id: string;
  connectionId: string;
  spreadsheetId: string;
  spreadsheetTitle: string | null;
  worksheetId: number;
  worksheetTitle: string;
  headerRow: number;
  dataStartRow: number;
  matchingColumnIndex: number;
  mappings: SpreadsheetColumnMapping[];
  /** Null = legacy one-row-per-order destination. */
  keyColumnIndex: number | null;
  /** Parsed engine row-generation configuration; null = legacy destination. */
  rowGeneration: WorksheetRowGeneration | null;
  isEnabled: boolean;
  configVersion: number;
  syncedOrders: number;
  failedOrders: number;
  lastSyncedAt: string | null;
  lastError: string | null;
  lastErrorAt: string | null;
};

export type SpreadsheetManagerData = {
  store: { id: string; name: string; code: string };
  profileEnabled: boolean;
  destinations: SpreadsheetDestinationView[];
  connections: AvailableConnection[];
  workerEndpointConfigured: boolean;
  /** Distinct orders with claimable (non-parked) queue rows for this store. */
  pendingOrders: number;
  /** Distinct orders whose queue rows are parked (attention required, not retried automatically). */
  parkedOrders: number;
  /**
   * Read-only probe that the enqueue triggers actually exist on THIS
   * database: a deployment that has not applied the sync migrations would
   * otherwise silently never queue anything.
   */
  triggersInstalled: boolean;
  recentOrders: Array<{ id: string; code: string; orderDate: string }>;
};

export function workerEndpointConfigured(): boolean {
  // NOTE: name kept for internal call sites; the UI reports this as
  // 'endpoint configured', never as proof a scheduler is running.
  const secret = process.env.ORDER_SPREADSHEET_SYNC_CRON_SECRET?.trim();
  return Boolean(secret && Buffer.byteLength(secret, 'utf8') >= 32);
}

/**
 * Read-only probe for the enqueue machinery on the CONNECTED database: the
 * trigger functions exist and the Order/OrderLine triggers are installed.
 * A deployment that has not applied the sync migrations fails this check —
 * the UI then says exactly that instead of leaving orders silently unsynced.
 */
async function spreadsheetSyncTriggersInstalled(): Promise<boolean> {
  try {
    const rows = await prisma.$queryRaw<Array<{ ok: boolean }>>`
      SELECT (
        EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'bms_enqueue_order_spreadsheet_sync')
        AND EXISTS (
          SELECT 1
          FROM pg_trigger AS t JOIN pg_class AS c ON c."oid" = t."tgrelid"
          WHERE NOT t."tgisinternal" AND c."relname" = 'Order'
            AND t."tgname" = 'bms_order_spreadsheet_sync_order'
        )
        AND EXISTS (
          SELECT 1
          FROM pg_trigger AS t JOIN pg_class AS c ON c."oid" = t."tgrelid"
          WHERE NOT t."tgisinternal" AND c."relname" = 'OrderLine'
            AND t."tgname" = 'bms_order_spreadsheet_sync_order_line'
        )
      ) AS ok
    `;
    return rows[0]?.ok === true;
  } catch {
    // An unreadable catalog is unexpected (pg_catalog is PUBLIC-readable):
    // never warn spuriously — the CLI diagnostic performs deep verification.
    return true;
  }
}

function parseMappings(raw: unknown): SpreadsheetColumnMapping[] {
  if (!Array.isArray(raw)) return [];
  const mappings: SpreadsheetColumnMapping[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const record = entry as Record<string, unknown>;
    if (typeof record.columnIndex === 'number' && typeof record.template === 'string') {
      mappings.push({ columnIndex: record.columnIndex, template: record.template });
    }
  }
  return mappings.sort((a, b) => a.columnIndex - b.columnIndex);
}

export async function getSpreadsheetSyncManagerData(
  user: SessionUser,
  storeId: string,
): Promise<SpreadsheetManagerData> {
  requireStorePermission(user, storeId, 'orders.spreadsheet.manage');
  const store = await prisma.store.findUnique({
    where: { id: storeId },
    select: { id: true, name: true, code: true, deletedAt: true },
  });
  if (!store || store.deletedAt) throw new NotFoundError('Store');

  const profile = await prisma.orderSpreadsheetProfile.findUnique({
    where: { storeId },
    select: {
      enabled: true,
      destinations: {
        orderBy: [{ spreadsheetTitle: 'asc' }, { worksheetTitle: 'asc' }],
        select: {
          id: true,
          connectionId: true,
          spreadsheetId: true,
          spreadsheetTitle: true,
          worksheetId: true,
          worksheetTitle: true,
          headerRow: true,
          dataStartRow: true,
          matchingColumnIndex: true,
          mappings: true,
          keyColumnIndex: true,
          rowGeneration: true,
          isEnabled: true,
          configVersion: true,
        },
      },
    },
  });

  const destinations: SpreadsheetDestinationView[] = await Promise.all(
    (profile?.destinations ?? []).map(async (destination) => {
      const [syncedOrders, failedOrders, latestSync, latestFailure] = await Promise.all([
        prisma.orderSpreadsheetSyncState.count({ where: { destinationId: destination.id, lastSyncedAt: { not: null } } }),
        prisma.orderSpreadsheetSyncState.count({ where: { destinationId: destination.id, lastError: { not: null } } }),
        prisma.orderSpreadsheetSyncState.findFirst({
          where: { destinationId: destination.id, lastSyncedAt: { not: null } },
          orderBy: { lastSyncedAt: 'desc' },
          select: { lastSyncedAt: true },
        }),
        prisma.orderSpreadsheetSyncLog.findFirst({
          where: { destinationId: destination.id, outcome: { in: ['FAILURE', 'CONFLICT'] } },
          orderBy: { createdAt: 'desc' },
          select: { errorMessage: true, createdAt: true },
        }),
      ]);
      return {
        id: destination.id,
        connectionId: destination.connectionId,
        spreadsheetId: destination.spreadsheetId,
        spreadsheetTitle: destination.spreadsheetTitle,
        worksheetId: destination.worksheetId,
        worksheetTitle: destination.worksheetTitle,
        headerRow: destination.headerRow,
        dataStartRow: destination.dataStartRow,
        matchingColumnIndex: destination.matchingColumnIndex,
        mappings: parseMappings(destination.mappings),
        keyColumnIndex: destination.keyColumnIndex,
        rowGeneration: parseEngineRowGeneration(destination.rowGeneration),
        isEnabled: destination.isEnabled,
        configVersion: destination.configVersion,
        syncedOrders,
        failedOrders,
        lastSyncedAt: latestSync?.lastSyncedAt?.toISOString() ?? null,
        lastError: latestFailure?.errorMessage ?? null,
        lastErrorAt: latestFailure?.createdAt?.toISOString() ?? null,
      };
    }),
  );

  const [connections, pendingOrders, parkedOrders, triggersInstalled, recentOrders] = await Promise.all([
    listAvailableConnections(user, { service: 'spreadsheet', storeId }),
    spreadsheetSyncBacklog(storeId),
    prisma.$queryRaw<Array<{ count: bigint }>>`
      SELECT COUNT(DISTINCT queue."orderId")::bigint AS count
      FROM "OrderSpreadsheetSyncOutbox" AS queue
      JOIN "Order" AS o ON o."id" = queue."orderId"
      WHERE queue."parkedAt" IS NOT NULL AND o."storeId" = ${storeId}
    `,
    spreadsheetSyncTriggersInstalled(),
    prisma.order.findMany({
      where: { storeId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 10,
      select: { id: true, code: true, orderDate: true },
    }),
  ]);

  return {
    store: { id: store.id, name: store.name, code: store.code },
    profileEnabled: profile?.enabled ?? false,
    destinations,
    connections,
    workerEndpointConfigured: workerEndpointConfigured(),
    pendingOrders,
    parkedOrders: Number(parkedOrders[0]?.count ?? BigInt(0)),
    triggersInstalled,
    recentOrders: recentOrders.map((o) => ({ id: o.id, code: o.code, orderDate: o.orderDate.toISOString() })),
  };
}

/** Stores whose spreadsheet profile this user may manage (for All-Stores mode). */
export async function listManageableSpreadsheetStores(
  user: SessionUser,
): Promise<Array<{ id: string; name: string; code: string }>> {
  const stores = await prisma.store.findMany({
    where: { isActive: true, deletedAt: null },
    select: { id: true, name: true, code: true },
    orderBy: { name: 'asc' },
  });
  return stores.filter((store) => canInStore(user, store.id, 'orders.spreadsheet.manage'));
}
