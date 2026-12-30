import 'server-only';

import { prisma } from '@/lib/db';
import { NotFoundError } from '@/lib/errors';
import { requireStorePermission } from '@/lib/auth/authorize';
import type { SessionUser } from '@/lib/auth/session';
import { spreadsheetSyncBacklog } from '../services/sync-worker';
import { workerEndpointConfigured } from './get-profile';

export type SpreadsheetSyncLogView = {
  id: string;
  destinationId: string | null;
  orderCode: string | null;
  spreadsheetTitle: string | null;
  worksheetTitle: string | null;
  outcome: 'SUCCESS' | 'FAILURE' | 'CONFLICT';
  operation: 'APPEND' | 'UPDATE' | 'CONFLICT';
  attempts: number;
  errorCode: string | null;
  errorMessage: string | null;
  createdAt: string;
};

export async function getSyncHistory(
  user: SessionUser,
  input: { storeId: string; destinationId?: string | null; limit?: number },
): Promise<SpreadsheetSyncLogView[]> {
  requireStorePermission(user, input.storeId, 'orders.spreadsheet.manage');
  if (input.destinationId) {
    const destination = await prisma.orderSpreadsheetDestination.findUnique({
      where: { id: input.destinationId },
      select: { profile: { select: { storeId: true } } },
    });
    if (!destination || destination.profile.storeId !== input.storeId) {
      throw new NotFoundError('Spreadsheet destination');
    }
  }
  const take = Math.max(1, Math.min(100, Math.floor(input.limit ?? 50)));
  const logs = await prisma.orderSpreadsheetSyncLog.findMany({
    where: {
      storeId: input.storeId,
      ...(input.destinationId ? { destinationId: input.destinationId } : {}),
    },
    orderBy: { createdAt: 'desc' },
    take,
    select: {
      id: true,
      destinationId: true,
      orderCode: true,
      spreadsheetTitle: true,
      worksheetTitle: true,
      outcome: true,
      operation: true,
      attempts: true,
      errorCode: true,
      errorMessage: true,
      createdAt: true,
    },
  });
  return logs.map((log) => ({ ...log, createdAt: log.createdAt.toISOString() }));
}

export type SpreadsheetSyncStatus = {
  pendingOrders: number;
  workerEndpointConfigured: boolean;
  profileEnabled: boolean;
  enabledDestinations: number;
  destinationsNeedingAttention: number;
};

/** Operational status for one store's spreadsheet synchronization. */
export async function getSpreadsheetSyncStatus(
  user: SessionUser,
  storeId: string,
): Promise<SpreadsheetSyncStatus> {
  requireStorePermission(user, storeId, 'orders.spreadsheet.manage');
  const [profile, destinationsNeedingAttention] = await Promise.all([
    prisma.orderSpreadsheetProfile.findUnique({
      where: { storeId },
      select: { enabled: true, destinations: { select: { isEnabled: true } } },
    }),
    prisma.orderSpreadsheetSyncState.count({
      where: { lastError: { not: null }, destination: { profile: { storeId } } },
    }),
  ]);
  return {
    pendingOrders: await spreadsheetSyncBacklog(storeId),
    workerEndpointConfigured: workerEndpointConfigured(),
    profileEnabled: profile?.enabled ?? false,
    enabledDestinations: (profile?.destinations ?? []).filter((d) => d.isEnabled).length,
    destinationsNeedingAttention,
  };
}
