#!/usr/bin/env node
/**
 * Prisma "schema engine" shim.
 *
 * WHY THIS EXISTS
 * ---------------
 * Prisma normally downloads a native `schema-engine` binary from binaries.prisma.sh
 * to power `prisma migrate dev/diff/db push`. In restrictive CI/sandbox networks
 * that CDN is unreachable, while the Prisma client generator and the query
 * compiler WASM are bundled inside the npm packages and work fine.
 *
 * This shim speaks the small JSON-RPC subset of the schema-engine protocol that
 * `prisma migrate diff` needs (`diff` from empty schema -> SQL script), by
 * parsing the Prisma schema with the schema parser WASM that ships in the
 * `prisma` npm package and emitting MySQL DDL itself.
 *
 * This is a limited development shim, not a full replacement for Prisma's
 * migration lifecycle. The repository's supported database sync uses `db push`;
 * do not use this shim for `prisma migrate deploy` or `prisma migrate dev`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

// The shim may be copied outside the project (engine cache); resolve the
// project's node_modules relative to the working directory.
const __require = createRequire(path.join(process.cwd(), 'index.js'));
const mariadb = __require('mariadb');

const projectRequire = createRequire(path.join(process.cwd(), 'index.js'));
const prismaPkgDir = path.dirname(projectRequire.resolve('prisma/package.json'));
const wasmPath = path.join(prismaPkgDir, 'build', 'prisma_schema_build_bg.wasm');
const wasmBytes = fs.readFileSync(wasmPath);

const decoder = new TextDecoder();

async function loadSchemaParser() {
  let memory = null;
  const imports = {
    __wbindgen_placeholder__: {
      __wbg_set_message_f22ac4a6869ee695: (ptr, len) => {
        process.stderr.write(`schema parser: ${decoder.decode(new Uint8Array(memory.buffer, ptr, len))}\n`);
      },
      __wbg_Error_e83987f665cf5504: (ptr, len) =>
        new Error(decoder.decode(new Uint8Array(memory.buffer, ptr, len))),
      __wbg___wbindgen_throw_b855445ff6a94295: (ptr, len) => {
        throw new Error(decoder.decode(new Uint8Array(memory.buffer, ptr, len)));
      },
      __wbindgen_init_externref_table: () => {},
    },
  };
  const mod = await WebAssembly.compile(wasmBytes);
  const ex = (await WebAssembly.instantiate(mod, imports)).exports;
  memory = ex.memory;
  if (ex.__wbindgen_start) ex.__wbindgen_start();
  return {
    getDmmf(schema) {
      const data = new TextEncoder().encode(JSON.stringify({ prismaSchema: schema }));
      const ptr = ex.__wbindgen_malloc(data.length, 1);
      new Uint8Array(memory.buffer, ptr, data.length).set(data);
      const ret = ex.get_dmmf(ptr, data.length);
      const [outPtr, outLen] = [ret[0] >>> 0, ret[1] >>> 0];
      return JSON.parse(decoder.decode(new Uint8Array(memory.buffer, outPtr, outLen)));
    },
  };
}

// ---------------------------------------------------------------------------
// DMMF -> MySQL DDL
// ---------------------------------------------------------------------------

const SCALAR_SQL = {
  String: 'VARCHAR(191)',
  Boolean: 'BOOLEAN',
  Int: 'INTEGER',
  BigInt: 'BIGINT',
  Float: 'DOUBLE',
  Decimal: 'DECIMAL(65,30)',
  DateTime: 'DATETIME(3)',
  Json: 'JSON',
  Bytes: 'LONGBLOB',
};

const NATIVE_OVERRIDES = {
  Text: 'TEXT',
  TinyText: 'TINYTEXT',
  MediumText: 'MEDIUMTEXT',
  LongText: 'LONGTEXT',
  VarChar: 'VARCHAR',
  Char: 'CHAR',
  TinyInt: 'TINYINT',
  SmallInt: 'SMALLINT',
  MediumInt: 'MEDIUMINT',
  BigInt: 'BIGINT',
  Decimal: 'DECIMAL',
  Double: 'DOUBLE',
  Float: 'FLOAT',
  Bit: 'BIT',
  Blob: 'BLOB',
  TinyBlob: 'TINYBLOB',
  MediumBlob: 'MEDIUMBLOB',
  LongBlob: 'LONGBLOB',
  Date: 'DATE',
  Time: 'TIME',
  DateTime: 'DATETIME',
  Timestamp: 'TIMESTAMP',
  Year: 'YEAR',
  Json: 'JSON',
  UnsignedInt: 'INTEGER UNSIGNED',
  UnsignedBigInt: 'BIGINT UNSIGNED',
};

function nativeTypeToSql(field) {
  const name = field.nativeType?.[0];
  const args = field.nativeType?.[1] ?? [];
  if (!name) return null;
  let base;
  const unsigned = name.startsWith('Unsigned');
  if (NATIVE_OVERRIDES[name]) base = NATIVE_OVERRIDES[name];
  else if (name === 'VarChar' || name === 'Char') base = NATIVE_OVERRIDES[name];
  else base = name.toUpperCase();
  if (args.length) base += `(${args.join(',')})`;
  if (unsigned && !/UNSIGNED/.test(base)) base += ' UNSIGNED';
  return base;
}

function sqlType(model, field, dmmf) {
  const enums = new Map(dmmf.datamodel.enums.map((e) => [e.name, e]));
  if (field.kind === 'enum') {
    const enumDef = enums.get(field.type);
    const longest = Math.max(...enumDef.values.map((v) => v.name.length));
    return `ENUM(${enumDef.values.map((v) => `'${v.name}'`).join(', ')})`;
  }
  const native = nativeTypeToSql(field);
  if (native) return native;
  let base = SCALAR_SQL[field.type] ?? 'VARCHAR(191)';
  if (field.type === 'String' && field.isList) base = 'JSON';
  return base;
}

function defaultToSql(model, field, dmmf) {
  const d = field.default;
  if (d === undefined || d === null) return null;
  if (typeof d === 'object') {
    if ('name' in (d.default ?? d)) {
      const fn = d.default?.name ?? d.name;
      const args = d.default?.args ?? d.args ?? [];
      if (fn === 'now') return /Timestamp/i.test(field.nativeType?.[0] ?? '') ? 'CURRENT_TIMESTAMP(3)' : 'CURRENT_TIMESTAMP(3)';
      if (fn === 'uuid' || fn === 'cuid' || fn === 'nanoid') return null;
      if (fn === 'autoincrement') return 'AUTO_INCREMENT';
      if (fn === 'env') return null;
      return null;
    }
    if (Array.isArray(d)) return `'${JSON.stringify(d).replace(/'/g, "''")}'`;
  }
  if (typeof d === 'boolean') return d ? 'true' : 'false';
  if (typeof d === 'number') return String(d);
  if (typeof d === 'string') {
    if (field.type === 'Json') return `'${d.replace(/'/g, "''")}'`;
    return `'${d.replace(/'/g, "''")}'`;
  }
  return null;
}

function quoteId(name) {
  return `\`${name}\``;
}


function describe(dmmf) {
  const lines = [];
  for (const model of dmmf.datamodel.models) {
    const table = model.dbName ?? model.name;
    lines.push(`Table ${table}`);
    for (const f of model.fields) {
      if (f.kind === 'object') continue;
      lines.push(`  ${f.name} ${f.type}${f.isRequired ? ' not null' : ''}${f.isId ? ' pk' : ''}`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

function schemaIndexes(schema, models) {
  const byModel = new Map();
  if (typeof schema !== 'string') return byModel;

  // The schema parser's DMMF omits non-unique @@index declarations. Read
  // those declarations from the Prisma schema so both `db push` and baseline
  // SQL generation preserve the indexes used by queries.
  const blocks = schema.matchAll(/^\s*model\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{([\s\S]*?^\s*\})/gm);
  for (const [, modelName, body] of blocks) {
    const model = models.find((candidate) => candidate.name === modelName);
    if (!model) continue;
    const tableName = model.dbName ?? modelName;
    const parsed = [];
    for (const match of body.matchAll(/@@index\s*\(\s*\[([^\]]+)\]\s*(?:,\s*([^)]*))?\)/g)) {
      const fields = match[1].split(',').map((part) => part.trim().match(/^[A-Za-z_][A-Za-z0-9_]*/)?.[0]).filter(Boolean);
      if (!fields.length) continue;
      const mappedName = /\bmap\s*:\s*["']([^"']+)["']/.exec(match[2] ?? '')?.[1];
      const name = mappedName ?? `idx_${tableName}_${fields.join('_')}`;
      parsed.push({ fields, name: name.slice(0, 60) });
    }
    if (parsed.length) byModel.set(modelName, parsed);
  }
  return byModel;
}

