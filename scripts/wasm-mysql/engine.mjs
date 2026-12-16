/**
 * Embedded MariaDB (WebAssembly) driven through its C API.
 *
 * The published build exports a small but sufficient surface: connect, query,
 * store_result, fetch_field/fetch_row/fetch_lengths, affected_rows, insert_id,
 * error/errno, select_db. That is exactly the text protocol a MySQL server
 * needs, so this module is the whole "storage engine" of the wire server.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

/**
 * The engine build is vendored (see README-mysql-wasm.md); it is optional so
 * that a checkout without it still type-checks and unit-tests.
 */
const require = createRequire(import.meta.url);

async function loadCreateMariaDB() {
  const dir = process.env.MARIA_DB_WASM_DIR
    ?? path.join(process.cwd(), 'vendor', 'mariadb-wasm');
  const entry = path.join(dir, 'dist', 'mariadb.js');
  if (!fs.existsSync(entry)) {
    throw new Error(
      `Embedded MariaDB build not found at ${entry}. Run \`npm run db:wasm:fetch\`.`,
    );
  }
  // The vendored Emscripten bundle is a UMD/CommonJS script which uses require
  // and __dirname. Loading it as ESM triggers Node's ambiguous module-format
  // detection on Node 22, so require it explicitly from this ESM wrapper.
  const mariaDbModule = require(entry);
  return mariaDbModule.default ?? mariaDbModule;
}

const narrow = (value) => {
  const big = typeof value === 'bigint' ? value : BigInt(value ?? 0);
  return big <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(big) : big;
};

const STATEMENT_TIMEOUT_MS = Number(process.env.STATEMENT_TIMEOUT_MS ?? 120_000);

