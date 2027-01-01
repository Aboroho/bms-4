import 'server-only';

import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import {
  getSpreadsheetServiceForSystem,
  type SpreadsheetBatchMutation,
  type SpreadsheetService,
} from '@/features/integrations/server';
import { columnIndexToLetter, sortMappings, type SpreadsheetColumnMapping } from '../../domain/mapping-policy';
import { classifySyncError, engineConfigInvalid, retryDelaySeconds, type ClassifiedSyncError } from '../../domain/sync-policy';
import { loadOrderAggregate, loadOrderSnapshot, type LoadedOrderSnapshot } from './order-snapshot';
import { syncDestinationWithEngine, parseEngineRowGeneration } from './engine-sync';
import { validateTemplate } from '../../domain/template-parser';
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
  /**
   * Restrict claiming to ONE store's orders (permission-checked manual
   * processing from the sync dialog). Unset (the cron endpoint) processes
   * every store exactly as before — same lease, locks and generation
   * machinery either way.
   */
  storeId?: string;
  /**
   * Test seam ONLY (never set in production): invoked after this lease's
   * advisory locks are acquired but before the snapshot/destinations are
   * reloaded under them, so tests can mutate destination rows inside the
   * exact enable-between-loads race window.
   */
  afterLocksAcquired?: (lease: { orderId: string; scopeKey: string; generation: bigint }) => Promise<void>;
};

export type ProcessOutboxResult = {
  claimed: number;
  completed: number;
  failed: number;
  conflicts: number;
  /** Rows parked this run (permanent/attention/conflict — manual fix required). */
  parked: number;
  /** Rows deferred this run because another worker holds the order+destination lock. */
  deferred: number;
};

type ClaimedRow = { orderId: string; scopeKey: string; generation: bigint; attempts: number };

type DestinationRow = {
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
  /** Null = legacy one-row-per-order mode; set = engine-managed destination. */
  keyColumnIndex: number | null;
  /** Persisted engine row-generation configuration (raw JSON). */
  rowGeneration: Prisma.JsonValue | null;
  configVersion: number;
  storeId: string;
};

const DEFAULT_LEASE_SECONDS = 120;

