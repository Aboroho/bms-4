import 'server-only';

import pg from 'pg';
import { PrismaPg } from '@prisma/adapter-pg';
import { Prisma, PrismaClient } from '@prisma/client';
import { recordPrismaQuery, startDbQueryProfiler } from '@/lib/db-query-profiler';
import { wrapPgForPrisma } from '../../scripts/prisma-pg-catalog';

/**
 * Single Prisma client backed by node-postgres through Prisma's driver adapter.
 * The connection string is environment supplied, so direct Node.js and
 * container deployments use the same runtime configuration.
 *
 * The pg.Pool is created here (rather than by Prisma) so that connection-pool
 * saturation is observable: total/idle/waiting counts and acquisition counters
 * are exported through `getDbPoolStats()`. The pool size and timeouts are
 * operator-configurable; the defaults match the documented capacity guidance
 * (10 connections, 10s acquisition timeout, 30s statement guard).
 */
function integerEnv(name: string, fallback: number, min: number, max: number): number {
  const parsed = Number(process.env[name]);
  return Number.isInteger(parsed) && parsed >= min && parsed <= max ? parsed : fallback;
}

type PoolStats = {
  totalCount: number;
  idleCount: number;
  waitingCount: number;
  max: number;
  acquires: number;
  releases: number;
  errors: number;
};

const counters = { acquires: 0, releases: 0, errors: 0 };
let poolRef: pg.Pool | null = null;

function createPrismaClient() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error('DATABASE_URL is not set. Copy .env.example to .env and configure a PostgreSQL connection.');
  }

  const protocol = new URL(connectionString).protocol;
  if (protocol !== 'postgres:' && protocol !== 'postgresql:') {
    throw new Error('DATABASE_URL must use the PostgreSQL postgresql:// or postgres:// scheme.');
  }

  const max = integerEnv('DATABASE_POOL_SIZE', 10, 1, 200);
  const pool = new pg.Pool({
    connectionString,
    max,
    connectionTimeoutMillis: integerEnv('DATABASE_CONNECT_TIMEOUT_MS', 10_000, 500, 120_000),
    idleTimeoutMillis: integerEnv('DATABASE_IDLE_TIMEOUT_MS', 30_000, 1_000, 600_000),
    // Server-side guards: a runaway query or an abandoned transaction is ended
    // by PostgreSQL instead of holding a pooled connection indefinitely.
    statement_timeout: integerEnv('DATABASE_STATEMENT_TIMEOUT_MS', 30_000, 1_000, 600_000),
    query_timeout: integerEnv('DATABASE_QUERY_TIMEOUT_MS', 35_000, 1_000, 600_000),
    idle_in_transaction_session_timeout: integerEnv('DATABASE_IDLE_TX_TIMEOUT_MS', 60_000, 1_000, 900_000),
    keepAlive: true,
    application_name: 'shoes-bags-bms',
  });
  poolRef = pool;
  pool.on('acquire', () => {
    counters.acquires += 1;
  });
  pool.on('release', () => {
    counters.releases += 1;
  });
  // Idle-client errors (network reset, server restart) must never crash the
  // process; the pool discards the client and the next query gets a new one.
  pool.on('error', () => {
    counters.errors += 1;
  });

  // Wrapped so catalog-typed columns (see scripts/prisma-pg-catalog.ts) map to
  // Text instead of throwing UnsupportedNativeDataType inside the adapter.
  const adapter = new PrismaPg(wrapPgForPrisma(pool), { schema: process.env.DATABASE_SCHEMA?.trim() || undefined });

  const profilingEnabled = process.env.DATABASE_QUERY_PROFILING?.trim().toLowerCase() === 'true';
  const logOptions: Array<Prisma.LogLevel | Prisma.LogDefinition> = [
    ...(process.env.NODE_ENV === 'development' ? ['warn', 'error'] as const : ['error'] as const),
    ...(profilingEnabled ? [{ emit: 'event', level: 'query' } as const] : []),
  ];
  const client = new PrismaClient({ adapter, log: logOptions });

  if (profilingEnabled) {
    const slowQueryMs = Number(process.env.DATABASE_SLOW_QUERY_MS ?? 100);
    const intervalMs = Number(process.env.DATABASE_QUERY_PROFILE_INTERVAL_MS ?? 60_000);
    const slowRequestMs = Number(process.env.DATABASE_SLOW_REQUEST_MS ?? 1_500);
    client.$on('query', (event) => recordPrismaQuery(event.query, event.duration));
    startDbQueryProfiler({ slowQueryMs, intervalMs, slowRequestMs });
  }

  return client;
}

const globalForPrisma = globalThis as unknown as { prisma?: ReturnType<typeof createPrismaClient> };
export const prisma = globalForPrisma.prisma ?? createPrismaClient();
if (process.env.NODE_ENV !== 'production') globalForPrisma.prisma = prisma;

/** Current pool occupancy plus lifetime acquisition/error counters. */
export function getDbPoolStats(): PoolStats {
  const pool = poolRef;
  return {
    totalCount: pool?.totalCount ?? 0,
    idleCount: pool?.idleCount ?? 0,
    waitingCount: pool?.waitingCount ?? 0,
    max: pool?.options.max ?? 0,
    acquires: counters.acquires,
    releases: counters.releases,
    errors: counters.errors,
  };
}

export type Db = typeof prisma;
/** Type of the transaction client passed to interactive transactions. */
export type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];