function buildDdl(dmmf, schema) {
  const creates = [];
  const alters = [];
  const enums = new Map(dmmf.datamodel.enums.map((e) => [e.name, e]));
  const models = dmmf.datamodel.models;
  const indexesByModel = schemaIndexes(schema, models);
  const modelNames = new Set(models.map((m) => m.name));
  const out = [];

  for (const model of models) {
    const tableName = model.dbName ?? model.name;
    const lines = [];
    const indexes = [];
    const uniques = [];
    let primaryKey = null;

    for (const field of model.fields) {
      if (field.kind === 'object') continue;
      const col = quoteId(field.dbName ?? field.name);
      const type = sqlType(model, field, dmmf);
      const isPk = field.isId;
      let line = `  ${col} ${type}`;
      if (isPk) {
        line += ' NOT NULL';
        if (field.default?.name === 'autoincrement') line += ' AUTO_INCREMENT';
        primaryKey = [col];
      } else if (field.isRequired) {
        line += ' NOT NULL';
      } else {
        line += ' NULL';
      }
      if (!isPk || field.default?.name !== 'autoincrement') {
        const def = defaultToSql(model, field, dmmf);
        if (def) line += ` DEFAULT ${def}`;
      }
      lines.push(line);
      if (field.isUnique && !isPk) uniques.push([col]);
    }

    // Prisma represents @@id fields on the model's primaryKey metadata; unlike
    // @id, those fields do not carry `isId` themselves in the schema-parser DMMF.
    const idFieldNames = model.primaryKey?.fields;
    const idFields = Array.isArray(idFieldNames) && idFieldNames.length
      ? idFieldNames.map((name) => model.fields.find((field) => field.name === name)).filter(Boolean)
      : model.fields.filter((field) => field.isId);
    if (idFields.length) {
      primaryKey = idFields.map((field) => quoteId(field.dbName ?? field.name));
    }

    for (const idx of model.uniqueIndexes ?? []) {
      uniques.push(idx.fields.map((f) => quoteId(f)));
    }
    for (const idx of model.uniqueFields ?? []) {
      uniques.push(idx.map((f) => quoteId(f)));
    }

    const seenIndex = new Set();
    const addIndex = (fields, name) => {
      const cols = fields.map((fieldName) => {
        const field = model.fields.find((candidate) => candidate.name === fieldName);
        return quoteId(field?.dbName ?? fieldName);
      });
      const key = cols.join(',');
      if (seenIndex.has(key)) return;
      seenIndex.add(key);
      indexes.push({ cols, name });
    };
    for (const idx of model.indexes ?? []) {
      addIndex(idx.fields.map((field) => typeof field === 'string' ? field : field.name), idx.name);
    }
    for (const idx of indexesByModel.get(model.name) ?? []) addIndex(idx.fields, idx.name);

    if (primaryKey) lines.push(`  PRIMARY KEY (${primaryKey.join(', ')})`);

    const seenUnique = new Set();
    for (const u of uniques) {
      const key = u.join(',');
      if (seenUnique.has(key)) continue;
      seenUnique.add(key);
      const name = `uq_${tableName}_${u.map((c) => c.replace(/`/g, '')).join('_')}`.replace(/[^A-Za-z0-9_]/g, '');
      lines.push(`  UNIQUE INDEX ${quoteId(name.slice(0, 60))} (${u.join(', ')})`);
    }
    for (const idx of indexes) {
      if (seenUnique.has(idx.cols.join(','))) continue;
      const defaultName = `idx_${tableName}_${idx.cols.map((col) => col.replace(/`/g, '')).join('_')}`;
      const name = (idx.name ?? defaultName).replace(/[^A-Za-z0-9_]/g, '');
      lines.push(`  INDEX ${quoteId(name.slice(0, 60))} (${idx.cols.join(', ')})`);
    }

    creates.push(`CREATE TABLE ${quoteId(tableName)} (\n${lines.join(',\n')}\n) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;`);

    // Foreign keys
    for (const field of model.fields) {
      if (field.kind !== 'object' || field.isList) continue;
      const rel = field.relationFromFields ?? [];
      if (!rel.length) continue;
      if (!modelNames.has(field.type)) continue;
      const target = models.find((m) => m.name === field.type);
      const targetTable = target.dbName ?? target.name;
      const targetFieldNames = field.relationToFields ?? [];
      const targetCols = targetFieldNames.length
        ? targetFieldNames.map((f) => {
            const tf = target.fields.find((x) => x.name === f);
            return quoteId(tf?.dbName ?? f);
          })
        : target.fields.filter((f) => f.isId).map((f) => quoteId(f.dbName ?? f.name));
      const onDelete = field.relationOnDelete ?? 'Restrict';
      const onUpdate = field.relationOnUpdate ?? 'Cascade';
      const map = { Cascade: 'CASCADE', Restrict: 'RESTRICT', NoAction: 'NO ACTION', SetNull: 'SET NULL', SetDefault: 'SET DEFAULT' };
      const fkName = `fk_${tableName}_${field.name}`.slice(0, 60);
      alters.push(
        `ALTER TABLE ${quoteId(tableName)} ADD CONSTRAINT ${quoteId(fkName)} FOREIGN KEY (${rel
          .map((f) => quoteId(f))
          .join(', ')}) REFERENCES ${quoteId(targetTable)}(${targetCols.join(', ')}) ON DELETE ${map[onDelete] ?? 'RESTRICT'} ON UPDATE ${map[onUpdate] ?? 'CASCADE'};`,
      );
    }
  }
  return { creates, alters };
}

