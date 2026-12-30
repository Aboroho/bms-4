import 'server-only';

import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import {
  getSpreadsheetServiceForSystem,
  type SpreadsheetBatchMutation,
  type SpreadsheetService,
} from '@/features/integrations/server';
import { columnIndexToLetter, sortMappings, type SpreadsheetColumnMapping } from '../../domain/mapping-policy';
import { classifySyncError, retryDelaySeconds, type ClassifiedSyncError } from '../../domain/sync-policy';
import { validateTemplate } from '../../domain/template-parser';
import { loadOrderSnapshot, type LoadedOrderSnapshot } from './order-snapshot';
import { buildAppendRow, buildMappedCells, locateOrderRow } from './spreadsheet-upsert';

/**
 * Bounded durable worker for order spreadsheet synchronization.
 *
 * Claims coalesced outbox rows under a lease, loads the LATEST order
 * snapshot (never a queued payload), and syncs each enabled destination
 * independently, grouped by workbook+connection. Successful destinations
 * are recorded immediately, so a retry after a partial failure never
 * repeats them for the same generation+configuration. Google failures are
 * classified (retryable backoff vs attention-required) and can never roll
 * back or fail a BMS business operation — they only affect this queue.
 */

export type SpreadsheetServiceResolver = (input: {
  connectionId: string;
  storeId: string;
}) => Promise<SpreadsheetService>;

export type ProcessOutboxOptions = {
  limit?: number;
  /** Epoch-ms deadline; claimed-but-unprocessed rows are released untouched. */
  deadlineAtMs?: number;
  leaseSeconds?: number;
  resolveService?: SpreadsheetServiceResolver;
};

export type ProcessOutboxResult = {
  claimed: number;
  completed: number;
  failed: number;
  conflicts: number;
  /** Rows parked this run (permanent/attention/conflict — manual fix required). */
  parked: number;
};

type ClaimedRow = { orderId: string; scopeKey: string; generation: bigint; attempts: number };

type DestinationRow = {
  id: string;
  connectionId: string;
  spreadsheetId: string;
  spreadsheetTitle: string | null;
  worksheetId: number;
  worksheetTitle: string;
  dataStartRow: number;
  matchingColumnIndex: number;
  mappings: SpreadsheetColumnMapping[];
  configVersion: number;
  storeId: string;
};

const DEFAULT_LEASE_SECONDS = 120;

