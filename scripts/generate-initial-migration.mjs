import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { getDMMF } = require("@prisma/internals");
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const schemaPath = path.join(root, "prisma", "schema.prisma");
const schema = await fs.readFile(schemaPath, "utf8");
const dmmf = await getDMMF({ datamodel: schema });
const modelBlocks = new Map(
  [...schema.matchAll(/^model\s+(\w+)\s*\{([\s\S]*?)^\}/gm)].map((match) => [match[1], match[2]]),
);
const enumValues = new Map(dmmf.datamodel.enums.map((item) => [item.name, item.values.map((value) => value.name)]));
const quote = (identifier) => `\`${identifier.replaceAll("`", "``")}\``;
const sqlString = (value) => `'${String(value).replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'`;
const lines = [
  "-- Initial schema generated from prisma/schema.prisma.",
  "-- Subsequent changes should be created with `prisma migrate dev`.",
  "SET NAMES utf8mb4;",
  "",
];
const foreignKeys = [];

function nativeType(field) {
  if (field.kind === "enum") {
    const values = enumValues.get(field.type);
    if (!values) throw new Error(`Unknown enum ${field.type} on ${field.name}`);
    return `ENUM(${values.map(sqlString).join(", ")})`;
  }
  const [nativeName, args = []] = field.nativeType ?? [];
  switch (nativeName) {
    case "VarChar": return `VARCHAR(${args[0] ?? 191})`;
    case "Char": return `CHAR(${args[0] ?? 1})`;
    case "Text": return "TEXT";
    case "MediumText": return "MEDIUMTEXT";
    case "LongText": return "LONGTEXT";
    case "Decimal": return `DECIMAL(${args[0] ?? 65},${args[1] ?? 30})`;
    case "Date": return "DATE";
    case "Time": return "TIME(0)";
    case "DateTime": return "DATETIME(3)";
    case "Timestamp": return "TIMESTAMP(0)";
    case "Json": return "JSON";
    case "Blob": return "BLOB";
    case "LongBlob": return "LONGBLOB";
  }
  switch (field.type) {
    case "String": return "VARCHAR(191)";
    case "Int": return "INTEGER";
    case "BigInt": return "BIGINT";
    case "Float": return "DOUBLE";
    case "Decimal": return "DECIMAL(65,30)";
    case "Boolean": return "BOOLEAN";
    case "DateTime": return "DATETIME(3)";
    case "Json": return "JSON";
    case "Bytes": return "LONGBLOB";
    default: throw new Error(`Unsupported MySQL field type ${field.type} (${nativeName ?? "no native type"}) at ${field.name}`);
  }
}

function defaultSql(field) {
  if (!field.hasDefaultValue || field.default === undefined || field.default === null) return "";
  const value = field.default;
  if (typeof value === "object") {
    if (value.name === "now") return " DEFAULT CURRENT_TIMESTAMP(3)";
    if (["cuid", "uuid", "nanoid", "ulid"].includes(value.name)) return "";
    if (value.name === "autoincrement") return " AUTO_INCREMENT";
    if (value.name === "dbgenerated") return "";
    throw new Error(`Unsupported database default ${JSON.stringify(value)} on ${field.name}`);
  }
  if (typeof value === "string") return ` DEFAULT ${sqlString(value)}`;
  if (typeof value === "boolean") return ` DEFAULT ${value ? "TRUE" : "FALSE"}`;
  if (typeof value === "number") return ` DEFAULT ${value}`;
  throw new Error(`Unsupported database default on ${field.name}`);
}

function parseModelIndexes(modelName, body) {
  const result = [];
  const fieldMaps = new Map();
  for (const rawLine of body.split("\n")) {
    const line = rawLine.trim();
    if (!line || line.startsWith("//")) continue;
    const field = line.match(/^(\w+)\s+[\w?\[\]]+\s/);
    if (field && line.includes("@unique")) {
      const map = line.match(/@unique\([^)]*\bmap:\s*"([^"]+)"[^)]*\)/)?.[1];
      fieldMaps.set(field[1], map ?? `${modelName}_${field[1]}_key`);
    }
    const modelIndex = line.match(/^@@(index|unique)\(\[([^\]]+)\](.*)\)$/);
    if (!modelIndex) continue;
    const type = modelIndex[1] === "unique" ? "UNIQUE INDEX" : "INDEX";
    const fields = modelIndex[2].split(",").map((part) => part.trim().split(/\s+/)[0]);
    const mappedName = modelIndex[3].match(/\bmap:\s*"([^"]+)"/)?.[1];
    const defaultName = `${modelName}_${fields.join("_")}_${type === "UNIQUE INDEX" ? "key" : "idx"}`;
    result.push({ fields, name: mappedName ?? defaultName, type });
  }
  return { result, fieldMaps };
}