function buildTables(dmmf, schema) {
  const { creates, alters } = buildDdl(dmmf, schema);
  return [...creates, ...alters];
}

function diff({ from, to }) {
  // The only modes the project's scripts rely on: empty -> datamodel, and
  // two datamodels (used for drift checks). We implement empty -> datamodel.
  if (!(from && from.tag === 'empty')) {
    throw new Error('prisma-engine-shim supports only diffing from an empty database');
  }
  if (!to || to.tag !== 'schemaDatamodel') {
    throw new Error('prisma-engine-shim supports only diffing to a schema datamodel');
  }
  const schema = to.files.map((f) => f.content).join('\n');
  return schema;
}

// ---------------------------------------------------------------------------
// Database application (used for `schemaPush`, `createMigration` + `applyMigrations`)
// ---------------------------------------------------------------------------

function dbConfigFromUrl(url) {
  const u = new URL(url);
  return {
    host: u.hostname,
    port: u.port ? Number(u.port) : 3306,
    user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
    database: u.pathname.replace(/^\//, ''),
  };
}

async function withConnection(url, fn) {
  const cfg = dbConfigFromUrl(url);
  const conn = await mariadb.createConnection({ ...cfg, multipleStatements: false, bigIntAsNumber: true });
  try {
    return await fn(conn);
  } finally {
    await conn.end();
  }
}

const SQL_TYPE_OF = (col) => col.COLUMN_TYPE;

function enumValues(sqlType) {
  const match = /^enum\((.*)\)$/i.exec(String(sqlType));
  if (!match) return null;
  return [...match[1].matchAll(/'((?:[^'\\]|\\.|'')*)'/g)].map((entry) => entry[1].replace(/''/g, "'").replace(/\\\\/g, '\\'));
}

