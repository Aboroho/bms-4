import { afterEach, describe, expect, it } from 'vitest';
import {
  getQueryProfileSnapshot,
  getRuntimeProfileSnapshot,
  recordPrismaQuery,
  recordRuntimeOperation,
  safeSqlShape,
  stopDbQueryProfiler,
} from '@/lib/db-query-profiler';

afterEach(() => stopDbQueryProfiler());

describe('database query profiling', () => {
  it('redacts SQL literals and bind values before retaining a query shape', () => {
    const sql = `SELECT * FROM "Order" WHERE "customerPhone" = '01712345678' AND "id" = $1`;
    const shape = safeSqlShape(sql);

    expect(shape).toContain("'?'" );
    expect(shape).toContain('"Order"');
    expect(shape).not.toContain('01712345678');
    expect(shape).not.toContain('$1');

    const dollarQuoted = safeSqlShape("SELECT $$01712345678$$, $token$ec_live_sensitiveToken$token$");
    expect(dollarQuoted).not.toContain('01712345678');
    expect(dollarQuoted).not.toContain('ec_live_sensitiveToken');
  });

  it('ranks normalized query shapes by cumulative time and records route runtime', () => {
    recordPrismaQuery('SELECT * FROM "Product" WHERE "id" = $1', 20);
    recordPrismaQuery('SELECT * FROM "Product" WHERE "id" = $2', 30);
    recordPrismaQuery('SELECT * FROM "InventoryBalance" WHERE "storeId" = $1', 80);
    recordRuntimeOperation('ecommerce-api GET catalog', 120);
    recordRuntimeOperation('ecommerce-api GET catalog', 60);

    const queries = getQueryProfileSnapshot(10);
    expect(queries[0].shape).toContain('"InventoryBalance"');
    expect(queries[0]).toMatchObject({ calls: 1, totalMs: 80, averageMs: 80, maxMs: 80 });
    expect(queries.find((entry) => entry.shape.includes('"Product"'))).toMatchObject({ calls: 2, totalMs: 50 });
    expect(getRuntimeProfileSnapshot()).toEqual([{
      operation: 'ecommerce-api GET catalog',
      calls: 2,
      totalMs: 180,
      averageMs: 90,
      maxMs: 120,
    }]);
  });
});