async function claimOutbox(limit: number, leaseToken: string, leaseSeconds: number, storeId?: string): Promise<ClaimedRow[]> {
  const bounded = Math.max(1, Math.min(100, Math.floor(limit)));
  return prisma.$transaction(
    (tx) =>
      tx.$queryRaw<Array<ClaimedRow>>(Prisma.sql`
        WITH selected AS (
          SELECT queue."orderId", queue."scopeKey"
          FROM "OrderSpreadsheetSyncOutbox" AS queue
          ${storeId ? Prisma.sql`JOIN "Order" AS o ON o."id" = queue."orderId"` : Prisma.empty}
          WHERE queue."isPending" = true
            AND queue."parkedAt" IS NULL
            AND (queue."leaseUntil" IS NULL OR queue."leaseUntil" <= CURRENT_TIMESTAMP)
            ${storeId ? Prisma.sql`AND o."storeId" = ${storeId}` : Prisma.empty}
          ORDER BY queue."updatedAt" ASC, queue."orderId" ASC, queue."scopeKey" ASC
          FOR UPDATE OF queue SKIP LOCKED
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

/**
 * Completes the exact generation this worker claimed. The lease-token check
 * proves no other worker owns the row; the generation check (via CASE) means
 * a worker that processed generation N can never mark a newer generation
 * N+1 done — but it may clear its own lease so N+1 becomes claimable at once.
 * All checks happen atomically in this one UPDATE.
 */
async function markOutboxDone(orderId: string, scopeKey: string, generation: bigint, leaseToken: string): Promise<void> {
  await prisma.$executeRaw(Prisma.sql`
    UPDATE "OrderSpreadsheetSyncOutbox"
    SET "processedGeneration" = GREATEST("processedGeneration", ${generation}),
        "isPending" = CASE WHEN "generation" = ${generation} THEN false ELSE "isPending" END,
        "leaseToken" = NULL,
        "leaseUntil" = NULL,
        "lastError" = CASE WHEN "generation" = ${generation} THEN NULL ELSE "lastError" END,
        "updatedAt" = CURRENT_TIMESTAMP
    WHERE "orderId" = ${orderId} AND "scopeKey" = ${scopeKey} AND "leaseToken" = ${leaseToken}
  `);
}

/**
 * Releases the lease back for retry. Only the lease holder (token match) can
 * release. The backoff and error code apply only when the row still holds
 * the exact generation this worker claimed; if a newer generation arrived
 * meanwhile, the lease is simply cleared (no backoff, no error stamp) so the
 * newer work is eligible immediately.
 */
async function releaseOutbox(
  orderId: string,
  scopeKey: string,
  leaseToken: string,
  generation: bigint,
  delaySeconds: number,
  errorCode: string,
): Promise<void> {
  await prisma.$executeRaw(Prisma.sql`
    UPDATE "OrderSpreadsheetSyncOutbox"
    SET "leaseToken" = NULL,
        "leaseUntil" = CASE
          WHEN "generation" = ${generation}
          THEN CURRENT_TIMESTAMP + make_interval(secs => ${delaySeconds})
          ELSE CURRENT_TIMESTAMP END,
        "lastError" = CASE WHEN "generation" = ${generation} THEN ${errorCode} ELSE "lastError" END,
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
/**
 * Parks only the exact generation this worker claimed. A stale worker that
 * processed generation N must never park a newer generation N+1 (even when
 * the enqueue preserved its lease token): the CASE leaves parkedAt/
 * parkReason untouched for newer generations, while still clearing the
 * stale worker's own lease so N+1 is claimable immediately.
 */
async function parkOutbox(
  orderId: string,
  scopeKey: string,
  leaseToken: string,
  generation: bigint,
  reasonCode: string,
): Promise<void> {
  await prisma.$executeRaw(Prisma.sql`
    UPDATE "OrderSpreadsheetSyncOutbox"
    SET "parkedAt" = CASE WHEN "generation" = ${generation} THEN CURRENT_TIMESTAMP ELSE "parkedAt" END,
        "parkReason" = CASE WHEN "generation" = ${generation} THEN ${reasonCode} ELSE "parkReason" END,
        "leaseToken" = NULL,
        "leaseUntil" = NULL,
        "lastError" = CASE WHEN "generation" = ${generation} THEN ${reasonCode} ELSE "lastError" END,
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

async function loadEnabledDestinations(storeId: string, scopeKey: string): Promise<DestinationRow[]> {
  // Scope '' = every enabled destination (normal order changes); a
  // destination id = only that destination (targeted historical sync or
  // targeted retry). A removed/disabled target simply drains the row.
  const destinationRows = await prisma.orderSpreadsheetDestination.findMany({
    where: {
      isEnabled: true,
      ...(scopeKey ? { id: scopeKey } : {}),
      profile: { storeId, enabled: true },
    },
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
      configVersion: true,
      profile: { select: { storeId: true } },
    },
  });
  return destinationRows.map((row) => ({
    id: row.id,
    connectionId: row.connectionId,
    spreadsheetId: row.spreadsheetId,
    spreadsheetTitle: row.spreadsheetTitle,
    worksheetId: row.worksheetId,
    worksheetTitle: row.worksheetTitle,
    headerRow: row.headerRow,
    dataStartRow: row.dataStartRow,
    matchingColumnIndex: row.matchingColumnIndex,
    mappings: parseMappings(row.mappings) ?? [],
    keyColumnIndex: row.keyColumnIndex,
    rowGeneration: row.rowGeneration,
    configVersion: row.configVersion,
    storeId: row.profile.storeId,
  }));
}

/**
 * Cross-worker serialization at the (order, destination) level.
 *
 * Two different outbox rows (all-destinations scope and a destination-scoped
 * row) for the same order can both target the same destination. Row leases
 * alone cannot stop both workers from locating "no row yet" and appending a
 * duplicate. A PostgreSQL session-level advisory lock per
 * (orderId, destinationId) key closes that race across processes, scopes,
 * overlapping crons, and manual retries.
 *
 * The lock lives on a dedicated `pg` connection owned by one
 * `processOrderSpreadsheetOutbox` invocation (advisory locks are
 * per-session, so sharing a connection between concurrent invocations would
 * defeat the exclusion). No database transaction is held open during Google
 * calls — the session lock is independent of any transaction, state writes
 * commit per destination on the Prisma pool, and a crashed worker's locks
 * die with its connection, so nothing can wedge permanently. Acquisition is
 * try-lock only: contention defers the lease instead of blocking or
 * deadlocking (keys are always acquired in sorted order anyway).
 */
type DestinationLockHandle = { keys: string[]; release: () => Promise<void> };

/**
 * Engine-managed destinations coordinate STRUCTURAL worksheet changes
 * (insert/delete rows) with a worksheet-level lock, so two orders syncing
 * the same worksheet can never interleave their inserts.
 */
function worksheetLockKey(destination: DestinationRow): string {
  return `bms-sheet-sync-ws:${destination.connectionId}:${destination.spreadsheetId}:${destination.worksheetId}`;
}

function isEngineDestination(destination: DestinationRow): boolean {
  return destination.keyColumnIndex !== null;
}

function destinationLockKey(orderId: string, destinationId: string): string {
  return `bms-sheet-sync:${orderId}:${destinationId}`;
}

function lockConnectionString(): string | null {
  const raw = process.env.DATABASE_URL;
  if (!raw) return null;
  try {
    const url = new URL(raw);
    url.searchParams.delete('schema');
    return url.toString();
  } catch {
    return raw;
  }
}

/**
 * Exported for targeted PostgreSQL tests of acquisition-failure cleanup
 * only; production callers use it through `processOrderSpreadsheetOutbox`.
 *
 * Try-locks every key in order, releasing the keys already held when any
 * key cannot be locked. Cleanup is best-effort: if a release itself fails
 * (the connection may be broken), `onUnsafeCleanup` fires so the caller
 * can end the dedicated connection — session-level advisory locks die with
 * their connection, which is the only way to guarantee no stale locks
 * survive a failed acquisition attempt.
 */
export async function tryAcquireDestinationLocks(
  client: Client,
  keys: string[],
  onUnsafeCleanup?: () => void,
): Promise<DestinationLockHandle | null> {
  const acquired: string[] = [];
  const releaseAcquired = async (): Promise<boolean> => {
    let allReleased = true;
    for (const key of acquired) {
      try {
        await client.query('SELECT pg_advisory_unlock(hashtextextended($1, 0))', [key]);
      } catch {
        allReleased = false;
      }
    }
    return allReleased;
  };
  try {
    for (const key of keys) {
      const res = await client.query<{ locked: boolean }>(
        'SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS locked',
        [key],
      );
      if (!res.rows[0]?.locked) {
        if (!(await releaseAcquired())) onUnsafeCleanup?.();
        return null;
      }
      acquired.push(key);
    }
  } catch {
    // A query threw mid-acquisition: never leak the locks held so far.
    if (!(await releaseAcquired())) onUnsafeCleanup?.();
    return null;
  }
  let released = false;
  return {
    keys: acquired,
    release: async () => {
      if (released) return;
      released = true;
      if (!(await releaseAcquired())) onUnsafeCleanup?.();
    },
  };
}

function combineLockHandles(handles: DestinationLockHandle[]): DestinationLockHandle {
  return {
    keys: handles.flatMap((handle) => handle.keys),
    release: async () => {
      for (const handle of handles) await handle.release();
    },
  };
}

export async function processOrderSpreadsheetOutbox(options: ProcessOutboxOptions = {}): Promise<ProcessOutboxResult> {
  const limit = options.limit ?? 25;
  const leaseSeconds = options.leaseSeconds ?? DEFAULT_LEASE_SECONDS;
  const resolveService: SpreadsheetServiceResolver =
    options.resolveService ?? (({ connectionId, storeId }) => getSpreadsheetServiceForSystem({ connectionId, storeId }));
  const leaseToken = randomUUID();
  const claimed = await claimOutbox(limit, leaseToken, leaseSeconds, options.storeId);
  const result: ProcessOutboxResult = { claimed: claimed.length, completed: 0, failed: 0, conflicts: 0, parked: 0, deferred: 0 };

  // One dedicated pg connection per invocation for advisory locks (locks are
  // per-session; concurrent invocations must never share one). Created
  // lazily; if it breaks mid-run its locks die with the connection and the
  // rest of this invocation defers instead of risking unsynchronized writes.
  const lockClientRef: { client: Client | null } = { client: null };
  let lockClientBroken = false;
  // A failed lock cleanup means session-level locks may linger on this
  // dedicated connection: end it immediately so they die with it instead
  // of blocking other workers for the rest of this invocation.
  const onUnsafeLockCleanup = async (): Promise<void> => {
    lockClientBroken = true;
    const client = lockClientRef.client;
    lockClientRef.client = null;
    if (client) await client.end().catch(() => undefined);
  };
  const ensureLockClient = async (): Promise<Client | null> => {
    if (lockClientBroken) return null;
    if (lockClientRef.client) return lockClientRef.client;
    const connectionString = lockConnectionString();
    if (!connectionString) {
      lockClientBroken = true;
      return null;
    }
    try {
      const client = new Client({ connectionString });
      client.on('error', () => {
        lockClientBroken = true;
        if (lockClientRef.client === client) lockClientRef.client = null;
      });
      await client.connect();
      lockClientRef.client = client;
      return client;
    } catch {
      lockClientBroken = true;
      return null;
    }
  };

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

  // State recording is snapshot-stamp-guarded and atomic: a worker that
  // processed an older snapshot can never overwrite state recorded from a
  // newer snapshot (code, config version, or error), and per-scope generation
  // counters only move forward (GREATEST). The two counters are independent:
  // lastSyncedGeneration tracks the all-destinations scope, while
  // lastSyncedScopedGeneration tracks destination-scoped queue rows — queue
  // generations from different scopes are never compared against each other.
  const recordStateError = async (destination: DestinationRow, snapshot: LoadedOrderSnapshot, error: ClassifiedSyncError) => {
    await prisma
      .$executeRaw(Prisma.sql`
        INSERT INTO "OrderSpreadsheetSyncState" (
          "id", "destinationId", "orderId", "lastSyncedOrderCode",
          "lastSyncedGeneration", "lastSyncedScopedGeneration", "configVersion",
          "lastSyncedOrderUpdatedAt", "lastError", "createdAt", "updatedAt"
        ) VALUES (
          ${randomUUID()}, ${destination.id}, ${snapshot.orderId}, NULL,
          0, 0, ${destination.configVersion}, NULL, ${error.message},
          CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
        )
        ON CONFLICT ("destinationId", "orderId") DO UPDATE SET
          "lastError" = CASE
            WHEN "OrderSpreadsheetSyncState"."lastSyncedOrderUpdatedAt" IS NULL
              OR ${snapshot.updatedAt} >= "OrderSpreadsheetSyncState"."lastSyncedOrderUpdatedAt"
            THEN ${error.message}
            ELSE "OrderSpreadsheetSyncState"."lastError" END,
          "updatedAt" = CURRENT_TIMESTAMP
      `)
      .catch(() => undefined);
  };

  const recordStateSuccess = async (
    destination: DestinationRow,
    snapshot: LoadedOrderSnapshot,
    lease: ClaimedRow,
  ) => {
    const scoped = lease.scopeKey !== '';
    await prisma
      .$executeRaw(Prisma.sql`
        INSERT INTO "OrderSpreadsheetSyncState" (
          "id", "destinationId", "orderId", "lastSyncedOrderCode",
          "lastSyncedGeneration", "lastSyncedScopedGeneration", "configVersion",
          "lastSyncedOrderUpdatedAt", "lastSyncedAt", "lastError", "createdAt", "updatedAt"
        ) VALUES (
          ${randomUUID()}, ${destination.id}, ${snapshot.orderId}, ${snapshot.code},
          ${scoped ? 0 : lease.generation}, ${scoped ? lease.generation : 0},
          ${destination.configVersion}, ${snapshot.updatedAt}, CURRENT_TIMESTAMP, NULL,
          CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
        )
        ON CONFLICT ("destinationId", "orderId") DO UPDATE SET
          "lastSyncedOrderCode" = CASE
            WHEN "OrderSpreadsheetSyncState"."lastSyncedOrderUpdatedAt" IS NULL
              OR ${snapshot.updatedAt} >= "OrderSpreadsheetSyncState"."lastSyncedOrderUpdatedAt"
            THEN ${snapshot.code}
            ELSE "OrderSpreadsheetSyncState"."lastSyncedOrderCode" END,
          "lastSyncedGeneration" = CASE
            WHEN NOT ${scoped}
            THEN GREATEST("OrderSpreadsheetSyncState"."lastSyncedGeneration", ${lease.generation})
            ELSE "OrderSpreadsheetSyncState"."lastSyncedGeneration" END,
          "lastSyncedScopedGeneration" = CASE
            WHEN ${scoped}
            THEN GREATEST("OrderSpreadsheetSyncState"."lastSyncedScopedGeneration", ${lease.generation})
            ELSE "OrderSpreadsheetSyncState"."lastSyncedScopedGeneration" END,
          "configVersion" = GREATEST("OrderSpreadsheetSyncState"."configVersion", ${destination.configVersion}),
          "lastSyncedOrderUpdatedAt" = GREATEST("OrderSpreadsheetSyncState"."lastSyncedOrderUpdatedAt", ${snapshot.updatedAt}),
          "lastSyncedAt" = CASE
            WHEN "OrderSpreadsheetSyncState"."lastSyncedOrderUpdatedAt" IS NULL
              OR ${snapshot.updatedAt} >= "OrderSpreadsheetSyncState"."lastSyncedOrderUpdatedAt"
            THEN CURRENT_TIMESTAMP
            ELSE "OrderSpreadsheetSyncState"."lastSyncedAt" END,
          "lastError" = CASE
            WHEN "OrderSpreadsheetSyncState"."lastSyncedOrderUpdatedAt" IS NULL
              OR ${snapshot.updatedAt} >= "OrderSpreadsheetSyncState"."lastSyncedOrderUpdatedAt"
            THEN NULL
            ELSE "OrderSpreadsheetSyncState"."lastError" END,
          "updatedAt" = CURRENT_TIMESTAMP
      `)
      .catch(() => undefined);
  };

  try {
  for (let index = 0; index < claimed.length; index += 1) {
    const lease = claimed[index]!;
    if (options.deadlineAtMs && Date.now() > options.deadlineAtMs) {
      // Release this and every remaining claim untouched (lease already
      // expired semantics: leaseUntil = now) so the next run picks them up.
      for (const remaining of claimed.slice(index)) {
        await releaseOutbox(remaining.orderId, remaining.scopeKey, leaseToken, remaining.generation, 0, 'worker-deadline').catch(() => undefined);
      }
      break;
    }

    const snapshotAtClaim = await loadOrderSnapshot(prisma, lease.orderId).catch(() => null);
    if (!snapshotAtClaim) {
      // Order no longer exists: never touch external rows; just drain.
      await markOutboxDone(lease.orderId, lease.scopeKey, lease.generation, leaseToken).catch(() => undefined);
      result.completed += 1;
      continue;
    }

    const destinationsAtClaim = await loadEnabledDestinations(snapshotAtClaim.storeId, lease.scopeKey);
    if (destinationsAtClaim.length === 0) {
      // No enabled destination for this scope (disabled/removed/none
      // configured): drain without touching Google.
      await markOutboxDone(lease.orderId, lease.scopeKey, lease.generation, leaseToken).catch(() => undefined);
      result.completed += 1;
      continue;
    }

    // Serialize per (order, destination) across scopes and workers before
    // reading or writing any spreadsheet. Contention defers this lease
    // (short delay, the holding worker will finish and a later cron run
    // completes ours) instead of risking duplicate appends.
    const lockKeys = destinationsAtClaim
      .map((destination) => destinationLockKey(lease.orderId, destination.id))
      .sort();
    const lockClient = await ensureLockClient();
    let locks = lockClient ? await tryAcquireDestinationLocks(lockClient, lockKeys, onUnsafeLockCleanup) : null;
    if (!locks) {
      await releaseOutbox(lease.orderId, lease.scopeKey, leaseToken, lease.generation, 0, 'destination-lock-busy').catch(() => undefined);
      result.deferred += 1;
      continue;
    }

    try {
    // Test-only seam: run any race-window mutation between lock acquisition
    // and the under-lock reload (see ProcessOutboxOptions).
    await options.afterLocksAcquired?.({ orderId: lease.orderId, scopeKey: lease.scopeKey, generation: lease.generation });

    // Reload the snapshot and destination configuration under the lock so
    // the values and configVersion we act on are the freshest possible and
    // cannot be races against another worker writing the same destination.
    const snapshot = await loadOrderSnapshot(prisma, lease.orderId).catch(() => null);
    if (!snapshot) {
      await markOutboxDone(lease.orderId, lease.scopeKey, lease.generation, leaseToken).catch(() => undefined);
      result.completed += 1;
      continue;
    }
    const destinations = await loadEnabledDestinations(snapshot.storeId, lease.scopeKey);

    // P1 lock-coverage guarantee: the processed set is the RELOADED set, and
    // a destination enabled/added between the claim-time load and this reload
    // would not be covered by the locks taken from the claim-time set. Acquire
    // the missing locks before touching any spreadsheet; if one is contended,
    // defer the whole lease instead of ever processing an unlocked destination.
    const covered = locks;
    const uncoveredKeys = [
      // Destination keys not held from claim time, plus a worksheet key for
      // every engine-managed destination of this lease (structural changes
      // to one worksheet serialize across orders, scopes, and workers).
      ...destinations.map((destination) => destinationLockKey(lease.orderId, destination.id)),
      ...destinations.filter(isEngineDestination).map(worksheetLockKey),
    ]
      .filter((key) => !covered.keys.includes(key))
      .sort();
    if (uncoveredKeys.length > 0 && lockClient) {
      const extra = await tryAcquireDestinationLocks(lockClient, uncoveredKeys, onUnsafeLockCleanup);
      if (!extra) {
        await covered.release();
        await releaseOutbox(lease.orderId, lease.scopeKey, leaseToken, lease.generation, 0, 'destination-lock-busy').catch(() => undefined);
        result.deferred += 1;
        continue;
      }
      locks = combineLockHandles([covered, extra]);
    }

    const states = destinations.length
      ? await prisma.orderSpreadsheetSyncState.findMany({
          where: { orderId: snapshot.orderId, destinationId: { in: destinations.map((d) => d.id) } },
          select: {
            destinationId: true,
            lastSyncedOrderCode: true,
            lastSyncedGeneration: true,
            lastSyncedScopedGeneration: true,
            configVersion: true,
            lastError: true,
          },
        })
      : [];
    const stateByDestination = new Map(states.map((s) => [s.destinationId, s]));

    const outcomes = new Map<string, DestinationOutcome>();
    const pending = destinations.filter((destination) => {
      const state = stateByDestination.get(destination.id);
      // Already succeeded for this exact generation + configuration: a
      // retry must not repeat this destination. The generation compared is
      // the counter for THIS lease's scope only — scoped and all-destinations
      // generations are independent and must never be compared to each other
      // (a historical sync reaching generation 8 must not suppress a later
      // ordinary update at generation 2).
      const counter = !state
        ? null
        : lease.scopeKey
          ? state.lastSyncedScopedGeneration
          : state.lastSyncedGeneration;
      return !(
        state &&
        counter !== null &&
        counter >= lease.generation &&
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
        // been edited by hand in the database). Engine-managed destinations
        // carry a row-generation configuration instead of flat mappings and
        // are validated by the engine itself.
        if (!isEngineDestination(destination)) {
          const templateErrors = destination.mappings.flatMap((m) => validateTemplate(m.template));
          if (destination.mappings.length === 0 || templateErrors.length > 0) {
            await failDestination(
              destination,
              { kind: 'PERMANENT', code: 'INVALID_MAPPING', message: 'This destination\u2019s column mapping is invalid. Edit the destination to fix it.' },
              'UPDATE',
            );
            continue;
          }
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

      // Engine-managed destinations (keyColumnIndex set) run the row
      // generation + reconciliation engine instead of the one-row-per-order
      // append/update path. The legacy path below is untouched.
      const engineResolvable = resolvable.filter((entry) => isEngineDestination(entry.destination));
      const legacyResolvable = resolvable.filter((entry) => !isEngineDestination(entry.destination));

      if (engineResolvable.length > 0) {
        // One aggregate load per lease covers every engine destination; the
        // order was already verified to exist (snapshot loaded above).
        const aggregate = await loadOrderAggregate(prisma, lease.orderId).catch(() => null);
        for (const { destination, title } of engineResolvable) {
          if (!aggregate) continue;
          const rowGeneration = parseEngineRowGeneration(destination.rowGeneration);
          if (!rowGeneration) {
            await failDestination(
              destination,
              engineConfigInvalid('The saved row configuration is incomplete. Edit the destination to fix it.'),
              'UPDATE',
            );
            continue;
          }
          const outcome = await syncDestinationWithEngine({
            service,
            spreadsheetId: first.spreadsheetId,
            destination: {
              worksheetId: destination.worksheetId,
              worksheetTitle: title,
              headerRow: destination.headerRow,
              dataStartRow: destination.dataStartRow,
              matchingColumnIndex: destination.matchingColumnIndex,
              keyColumnIndex: destination.keyColumnIndex!,
              rowGeneration,
            },
            aggregate,
          }).catch((error: unknown) => ({ ok: false as const, kind: 'PERMANENT' as const, error: classifySyncError(error) }));
          if (outcome.ok) {
            await recordStateSuccess(destination, snapshot, lease);
            outcomes.set(destination.id, { destinationId: destination.id, status: 'SUCCESS', operation: outcome.operation });
            await recordLog({ destination, snapshot, outcome: 'SUCCESS', operation: outcome.operation, attempts: lease.attempts });
          } else {
            await failDestination(destination, outcome.error, outcome.error.kind === 'CONFLICT' ? 'CONFLICT' : 'UPDATE');
          }
        }
      }

      let matchingResults;
      try {
        matchingResults = legacyResolvable.length
          ? await service.readRanges({
              spreadsheetId: first.spreadsheetId,
              ranges: legacyResolvable.map(
                ({ destination, title }) =>
                  `'${title.replace(/'/g, "''")}'!${columnIndexToLetter(destination.matchingColumnIndex)}${destination.dataStartRow}:${columnIndexToLetter(destination.matchingColumnIndex)}`,
              ),
            })
          : [];
      } catch (error) {
        const classified = classifySyncError(error);
        for (const { destination } of legacyResolvable) await failDestination(destination, classified, 'UPDATE');
        continue;
      }

      // Apply ONE mutation per destination and record that destination's
      // outcome immediately after its own Google call. A single batch
      // spanning destinations would turn the first failure into a false
      // failure for destinations already written — and their retry would
      // then collide with the row they themselves wrote. Per-destination
      // calls make every outcome exact: successes stay recorded, only the
      // failed destination is retried. Bounded by the destinations per
      // order, like the per-mutation appends already were.
      for (let i = 0; i < legacyResolvable.length; i += 1) {
        const { destination, title } = legacyResolvable[i]!;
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

        let mutation: SpreadsheetBatchMutation;
        let operation: 'APPEND' | 'UPDATE';
        try {
          if (location.action === 'append') {
            const row = buildAppendRow(sortMappings(destination.mappings), snapshot.values);
            mutation = {
              type: 'appendRow',
              worksheetId: destination.worksheetId,
              worksheetTitle: title,
              startColumnIndex: row.startColumnIndex,
              startRow: destination.dataStartRow,
              values: row.values,
            };
            operation = 'APPEND';
          } else {
            mutation = {
              type: 'updateRow',
              worksheetId: destination.worksheetId,
              worksheetTitle: title,
              row: location.row,
              cells: buildMappedCells(destination.mappings, snapshot.values),
            };
            operation = 'UPDATE';
          }
        } catch (error) {
          await failDestination(destination, classifySyncError(error), 'UPDATE');
          continue;
        }

        // Final guard against configuration races: never write to a
        // destination disabled (or whose profile was disabled) after this
        // lease loaded it. The destination records no outcome and the lease
        // drains; re-enabling revives parked work and fresh order changes
        // re-enqueue through the triggers.
        const stillEnabled = await prisma.orderSpreadsheetDestination
          .findUnique({
            where: { id: destination.id },
            select: { isEnabled: true, profile: { select: { enabled: true } } },
          })
          .catch(() => null);
        if (!stillEnabled?.isEnabled || !stillEnabled.profile.enabled) {
          continue;
        }

        try {
          await service.applyBatchMutations({ spreadsheetId: first.spreadsheetId, mutations: [mutation] });
        } catch (error) {
          await failDestination(destination, classifySyncError(error), operation);
          continue;
        }

        await recordStateSuccess(destination, snapshot, lease);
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
      await releaseOutbox(lease.orderId, lease.scopeKey, leaseToken, lease.generation, delay, failures[0]!.error.code).catch(() => undefined);
    } else {
      // Every remaining failure is permanent, attention-required, or a
      // conflict: park instead of retrying hourly forever. Successful
      // destinations keep their state, so a later revival skips them.
      await parkOutbox(lease.orderId, lease.scopeKey, leaseToken, lease.generation, failures[0]!.error.code).catch(() => undefined);
      result.parked += 1;
    }
    } catch {
      // Unexpected worker failure outside per-destination handling (e.g. a
      // database error while loading state): release this lease with backoff
      // and keep draining the batch. Destinations already written keep their
      // recorded success, so the retry only repeats unfinished work.
      const delay = retryDelaySeconds('RETRYABLE', lease.attempts) + Math.floor(Math.random() * 10);
      await releaseOutbox(lease.orderId, lease.scopeKey, leaseToken, lease.generation, delay, 'WORKER_ERROR').catch(() => undefined);
      result.failed += 1;
    } finally {
      await locks.release();
    }
  }
  } finally {
    await lockClientRef.client?.end().catch(() => undefined);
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