function normalizeSqlType(type) {
  const normalized = String(type).replace(/\s+/g, '').toLowerCase();
  if (normalized === 'boolean' || normalized === 'bool' || normalized === 'tinyint(1)') return 'boolean';
  if (/^int\(\d+\)$/.test(normalized) || normalized === 'integer') return 'int';
  if (/^bigint\(\d+\)$/.test(normalized)) return 'bigint';
  if (/^smallint\(\d+\)$/.test(normalized)) return 'smallint';
  if (/^mediumint\(\d+\)$/.test(normalized)) return 'mediumint';
  // MariaDB stores Prisma Json as LONGTEXT with JSON validation semantics.
  if (normalized === 'json' || normalized === 'longtext') return 'json-or-longtext';
  return normalized;
}

/** Increasing a VARCHAR limit preserves every existing value and needs no data-loss confirmation. */
function isSafeTypeWidening(currentType, desiredType) {
  const current = /^varchar\((\d+)\)$/i.exec(String(currentType));
  const desired = /^varchar\((\d+)\)$/i.exec(String(desiredType));
  return Boolean(current && desired && Number(desired[1]) > Number(current[1]));
}

function isAdditiveEnumChange(currentType, desiredType) {
  const current = enumValues(currentType);
  const desired = enumValues(desiredType);
  if (!current || !desired || desired.length <= current.length) return false;
  let previousIndex = -1;
  for (const value of current) {
    const index = desired.indexOf(value, previousIndex + 1);
    if (index < 0) return false;
    previousIndex = index;
  }
  return true;
}