for (const model of dmmf.datamodel.models) {
  const body = modelBlocks.get(model.name);
  if (body === undefined) throw new Error(`Could not parse schema model ${model.name}`);
  const { result: declaredIndexes, fieldMaps } = parseModelIndexes(model.name, body);
  const columns = [];
  for (const field of model.fields.filter((item) => item.kind !== "object")) {
    const definition = `  ${quote(field.name)} ${nativeType(field)}${field.isRequired ? " NOT NULL" : " NULL"}${defaultSql(field)}`;
    columns.push(definition);
  }

  const primaryKey = model.primaryKey?.fields ?? model.fields.filter((field) => field.isId).map((field) => field.name);
  if (primaryKey.length) columns.push(`  PRIMARY KEY (${primaryKey.map(quote).join(", ")})`);

  const indexes = [
    ...model.fields
      .filter((field) => field.isUnique && !field.isId)
      .map((field) => ({ fields: [field.name], name: fieldMaps.get(field.name) ?? `${model.name}_${field.name}_key`, type: "UNIQUE INDEX" })),
    ...model.uniqueIndexes.map((index) => {
      const declared = declaredIndexes.find((item) => item.type === "UNIQUE INDEX" && item.fields.join(",") === index.fields.join(","));
      return { fields: index.fields, name: declared?.name ?? `${model.name}_${index.fields.join("_")}_key`, type: "UNIQUE INDEX" };
    }),
    ...declaredIndexes.filter((index) => index.type === "INDEX"),
  ];
  const seenIndexes = new Set();
  for (const index of indexes) {
    const signature = `${index.type}:${index.name}:${index.fields.join(",")}`;
    if (seenIndexes.has(signature)) continue;
    seenIndexes.add(signature);
    if (index.name.length > 64) throw new Error(`MySQL index name exceeds 64 characters: ${index.name}`);
    columns.push(`  ${index.type} ${quote(index.name)} (${index.fields.map(quote).join(", ")})`);
  }

  lines.push(
    `CREATE TABLE ${quote(model.name)} (\n${columns.join(",\n")}\n) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;`,
    "",
  );

  for (const relation of model.fields.filter((field) => field.kind === "object" && field.relationFromFields?.length)) {
    const target = dmmf.datamodel.models.find((item) => item.name === relation.type);
    if (!target) throw new Error(`Missing target model ${relation.type} for ${model.name}.${relation.name}`);
    const fields = relation.relationFromFields;
    const keyName = `${model.name}_${fields.join("_")}_fkey`;
    if (keyName.length > 64) throw new Error(`MySQL foreign key name exceeds 64 characters: ${keyName}`);
    const onDelete = ({ Restrict: "RESTRICT", Cascade: "CASCADE", SetNull: "SET NULL", NoAction: "NO ACTION" })[relation.relationOnDelete] ?? "RESTRICT";
    foreignKeys.push(
      `ALTER TABLE ${quote(model.name)} ADD CONSTRAINT ${quote(keyName)} FOREIGN KEY (${fields.map(quote).join(", ")}) REFERENCES ${quote(target.name)} (${relation.relationToFields.map(quote).join(", ")}) ON DELETE ${onDelete} ON UPDATE CASCADE;`,
    );
  }
}

lines.push("-- Add foreign keys after table creation so self and cross references are available.", ...foreignKeys, "");
const migrationDir = path.join(root, "prisma", "migrations", "20261209000000_init");
await fs.mkdir(migrationDir, { recursive: true });
await fs.writeFile(path.join(migrationDir, "migration.sql"), lines.join("\n"));
await fs.writeFile(path.join(root, "prisma", "migrations", "migration_lock.toml"), 'provider = "mysql"\n');
console.log(`Wrote the initial migration for ${dmmf.datamodel.models.length} tables (${foreignKeys.length} foreign keys).`);