async function claimOutbox(limit: number, leaseToken: string, leaseSeconds: number): Promise<ClaimedRow[]> {
  const bounded = Math.max(1, Math.min(100, Math.floor(limit)));
  return prisma.$transaction(
    (tx) =>
      tx.$queryRaw<Array<ClaimedRow>>(Prisma.sql`
        WITH selected AS (
          SELECT "orderId", "scopeKey"
          FROM "OrderSpreadsheetSyncOutbox"
          WHERE "isPending" = true
            AND "parkedAt" IS NULL
            AND ("leaseUntil" IS NULL OR "leaseUntil" <= CURRENT_TIMESTAMP)
          ORDER BY "updatedAt" ASC, "orderId" ASC, "scopeKey" ASC
          FOR UPDATE SKIP LOCKED
          LIMIT ${bounded}
        )
        UPDATE "OrderSpreadsheetSyncOutbox" AS queue
        SET "leaseToken" = ${leaseToken},
            "leaseUntil" = CURRENT_TIMESTAMP + make_interval(secs => ${leaseSeconds}),
            "attempts" = queue."attempts" + 1,
            "lastError" = NULL
        FROM selected
        WHERE queue."orderId" = selected."orderId" AND queue."scopeKey" = selected."scopeKey"
        RETURNING queue."orderId", queue."scopeKey", queue."generation", queue."attempts"
      `),
    { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
  );
}

async function markOutboxDone(orderId: string, scopeKey: string, generation: bigint, leaseToken: string): Promise<void> {
  await prisma.$executeRaw(Prisma.sql`
    UPDATE "OrderSpreadsheetSyncOutbox"
    SET "processedGeneration" = GREATEST("processedGeneration", ${generation}),
        "isPending" = ("generation" > ${generation}),
        "leaseToken" = NULL,
        "leaseUntil" = NULL,
        "lastError" = NULL,
        "updatedAt" = CURRENT_TIMESTAMP
    WHERE "orderId" = ${orderId} AND "scopeKey" = ${scopeKey} AND "leaseToken" = ${leaseToken}
  `);
}

async function releaseOutbox(
  orderId: string,
  scopeKey: string,
  leaseToken: string,
  delaySeconds: number,
  errorCode: string,
): Promise<void> {
  await prisma.$executeRaw(Prisma.sql`
    UPDATE "OrderSpreadsheetSyncOutbox"
    SET "leaseToken" = NULL,
        "leaseUntil" = CURRENT_TIMESTAMP + make_interval(secs => ${delaySeconds}),
        "lastError" = ${errorCode},
        "updatedAt" = CURRENT_TIMESTAMP
    WHERE "orderId" = ${orderId} AND "scopeKey" = ${scopeKey} AND "leaseToken" = ${leaseToken}
  `);
}

/**
 * Parks a row whose remaining failures cannot recover by retrying
 * (permanent, attention-required, or conflict). Parked rows stay pending
 * and visible (state/log rows carry the reason) but are not claimed again
 * until a manual retry, a fixing configuration change, or a fresh order
 * change revives them.
 */
async function parkOutbox(
  orderId: string,
  scopeKey: string,
  leaseToken: string,
  reasonCode: string,
): Promise<void> {
  await prisma.$executeRaw(Prisma.sql`
    UPDATE "OrderSpreadsheetSyncOutbox"
    SET "parkedAt" = CURRENT_TIMESTAMP,
        "parkReason" = ${reasonCode},
        "leaseToken" = NULL,
        "leaseUntil" = NULL,
        "lastError" = ${reasonCode},
        "updatedAt" = CURRENT_TIMESTAMP
    WHERE "orderId" = ${orderId} AND "scopeKey" = ${scopeKey} AND "leaseToken" = ${leaseToken}
  `);
}

function parseMappings(raw: Prisma.JsonValue): SpreadsheetColumnMapping[] | null {
  if (!Array.isArray(raw)) return null;
  const mappings: SpreadsheetColumnMapping[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
    const { columnIndex, template } = entry as Record<string, unknown>;
    if (typeof columnIndex !== 'number' || typeof template !== 'string') return null;
    mappings.push({ columnIndex, template });
  }
  return mappings;
}

type DestinationOutcome =
  | { destinationId: string; status: 'SUCCESS'; operation: 'APPEND' | 'UPDATE' }
  | { destinationId: string; status: 'FAILURE' | 'CONFLICT'; operation: 'APPEND' | 'UPDATE' | 'CONFLICT'; error: ClassifiedSyncError };

export async function processOrderSpreadsheetOutbox(options: ProcessOutboxOptions = {}): Promise<ProcessOutboxResult> {
  const limit = options.limit ?? 25;
  const leaseSeconds = options.leaseSeconds ?? DEFAULT_LEASE_SECONDS;
  const resolveService: SpreadsheetServiceResolver =
    options.resolveService ?? (({ connectionId, storeId }) => getSpreadsheetServiceForSystem({ connectionId, storeId }));
  const leaseToken = randomUUID();
  const claimed = await claimOutbox(limit, leaseToken, leaseSeconds);
  const result: ProcessOutboxResult = { claimed: claimed.length, completed: 0, failed: 0, conflicts: 0, parked: 0 };

  const recordLog = async (input: {
    destination: DestinationRow;
    snapshot: LoadedOrderSnapshot;
    outcome: 'SUCCESS' | 'FAILURE' | 'CONFLICT';
    operation: 'APPEND' | 'UPDATE' | 'CONFLICT';
    attempts: number;
    error?: ClassifiedSyncError;
  }) => {
    await prisma.orderSpreadsheetSyncLog
      .create({
        data: {
          destinationId: input.destination.id,
          orderId: input.snapshot.orderId,
          orderCode: input.snapshot.code,
          storeId: input.snapshot.storeId,
          spreadsheetTitle: input.destination.spreadsheetTitle,
          worksheetTitle: input.destination.worksheetTitle,
          outcome: input.outcome,
          operation: input.operation,
          attempts: input.attempts,
          errorCode: input.error?.code ?? null,
          errorMessage: input.error?.message ?? null,
        },
      })
      .catch(() => undefined);
  };

  const recordStateError = async (destination: DestinationRow, snapshot: LoadedOrderSnapshot, error: ClassifiedSyncError) => {
    await prisma.orderSpreadsheetSyncState
      .upsert({
        where: { destinationId_orderId: { destinationId: destination.id, orderId: snapshot.orderId } },
        create: {
          destinationId: destination.id,
          orderId: snapshot.orderId,
          // lastSyncedOrderCode means "last code successfully written to the
          // sheet" — a failed attempt must never stamp it, or the row
          // locator would mistake an unsynced code for a deleted row.
          lastSyncedOrderCode: null,
          lastSyncedGeneration: BigInt(0),
          configVersion: destination.configVersion,
          lastError: error.message,
        },
        update: { lastError: error.message },
      })
      .catch(() => undefined);
  };

  for (let index = 0; index < claimed.length; index += 1) {
    const lease = claimed[index]!;
    if (options.deadlineAtMs && Date.now() > options.deadlineAtMs) {
      // Release this and every remaining claim untouched (lease already
      // expired semantics: leaseUntil = now) so the next run picks them up.
      for (const remaining of claimed.slice(index)) {
        await releaseOutbox(remaining.orderId, remaining.scopeKey, leaseToken, 0, 'worker-deadline').catch(() => undefined);
      }
      break;
    }

    const snapshot = await loadOrderSnapshot(prisma, lease.orderId).catch(() => null);
    if (!snapshot) {
      // Order no longer exists: never touch external rows; just drain.
      await markOutboxDone(lease.orderId, lease.scopeKey, lease.generation, leaseToken).catch(() => undefined);
      result.completed += 1;
      continue;
    }

    // Scope '' = every enabled destination (normal order changes); a
    // destination id = only that destination (targeted historical sync or
    // targeted retry). A removed/disabled target simply drains the row.
    const destinationRows = await prisma.orderSpreadsheetDestination.findMany({
      where: {
        isEnabled: true,
        ...(lease.scopeKey ? { id: lease.scopeKey } : {}),
        profile: { storeId: snapshot.storeId, enabled: true },
      },
      select: {
        id: true,
        connectionId: true,
        spreadsheetId: true,
        spreadsheetTitle: true,
        worksheetId: true,
        worksheetTitle: true,
        dataStartRow: true,
        matchingColumnIndex: true,
        mappings: true,
        configVersion: true,
        profile: { select: { storeId: true } },
      },
    });
    const destinations: DestinationRow[] = destinationRows.map((row) => ({
      id: row.id,
      connectionId: row.connectionId,
      spreadsheetId: row.spreadsheetId,
      spreadsheetTitle: row.spreadsheetTitle,
      worksheetId: row.worksheetId,
      worksheetTitle: row.worksheetTitle,
      dataStartRow: row.dataStartRow,
      matchingColumnIndex: row.matchingColumnIndex,
      mappings: parseMappings(row.mappings) ?? [],
      configVersion: row.configVersion,
      storeId: row.profile.storeId,
    }));

    const states = destinations.length
      ? await prisma.orderSpreadsheetSyncState.findMany({
          where: { orderId: snapshot.orderId, destinationId: { in: destinations.map((d) => d.id) } },
          select: { destinationId: true, lastSyncedOrderCode: true, lastSyncedGeneration: true, configVersion: true, lastError: true },
        })
      : [];
    const stateByDestination = new Map(states.map((s) => [s.destinationId, s]));

    const outcomes = new Map<string, DestinationOutcome>();
    const pending = destinations.filter((destination) => {
      const state = stateByDestination.get(destination.id);
      // Already succeeded for this exact generation + configuration: a
      // retry must not repeat this destination.
      return !(
        state &&
        state.lastSyncedGeneration >= lease.generation &&
        state.configVersion === destination.configVersion &&
        state.lastSyncedOrderCode === snapshot.code &&
        state.lastError === null
      );
    });

    const failDestination = async (
      destination: DestinationRow,
      error: ClassifiedSyncError,
      operation: 'APPEND' | 'UPDATE' | 'CONFLICT',
    ) => {
      outcomes.set(destination.id, {
        destinationId: destination.id,
        status: error.kind === 'CONFLICT' ? 'CONFLICT' : 'FAILURE',
        operation,
        error,
      });
      await recordStateError(destination, snapshot, error);
      await recordLog({
        destination,
        snapshot,
        outcome: error.kind === 'CONFLICT' ? 'CONFLICT' : 'FAILURE',
        operation,
        attempts: lease.attempts,
        error,
      });
    };

    // Group by workbook + connection: one service per group, one batched
    // mutation call per group.
    const groups = new Map<string, DestinationRow[]>();
    for (const destination of pending) {
      const key = `${destination.spreadsheetId}\u0000${destination.connectionId}`;
      groups.set(key, [...(groups.get(key) ?? []), destination]);
    }

    for (const group of groups.values()) {
      const first = group[0]!;
      let service: SpreadsheetService;
      try {
        service = await resolveService({ connectionId: first.connectionId, storeId: snapshot.storeId });
      } catch (error) {
        const classified = classifySyncError(error);
        for (const destination of group) await failDestination(destination, classified, 'UPDATE');
        continue;
      }

      let metadata;
      try {
        metadata = await service.getSpreadsheetMetadata(first.spreadsheetId);
      } catch (error) {
        const classified = classifySyncError(error);
        for (const destination of group) await failDestination(destination, classified, 'UPDATE');
        continue;
      }
      const titleByWorksheetId = new Map(metadata.worksheets.map((w) => [w.sheetId, w.title]));

      const resolvable: Array<{ destination: DestinationRow; title: string }> = [];
      for (const destination of group) {
        // Defensive re-validation of the stored mapping (config may have
        // been edited by hand in the database).
        const templateErrors = destination.mappings.flatMap((m) => validateTemplate(m.template));
        if (destination.mappings.length === 0 || templateErrors.length > 0) {
          await failDestination(
            destination,
            { kind: 'PERMANENT', code: 'INVALID_MAPPING', message: 'This destination\u2019s column mapping is invalid. Edit the destination to fix it.' },
            'UPDATE',
          );
          continue;
        }
        const title = titleByWorksheetId.get(destination.worksheetId);
        if (!title) {
          await failDestination(
            destination,
            { kind: 'PERMANENT', code: 'WORKSHEET_NOT_FOUND', message: 'The configured worksheet no longer exists in this workbook. Edit the destination to choose it again.' },
            'UPDATE',
          );
          continue;
        }
        resolvable.push({ destination, title });
      }
      if (resolvable.length === 0) continue;

      let matchingResults;
      try {
        matchingResults = await service.readRanges({
          spreadsheetId: first.spreadsheetId,
          ranges: resolvable.map(
            ({ destination, title }) =>
              `'${title.replace(/'/g, "''")}'!${columnIndexToLetter(destination.matchingColumnIndex)}${destination.dataStartRow}:${columnIndexToLetter(destination.matchingColumnIndex)}`,
          ),
        });
      } catch (error) {
        const classified = classifySyncError(error);
        for (const { destination } of resolvable) await failDestination(destination, classified, 'UPDATE');
        continue;
      }

      const mutations: SpreadsheetBatchMutation[] = [];
      const planned = new Map<string, { destination: DestinationRow; title: string; operation: 'APPEND' | 'UPDATE' }>();
      for (let i = 0; i < resolvable.length; i += 1) {
        const { destination, title } = resolvable[i]!;
        const state = stateByDestination.get(destination.id);
        const location = locateOrderRow({
          matchingColumnValues: matchingResults[i]?.values ?? [],
          dataStartRow: destination.dataStartRow,
          currentCode: snapshot.code,
          lastSyncedCode: state?.lastSyncedOrderCode ?? null,
        });
        if (location.action === 'conflict') {
          await failDestination(destination, location.error, 'CONFLICT');
          continue;
        }
        try {
          if (location.action === 'append') {
            const row = buildAppendRow(sortMappings(destination.mappings), snapshot.values);
            mutations.push({
              type: 'appendRow',
              worksheetId: destination.worksheetId,
              worksheetTitle: title,
              startColumnIndex: row.startColumnIndex,
              startRow: destination.dataStartRow,
              values: row.values,
            });
            planned.set(destination.id, { destination, title, operation: 'APPEND' });
          } else {
            mutations.push({
              type: 'updateRow',
              worksheetId: destination.worksheetId,
              worksheetTitle: title,
              row: location.row,
              cells: buildMappedCells(destination.mappings, snapshot.values),
            });
            planned.set(destination.id, { destination, title, operation: 'UPDATE' });
          }
        } catch (error) {
          await failDestination(destination, classifySyncError(error), 'UPDATE');
        }
      }
      if (planned.size === 0) continue;

      try {
        await service.applyBatchMutations({ spreadsheetId: first.spreadsheetId, mutations });
      } catch (error) {
        const classified = classifySyncError(error);
        for (const { destination, operation } of planned.values()) {
          await failDestination(destination, classified, operation);
        }
        continue;
      }

      for (const { destination, operation } of planned.values()) {
        await prisma.orderSpreadsheetSyncState
          .upsert({
            where: { destinationId_orderId: { destinationId: destination.id, orderId: snapshot.orderId } },
            create: {
              destinationId: destination.id,
              orderId: snapshot.orderId,
              lastSyncedOrderCode: snapshot.code,
              lastSyncedGeneration: lease.generation,
              configVersion: destination.configVersion,
              lastSyncedAt: new Date(),
              lastError: null,
            },
            update: {
              lastSyncedOrderCode: snapshot.code,
              lastSyncedGeneration: lease.generation,
              configVersion: destination.configVersion,
              lastSyncedAt: new Date(),
              lastError: null,
            },
          })
          .catch(() => undefined);
        outcomes.set(destination.id, { destinationId: destination.id, status: 'SUCCESS', operation });
        await recordLog({ destination, snapshot, outcome: 'SUCCESS', operation, attempts: lease.attempts });
      }
    }

    const failures = [...outcomes.values()].filter(
      (o): o is Extract<DestinationOutcome, { status: 'FAILURE' | 'CONFLICT' }> => o.status !== 'SUCCESS',
    );
    result.conflicts += failures.filter((o) => o.status === 'CONFLICT').length;
    if (failures.length > 0) result.failed += failures.length;

    if (failures.length === 0) {
      await markOutboxDone(lease.orderId, lease.scopeKey, lease.generation, leaseToken).catch(() => undefined);
      result.completed += 1;
    } else if (failures.some((f) => f.error.kind === 'RETRYABLE')) {
      // At least one destination may recover on its own: back off and retry.
      const delay = retryDelaySeconds('RETRYABLE', lease.attempts) + Math.floor(Math.random() * 10);
      await releaseOutbox(lease.orderId, lease.scopeKey, leaseToken, delay, failures[0]!.error.code).catch(() => undefined);
    } else {
      // Every remaining failure is permanent, attention-required, or a
      // conflict: park instead of retrying hourly forever. Successful
      // destinations keep their state, so a later revival skips them.
      await parkOutbox(lease.orderId, lease.scopeKey, leaseToken, failures[0]!.error.code).catch(() => undefined);
      result.parked += 1;
    }
  }

  return result;
}

/** Pending queue size for operational status surfaces. */
export async function spreadsheetSyncBacklog(storeId?: string): Promise<number> {
  const rows = await prisma.$queryRaw<Array<{ count: bigint }>>(Prisma.sql`
    SELECT COUNT(*) AS count FROM (
      SELECT DISTINCT queue."orderId"
      FROM "OrderSpreadsheetSyncOutbox" AS queue
      JOIN "Order" AS o ON o."id" = queue."orderId"
      WHERE queue."isPending" = true AND queue."parkedAt" IS NULL
        AND (${storeId ?? null}::text IS NULL OR o."storeId" = ${storeId ?? null})
    ) AS pending_orders
  `);
  return Number(rows[0]?.count ?? 0);
}