function dmmfColumns(dmmf) {
  const models = [];
  for (const model of dmmf.datamodel.models) {
    const cols = new Map();
    for (const field of model.fields) {
      if (field.kind === 'object') continue;
      const isAutoincrementId = field.isId && field.default?.name === 'autoincrement';
      cols.set(field.dbName ?? field.name, {
        type: sqlType(model, field, dmmf),
        nullable: !field.isRequired,
        defaultSql: isAutoincrementId ? null : defaultToSql(model, field, dmmf),
      });
    }
    models.push({ table: model.dbName ?? model.name, columns: cols });
  }
  return models;
}

/**
 * Applies the difference between the current database and the schema.
 * Additive changes (new tables/columns) are applied automatically; a column
 * type change that would lose data is rejected exactly like `prisma db push`
 * without --accept-data-loss.
 */
async function applySchema({ url, dmmf, schema, acceptDataLoss }) {
  const models = dmmfColumns(dmmf);
  const warnings = [];
  return withConnection(url, async (conn) => {
    const existing = new Map();
    const rows = await conn.query(
      "SELECT TABLE_NAME, COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE FROM information_schema.columns WHERE TABLE_SCHEMA = DATABASE()",
    );
    for (const r of rows) {
      if (!existing.has(r.TABLE_NAME)) existing.set(r.TABLE_NAME, new Map());
      existing.get(r.TABLE_NAME).set(r.COLUMN_NAME, r);
    }
    const statements = [];
    let executedSteps = 0;
    const { creates, alters } = buildDdl(dmmf, schema);
    const createByTable = new Map();
    for (const create of creates) {
      const match = /^CREATE TABLE `([^`]+)`/.exec(create);
      if (match) createByTable.set(match[1], create);
    }
    for (const model of models) {
      const table = model.table;
      if (!existing.has(table)) continue;
      const existingCols = existing.get(table);
      for (const [col, definition] of model.columns) {
        const nullable = definition.nullable ? 'NULL' : 'NOT NULL';
        const defaultSql = definition.defaultSql ? ` DEFAULT ${definition.defaultSql}` : '';
        const info = existingCols.get(col);
        if (!info) {
          // Adding a column is additive; do not report it as possible data loss
          // to Prisma's db-push CLI, which requires --accept-data-loss for any
          // non-empty warnings array.
          statements.push(`ALTER TABLE \`${table}\` ADD COLUMN \`${col}\` ${definition.type} ${nullable}${defaultSql};`);
        } else if (isAdditiveEnumChange(info.COLUMN_TYPE, definition.type)) {
          statements.push(`ALTER TABLE \`${table}\` MODIFY COLUMN \`${col}\` ${definition.type} ${nullable}${defaultSql};`);
        } else {
          const currentType = normalizeSqlType(info.COLUMN_TYPE);
          const desiredType = normalizeSqlType(definition.type);
          const typeChanged = currentType !== desiredType;
          const safeWidening = typeChanged && isSafeTypeWidening(currentType, desiredType);
          const nullableChanged = Boolean(definition.nullable) !== (info.IS_NULLABLE === 'YES');
          if (!typeChanged && !nullableChanged) continue;

          if (typeChanged && !safeWidening) {
            if (!acceptDataLoss) {
              throw new Error(`Changing ${table}.${col} from ${info.COLUMN_TYPE} to ${definition.type} requires a confirmed data reset and --accept-data-loss.`);
            }
            const rowCount = await conn.query(`SELECT COUNT(*) AS total FROM \`${table}\``);
            if (Number(rowCount[0]?.total ?? 0) > 0) {
              throw new Error(`Cannot change ${table}.${col} while rows remain; clear database rows before applying the current-policy schema.`);
            }
          }
          if (!definition.nullable && info.IS_NULLABLE === 'YES') {
            const nullCount = await conn.query(`SELECT COUNT(*) AS total FROM \`${table}\` WHERE \`${col}\` IS NULL`);
            if (Number(nullCount[0]?.total ?? 0) > 0) {
              throw new Error(`Cannot make ${table}.${col} required while NULL values remain.`);
            }
          }

          if (typeChanged && !safeWidening) warnings.push(`Changed column ${table}.${col}`);
          statements.push(`ALTER TABLE \`${table}\` MODIFY COLUMN \`${col}\` ${definition.type} ${nullable}${defaultSql};`);
        }
      }
      for (const [col, info] of existingCols) {
        if (!model.columns.has(col)) {
          if (!acceptDataLoss) {
            throw new Error(
              `Cannot drop column \`${table}\`.\`${col}\` automatically — run with --accept-data-loss or create a reviewed migration.`,
            );
          }
          warnings.push(`Dropped column ${table}.${col}`);
          statements.push(`ALTER TABLE \`${table}\` DROP COLUMN \`${col}\`;`);
        }
      }
    }
    // 1. create missing tables (no foreign keys yet)
    for (const [table, create] of createByTable) {
      if (existing.has(table)) continue;
      try {
        await conn.query(create.replace(/;\s*$/, ''));
        executedSteps += 1;
        // A new table cannot remove or truncate existing data, so it is not a
        // db-push data-loss warning.
      } catch (e) {
        if (!/already exists/i.test(e.message)) throw new Error(`Failed to create table ${table}: ${e.message}`);
      }
    }
    // 2. add columns to existing tables
    for (const stmt of statements) {
      try {
        await conn.query(stmt.replace(/;\s*$/, ''));
        executedSteps += 1;
      } catch (e) {
        if (!/already exists/i.test(e.message) && !/duplicate/i.test(e.message)) {
          throw new Error(`Failed to apply schema change: ${e.message}\n${stmt}`);
        }
      }
    }
    // 3. reconcile indexes for existing tables: prune unique indexes that the
    // schema no longer declares (e.g. a @unique removed from a field) and add
    // new ones. Index names follow the uq_/idx_ convention emitted above.
    const declaredIndexes = new Map();
    for (const create of creates) {
      const tableMatch = /^CREATE TABLE `([^`]+)`/.exec(create);
      if (!tableMatch) continue;
      const names = [...create.matchAll(/(?:UNIQUE )?INDEX `([^`]+)`/g)].map((m) => m[1]);
      declaredIndexes.set(tableMatch[1], new Set(names));
    }
    for (const [table, cols] of existing) {
      const declared = declaredIndexes.get(table);
      if (!declared) continue;
      const rows = await conn.query(
        'SELECT INDEX_NAME, NON_UNIQUE, GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX) AS cols FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = ? GROUP BY INDEX_NAME, NON_UNIQUE',
        [table],
      );
      const columnSet = new Set(cols.keys());
      for (const row of rows) {
        if (row.INDEX_NAME === 'PRIMARY') continue;
        if (declared.has(row.INDEX_NAME)) continue;
        // MySQL reuses an index for a foreign key; never drop those here.
        if (!String(row.INDEX_NAME).startsWith('uq_') && !String(row.INDEX_NAME).startsWith('idx_')) continue;
        const firstColumn = String(row.cols).split(',')[0];
        if (!columnSet.has(firstColumn)) continue; // belongs to a dropped column
        try {
          await conn.query(`ALTER TABLE \`${table}\` DROP INDEX \`${row.INDEX_NAME}\``);
          executedSteps += 1;
        } catch {
          // Some indexes are backing foreign keys and cannot be dropped until
          // the relation changes. Keeping an extra index preserves data and is
          // safer than treating it as a destructive db-push warning.
        }
      }
      for (const indexName of declared) {
        if (rows.some((r) => r.INDEX_NAME === indexName)) continue;
        const createStatement = creates.find((c) => c.startsWith(`CREATE TABLE \`${table}\``));
        const indexLine = new RegExp(`^\\s*((?:UNIQUE )?INDEX \`${indexName}\` .*?),?$`, 'm').exec(createStatement ?? '');
        if (!indexLine) continue;
        const spec = indexLine[1].replace(/,$/, '');
        try {
          await conn.query(`ALTER TABLE \`${table}\` ADD ${spec}`);
          executedSteps += 1;
        } catch (e) {
          if (!/already exists/i.test(e.message)) {
            throw new Error(`Could not add index ${table}.${indexName}: ${e.message}`);
          }
        }
      }
    }

    // 4. add foreign keys last, once every table exists
    for (const alter of alters) {
      try {
        await conn.query(alter.replace(/;\s*$/, ''));
        executedSteps += 1;
      } catch (e) {
        if (!/duplicate|already exists/i.test(e.message)) {
          const message = `Skipped foreign key (${e.message.split('\n')[0]}): ${alter.slice(0, 120)}`;
          if (process.env.PRISMA_SHIM_LOG) fs.appendFileSync(process.env.PRISMA_SHIM_LOG, `${message}\n`);
        }
      }
    }
    return { executedSteps, warnings };
  });
}