export async function openEngine({ datadir, log = () => {} }) {
  fs.mkdirSync(datadir, { recursive: true });
  const createMariaDB = await loadCreateMariaDB();
  const mariaDbModule = await createMariaDB();
  mariaDbModule.FS.mkdirTree('/data');
  mariaDbModule.FS.mount(mariaDbModule.NODEFS, { root: datadir }, '/data');

  const init = mariaDbModule.cwrap('mysql_server_init', 'number', ['number', 'number', 'number']);
  const args = [
    '--datadir=/data',
    '--basedir=/',
    '--skip-grant-tables',
    '--socket=/tmp/mysqld.sock',
    '--character-set-server=utf8mb4',
    '--collation-server=utf8mb4_unicode_ci',
    '--max-allowed-packet=67108864',
    '--skip-networking=0',
  ];
  const ptrs = args.map((a) => mariaDbModule.allocateUTF8(a));
  const argv = mariaDbModule._malloc(ptrs.length * 4);
  ptrs.forEach((p, i) => { mariaDbModule.HEAP32[(argv >> 2) + i] = p; });
  const rc = init(ptrs.length, argv, 0);
  log(`mysql_server_init(${args.join(' ')}) -> ${rc}`);
  if (rc !== 0) throw new Error('embedded MariaDB failed to start');

  const fn = {
    init: mariaDbModule.cwrap('mysql_init', 'number', ['number']),
    realConnect: mariaDbModule.cwrap('mysql_real_connect', 'number', ['number', 'string', 'string', 'string', 'string', 'number', 'string', 'number']),
    close: mariaDbModule.cwrap('mysql_close', 'null', ['number']),
    query: mariaDbModule.cwrap('mysql_query', 'number', ['number', 'string']),
    storeResult: mariaDbModule.cwrap('mysql_store_result', 'number', ['number']),
    freeResult: mariaDbModule.cwrap('mysql_free_result', 'null', ['number']),
    // Both return unsigned 64-bit values; read them as BigInt and narrow when safe.
    affectedRows: mariaDbModule.cwrap('mysql_affected_rows', 'bigint', ['number']),
    insertId: mariaDbModule.cwrap('mysql_insert_id', 'bigint', ['number']),
    error: mariaDbModule.cwrap('mysql_error', 'string', ['number']),
    errno: mariaDbModule.cwrap('mysql_errno', 'number', ['number']),
    numFields: mariaDbModule.cwrap('mysql_num_fields', 'number', ['number']),
    numRows: mariaDbModule.cwrap('mysql_num_rows', 'number', ['number']),
    fetchField: mariaDbModule.cwrap('mysql_fetch_field', 'number', ['number']),
    fetchRow: mariaDbModule.cwrap('mysql_fetch_row', 'number', ['number']),
    fetchLengths: mariaDbModule.cwrap('mysql_fetch_lengths', 'number', ['number']),
    selectDb: mariaDbModule.cwrap('mysql_select_db', 'number', ['number', 'string']),
    serverInfo: mariaDbModule.cwrap('mysql_get_server_info', 'string', ['number']),
    protoInfo: mariaDbModule.cwrap('mysql_get_proto_info', 'number', ['number']),
  };

  const pool = [];
  const all = new Set();

  const rawConnect = () => {
    const handle = fn.realConnect(fn.init(0), null, 'root', '', null, 0, '/tmp/mysqld.sock', 0);
    if (!handle) throw new Error('embedded MariaDB: could not open connection');
    all.add(handle);
    return handle;
  };

  const acquire = () => (pool.length ? pool.pop() : rawConnect());
  const release = (handle) => { if (all.has(handle)) pool.push(handle); };

  const escapeString = (value) => {
    // Text protocol literals for identifiers/values we generate ourselves.
    return String(value).replace(/\\/g, '\\\\').replace(/'/g, "''").replace(/\0/g, '\\0');
  };

  /**
   * Run one statement. `mysql_store_result` returns null both for
   * non-result statements and on error, so errors must be checked first.
   */
  const execute = (handle, sql, database) => {
    // A corrupt table can make the embedded engine spin forever inside a
    // statement. Abort the process rather than serve a wedged database: the
    // supervisor restarts the server, and callers see a clean failure.
    const watchdog = setTimeout(() => {
      console.error(`[mariadb-wasm] engine wedged on: ${sql.slice(0, 200)}`);
      process.exit(70);
    }, STATEMENT_TIMEOUT_MS);
    watchdog.unref?.();
    try {
      return executeStatement(handle, sql, database);
    } finally {
      clearTimeout(watchdog);
    }
  };

  const executeStatement = (handle, sql, database) => {
    if (database) fn.selectDb(handle, database);
    const status = fn.query(handle, sql);
    if (status !== 0) {
      const errno = fn.errno(handle);
      const message = fn.error(handle) || 'query failed';
      return { error: { errno, message } };
    }
    const result = fn.storeResult(handle);
    if (!result) {
      const errno = fn.errno(handle);
      if (errno !== 0) return { error: { errno, message: fn.error(handle) } };
      return {
        type: 'ok',
        affectedRows: narrow(fn.affectedRows(handle)),
        insertId: narrow(fn.insertId(handle)),
      };
    }
    try {
      const fieldCount = fn.numFields(result);
      const columns = [];
      for (let i = 0; i < fieldCount; i += 1) {
        const ptr = fn.fetchField(result);
        const base = ptr >> 2;
        columns.push({
          name: mariaDbModule.UTF8ToString(mariaDbModule.HEAP32[base]),
          length: mariaDbModule.HEAP32[base + 7] >>> 0,
          flags: mariaDbModule.HEAP32[base + 16] & 0xffff,
          decimals: mariaDbModule.HEAP32[base + 17] & 0xff,
          charset: mariaDbModule.HEAP32[base + 18] & 0xffff,
          type: mariaDbModule.HEAP32[base + 19] & 0xff,
        });
      }
      const rows = [];
      // Bounded: a corrupt/crashed table can make `mysql_fetch_row` spin
      // without ever returning 0, and this server must not hang the client.
      const maxRows = Math.max(0, Number(fn.numRows(result))) + 1;
      let rowPtr;
      let read = 0;
      while ((rowPtr = fn.fetchRow(result)) !== 0 && read < maxRows) {
        read += 1;
        const lengths = fn.fetchLengths(result);
        const row = new Array(fieldCount);
        for (let i = 0; i < fieldCount; i += 1) {
          const cell = mariaDbModule.HEAP32[(rowPtr >> 2) + i];
          if (cell === 0) {
            row[i] = null;
          } else {
            const len = mariaDbModule.HEAP32[(lengths >> 2) + i];
            row[i] = Buffer.from(mariaDbModule.HEAPU8.buffer, cell, len).toString('utf8');
          }
        }
        rows.push(row);
      }
      return { type: 'rows', columns, rows };
    } finally {
      fn.freeResult(result);
    }
  };

  const executeNow = (handle, sql) => execute(handle, sql);

  return {
    module: mariaDbModule,
    execute,
    escapeString,
    serverVersion: () => fn.serverInfo(0) || '11.4.0-MariaDB',
    acquire,
    release,
    rawConnect,
    /**
     * Aria/MyISAM tables left `crashed` by an interrupted write make every
     * statement on them fail (and can wedge the engine), so repair at startup.
     */
    /**
     * Aria/MyISAM tables left `crashed` by an interrupted write make every
     * statement on them fail, so attempt a repair at startup. Some corrupt
     * tables trap inside wasm (or wedge the engine); probing and repairing are
     * therefore best-effort per table and never fatal to the process.
     */
    repairCrashedTables: (candidates = []) => {
      const repaired = [];
      const probe = (sql) => {
        let handle;
        try {
          handle = rawConnect();
          return executeNow(handle, sql);
        } finally {
          if (handle) { all.delete(handle); try { fn.close(handle); } catch {} }
        }
      };
      const tables = candidates.length
        ? candidates
        : (probe("select table_schema, table_name from information_schema.tables where engine in ('MyISAM','Aria')").rows ?? []);
      for (const [schema, table] of tables) {
        if (process.env.REPAIR_SKIP?.split(',').includes(`${schema}.${table}`)) continue;
        try {
          const status = probe(`check table \`${schema}\`.\`${table}\``).rows?.[0]?.[3] ?? '';
          if (/crashed|corrupt/i.test(String(status))) {
            probe(`repair table \`${schema}\`.\`${table}\``);
            repaired.push(`${schema}.${table}`);
          }
        } catch (err) {
          repaired.push(`${schema}.${table} (unrepairable: ${err?.message ?? err})`);
        }
      }
      return repaired;
    },
    close: () => {
      for (const handle of all) { try { fn.close(handle); } catch {} }
      all.clear();
      pool.length = 0;
      mariaDbModule.cwrap('mysql_server_end', null, [])();
    },
  };
}
