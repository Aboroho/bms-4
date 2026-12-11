import 'server-only';

import { PrismaMariaDb } from '@prisma/adapter-mariadb';
import { PrismaClient } from '@prisma/client';

/**
 * Single Prisma client backed by the MariaDB/MySQL driver adapter.
 *
 * Using the driver adapter (instead of a native query engine binary) keeps the
 * runtime portable: the client talks JSON protocol to the WASM query compiler
 * and executes SQL through the pure-JS `mariadb` driver.
 */
function createPrismaClient() {
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error('DATABASE_URL is not set. Copy .env.example to .env and configure your MySQL connection.');
  }
  const parsed = new URL(url);
  const adapter = new PrismaMariaDb({
    host: parsed.hostname,
    port: parsed.port ? Number(parsed.port) : 3306,
    user: decodeURIComponent(parsed.username),
    password: decodeURIComponent(parsed.password),
    database: parsed.pathname.replace(/^\//, ''),
    connectionLimit: Number(process.env.DATABASE_POOL_SIZE ?? 10),
    acquireTimeout: 20_000,
    connectTimeout: 10_000,
    timezone: 'Z',
    // DECIMAL columns come back as strings and are converted to Prisma.Decimal.
    decimalAsNumber: false,
  });

  return new PrismaClient({
    adapter,
    log: process.env.NODE_ENV === 'development' ? ['warn', 'error'] : ['error'],
  });
}

const globalForPrisma = globalThis as unknown as { prisma?: ReturnType<typeof createPrismaClient> };

export const prisma = globalForPrisma.prisma ?? createPrismaClient();

if (process.env.NODE_ENV !== 'production') globalForPrisma.prisma = prisma;

export type Db = typeof prisma;
/** Type of the transaction client passed to interactive transactions. */
export type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];