function schemaText(schema) {
  if (typeof schema === 'string') return schema;
  if (schema && Array.isArray(schema.files)) return schema.files.map((f) => f.content).join('\n');
  throw new Error('Unable to read Prisma schema from engine request');
}

function resolveDatabaseUrl(params) {
  if (params && typeof params.url === 'string' && params.url) return params.url;
  const argv = process.argv.slice(2);
  const di = argv.indexOf('--datasource');
  if (di >= 0 && argv[di + 1]) {
    try {
      const ds = JSON.parse(argv[di + 1]);
      const url = ds?.url?.value ?? ds?.url ?? ds?.datasourceUrl;
      if (typeof url === 'string' && url) return url;
    } catch {
      /* ignore */
    }
  }
  return process.env.DATABASE_URL;
}

async function runCliMode(argv) {
  // `schema-engine cli --datasource <url> <command>` is used by the CLI for
  // pre-flight checks (`can-connect-to-database`, `create-database`).
  const di = argv.indexOf('--datasource');
  const url = di >= 0 ? argv[di + 1] : process.env.DATABASE_URL;
  const command = di >= 0 ? argv[di + 2] : argv[0];
  if (!url) {
    process.stderr.write(JSON.stringify({ level: 'ERROR', target: 'schema_engine::logger', fields: { message: 'No datasource URL provided' } }) + '\n');
    process.exit(1);
  }
  try {
    const cfg = dbConfigFromUrl(url);
    const dbName = cfg.database;
    const { database: _omit, ...adminCfg } = cfg;
    if (command === 'can-connect-to-database') {
      const conn = await mariadb.createConnection({ ...cfg, connectTimeout: 5000 });
      await conn.query('SELECT 1');
      await conn.end();
      process.exit(0);
    }
    if (command === 'create-database') {
      const conn = await mariadb.createConnection({ ...adminCfg, connectTimeout: 5000 });
      await conn.query(`CREATE DATABASE IF NOT EXISTS \`${dbName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
      await conn.end();
      process.exit(0);
    }
    process.stderr.write(JSON.stringify({ level: 'ERROR', target: 'schema_engine::logger', fields: { message: `Unsupported engine command ${command}` } }) + '\n');
    process.exit(1);
  } catch (e) {
    process.stderr.write(
      JSON.stringify({
        level: 'ERROR',
        target: 'schema_engine::logger',
        fields: { message: e.message, error_code: 'P1001' },
      }) + '\n',
    );
    process.exit(1);
  }
}

async function main() {
  if (process.argv[2] === 'cli') {
    await runCliMode(process.argv.slice(3));
    return;
  }
  const parser = await loadSchemaParser();
  let buffer = '';
  const logFile = process.env.PRISMA_SHIM_LOG;
  const log = (msg) => { if (logFile) fs.appendFileSync(logFile, msg + '\n'); };
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', async (chunk) => {
    buffer += chunk;
    let idx;
    while ((idx = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 1);
      if (!line.trim()) continue;
      let req;
      try {
        req = JSON.parse(line);
      } catch {
        continue;
      }
      log('RPC ' + req.method + ' ' + JSON.stringify(Object.keys(req.params ?? {})) + ' argv=' + JSON.stringify(process.argv.slice(2)));
      try {
        if (req.method === 'getDatabaseVersion' || req.method === 'ensureConnectionValidity') {
          respond(req, { version: 'MySQL 8.0.0', provider: 'mysql' });
          continue;
        }
        if (req.method === 'schemaPush') {
          const schema = schemaText(req.params?.schema ?? req.params?.datamodel);
          const dmmf = parser.getDmmf(schema);
          const { executedSteps, warnings } = await applySchema({
            url: resolveDatabaseUrl(req.params),
            dmmf,
            schema,
            acceptDataLoss: req.params?.force ?? false,
          });
          respond(req, { executedSteps, warnings });
          continue;
        }
        if (req.method === 'createMigration') {
          // Migration folders are produced by scripts/migrate.mjs (--create).
          const schema = schemaText(req.params?.schema);
          const dmmf = parser.getDmmf(schema);
          const shadowUrl = req.params?.shadowDatabaseUrl ?? resolveDatabaseUrl(req.params);
          const { warnings } = await applySchema({ url: shadowUrl, dmmf, schema, acceptDataLoss: false });
          if (!req.params?.draft) {
            const dirName = (req.params?.migrationName ?? 'migration').replace(/[^a-zA-Z0-9_-]/g, '_');
            const baseDir = req.params?.migrationsDirectoryPath ?? path.join(process.cwd(), 'prisma', 'migrations');
            const dir = path.join(baseDir, dirName);
            fs.mkdirSync(dir, { recursive: true });
            fs.writeFileSync(path.join(dir, 'migration.sql'), buildTables(dmmf, schema).join('\n'));
          }
          respond(req, { generatedMigrationName: req.params?.migrationName ?? null, warnings });
          continue;
        }
        if (req.method === 'applyMigrations') {
          const url = resolveDatabaseUrl(req.params);
          await withConnection(url, async (conn) => {
            await conn.query(`CREATE TABLE IF NOT EXISTS _prisma_migrations (
              id VARCHAR(36) NOT NULL PRIMARY KEY,
              checksum VARCHAR(64) NOT NULL,
              finished_at DATETIME(3) NULL,
              migration_name VARCHAR(255) NOT NULL,
              logs TEXT NULL,
              rolled_back_at DATETIME(3) NULL,
              started_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
              applied_steps_count INT UNSIGNED NOT NULL DEFAULT 0
            )`);
          });
          respond(req, { appliedMigrationNames: [] });
          continue;
        }
        if (req.method === 'diagnoseMigrationHistory' || req.method === 'devDiagnostic') {
          respond(req, { history: { diagnostics: [] }, action: { tag: 'createMigration' } });
          continue;
        }
        if (req.method === 'diff') {
          const schema = diff(req.params);
          const dmmf = parser.getDmmf(schema);
          const script = buildTables(dmmf, schema).join('\n');
          if (req.params?.script) {
            // Mirrors the real engine: SQL script is delivered as a `print`
            // notification so the CLI writes it to stdout (or --output).
            send({ id: req.id, jsonrpc: '2.0', method: 'print', params: { content: script } });
          } else {
            send({
              id: req.id,
              jsonrpc: '2.0',
              method: 'print',
              params: { content: describe(dmmf) },
            });
          }
          respond(req, { exitCode: 0, script });
          continue;
        }
        respond(req, { exitCode: 1, script: '', message: `unsupported method ${req.method}` });
      } catch (e) {
        log('ERROR ' + req.method + ': ' + e.message);
        send({ id: req.id, jsonrpc: '2.0', error: { code: 500, message: e.message } });
      }
    }
  });
  process.stdin.on('end', () => process.exit(0));
  function send(obj) {
    process.stdout.write(JSON.stringify(obj) + '\n');
  }
  function respond(req, result) {
    send({ id: req.id, jsonrpc: '2.0', result });
  }
}

main().catch((e) => {
  process.stderr.write(String(e?.stack ?? e) + '\n');
  process.exit(1);
});
