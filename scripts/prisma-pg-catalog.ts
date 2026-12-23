import pg from 'pg';

/**
 * Prisma 6 driver-adapter catalog type shim.
 *
 * `@prisma/adapter-pg` 6.x cannot map every built-in PostgreSQL catalog type
 * to a Prisma column type: its mapper knows the scalar/array types its switch
 * lists and treats any OID >= 16384 (custom enums) as Text, but built-ins such
 * as `name` (19) — the type of `pg_catalog` name columns and the base type of
 * `information_schema.sql_identifier` domains — hit `UnsupportedNativeDataType`.
 * The JS schema engine surfaces that as
 *
 *   Error: Column type 'name' could not be deserialized from the database.
 *     0: sql_schema_connector::sql_migration_persistence::initialize
 *     1: schema_engine_wasm::wasm::engine::ApplyMigrations
 *
 * so every `prisma migrate` command dies before applying anything. Upstream
 * fixed the mapping in `@prisma/adapter-pg` 7.x (`AdditionalScalarColumnType.NAME`);
 * the 6.x line is frozen at 6.19.3 without it.
 *
 * This wrapper sits between PrismaPg and node-postgres. After each query it
 * rewrites the result field metadata of the affected catalog columns to the
 * Text type Prisma understands — but only when every decoded value in the
 * column is already a string (or an array of strings), so nothing about value
 * decoding ever changes. Columns of any other shape are left untouched and
 * keep failing loudly exactly as before.
 *
 * Used by `prisma.config.ts` (all migrate commands) and `src/lib/db.ts` (the
 * application client). Seeds build their adapters directly and never read
 * catalog columns, so they are unaffected.
 */

const TEXT_OID = 25;
const TEXT_ARRAY_OID = 1009;

/**
 * Built-in catalog OIDs whose values node-postgres decodes to strings but the
 * adapter's mapper rejects. Verified against pg_type on PostgreSQL 19:
 * char(18), name(19), regproc(24), tid(27), xid(28), cid(29), oidvector(30),
 * regprocedure(2202), regoper(2203), regoperator(2204), regclass(2205),
 * regtype(2206), regconfig(3734), regdictionary(3769), regnamespace(4089),
 * regrole(4096), regcollation(4191) and their array types (1003, 1008,
 * 1010-1013, 2207-2211, 3735, 3770, 4090, 4097, 4192).
 */
const CATALOG_STRING_OIDS: ReadonlySet<number> = new Set<number>([
  18, 19, 24, 27, 28, 29, 30,
  2202, 2203, 2204, 2205, 2206, 3734, 3769, 4089, 4096, 4191,
  1003, 1008, 1010, 1011, 1012, 1013,
  2207, 2208, 2209, 2210, 2211, 3735, 3770, 4090, 4097, 4192,
]);

type PgFieldDef = { name: string; dataTypeID: number };
type PgResultLike = { fields?: PgFieldDef[]; rows?: unknown[] };

function rewriteResult<T>(result: T): T {
  if (Array.isArray(result)) {
    for (const entry of result) rewriteResult(entry);
    return result;
  }
  const res = result as PgResultLike | undefined | null;
  if (!res || !Array.isArray(res.fields) || !Array.isArray(res.rows)) return result;
  const rows = res.rows;
  res.fields.forEach((field, index) => {
    if (!CATALOG_STRING_OIDS.has(field.dataTypeID)) return;
    const values = rows.map((row) =>
      Array.isArray(row) ? row[index] : (row as Record<string, unknown> | null)?.[field.name],
    );
    if (values.every((value) => value == null || typeof value === 'string')) {
      field.dataTypeID = TEXT_OID;
    } else if (
      values.every(
        (value) =>
          value == null ||
          (Array.isArray(value) && value.every((item) => item == null || typeof item === 'string')),
      )
    ) {
      field.dataTypeID = TEXT_ARRAY_OID;
    }
    // Any other decoded shape is left alone: unsupported types must keep
    // failing loudly rather than masquerade as something else.
  });
  return result;
}

/**
 * Wraps a `pg.Pool` (or `pg.Client` / `PoolClient`) so that every query result
 * passes through {@link rewriteResult} before Prisma's driver adapter maps its
 * field types. Idempotent — wrapping twice is a no-op.
 */
export function wrapPgForPrisma<T extends object>(target: T): T {
  if (!target || typeof target !== 'object') return target;
  if ((target as { __bmsCatalogSafe?: boolean }).__bmsCatalogSafe) return target;
  Object.defineProperty(target, '__bmsCatalogSafe', { value: true, enumerable: false });

  const wrapClient = (client: unknown) =>
    client && typeof client === 'object' ? wrapPgForPrisma(client as object) : client;

  const proxy = new Proxy(target, {
    get(t, prop, receiver) {
      const value = Reflect.get(t, prop, receiver);
      if (typeof value !== 'function') return value;
      if (prop === 'query') {
        return (...args: unknown[]) => {
          const last = args[args.length - 1];
          if (typeof last === 'function') {
            const callback = last as (err: Error | null, res: unknown) => void;
            args[args.length - 1] = (err: Error | null, res: unknown) => callback(err, rewriteResult(res));
            value.apply(t, args);
            return undefined;
          }
          const out = value.apply(t, args) as unknown;
          return out && typeof (out as Promise<unknown>).then === 'function'
            ? (out as Promise<unknown>).then(rewriteResult)
            : rewriteResult(out);
        };
      }
      if (prop === 'connect') {
        return (...args: unknown[]) => {
          const last = args[args.length - 1];
          if (typeof last === 'function') {
            const callback = last as (err: Error | null, client: unknown) => void;
            args[args.length - 1] = (err: Error | null, client: unknown) => callback(err, wrapClient(client));
            value.apply(t, args);
            return undefined;
          }
          const out = value.apply(t, args) as unknown;
          return out && typeof (out as Promise<unknown>).then === 'function'
            ? (out as Promise<unknown>).then(wrapClient)
            : wrapClient(out);
        };
      }
      return value.bind(t);
    },
  });
  return proxy;
}

/** A `pg.Pool` that Prisma's driver adapter can use for every command. */
export function createCatalogSafePool(connectionString: string): pg.Pool {
  return wrapPgForPrisma(new pg.Pool({ connectionString }));
}
