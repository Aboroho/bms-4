import 'server-only';

import { PrismaPg } from '@prisma/adapter-pg';
import { Prisma, PrismaClient } from '@prisma/client';
import { recordPrismaQuery, startDbQueryProfiler } from '@/lib/db-query-profiler';

/**
 * Single Prisma client backed by node-postgres through Prisma's driver adapter.
 * The connection string is environment supplied, so direct Node.js and
 * container deployments use the same runtime configuration.
 */
function createPrismaClient() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error('DATABASE_URL is not set. Copy .env.example to .env and configure a PostgreSQL connection.');
  }

  const protocol = new URL(connectionString).protocol;
  if (protocol !== 'postgres:' && protocol !== 'postgresql:') {
    throw new Error('DATABASE_URL must use the PostgreSQL postgresql:// or postgres:// scheme.');
  }

  const configuredPoolSize = Number(process.env.DATABASE_POOL_SIZE ?? 10);
  const max = Number.isInteger(configuredPoolSize) && configuredPoolSize > 0 ? configuredPoolSize : 10;
  const adapter = new PrismaPg({
    connectionString,
    max,
    connectionTimeoutMillis: 10_000,
    idleTimeoutMillis: 30_000,
    application_name: 'shoes-bags-bms',
  });

  const profilingEnabled = process.env.DATABASE_QUERY_PROFILING?.trim().toLowerCase() === 'true';
  const logOptions: Array<Prisma.LogLevel | Prisma.LogDefinition> = [
    ...(process.env.NODE_ENV === 'development' ? ['warn', 'error'] as const : ['error'] as const),
    ...(profilingEnabled ? [{ emit: 'event', level: 'query' } as const] : []),
  ];
  const client = new PrismaClient({ adapter, log: logOptions });

  if (profilingEnabled) {
    const slowQueryMs = Number(process.env.DATABASE_SLOW_QUERY_MS ?? 100);
    const intervalMs = Number(process.env.DATABASE_QUERY_PROFILE_INTERVAL_MS ?? 60_000);
    client.$on('query', (event) => recordPrismaQuery(event.query, event.duration));
    startDbQueryProfiler({ slowQueryMs, intervalMs });
  }

  return client;
}

const globalForPrisma = globalThis as unknown as { prisma?: ReturnType<typeof createPrismaClient> };

export const prisma = globalForPrisma.prisma ?? createPrismaClient();

if (process.env.NODE_ENV !== 'production') globalForPrisma.prisma = prisma;

export type Db = typeof prisma;
/** Type of the transaction client passed to interactive transactions. */
export type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];
