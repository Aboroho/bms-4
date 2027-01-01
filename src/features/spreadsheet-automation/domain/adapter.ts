/**
 * The module adapter contract — the seam that makes the spreadsheet engine
 * reusable without leaking any business module into it.
 *
 * The engine never queries Orders, Products, Inventory, or any other module.
 * A module registers an ADAPTER that declares (a) the fields it exposes as
 * spreadsheet variables, (b) the collections it offers for iteration, and
 * (c) — server-side — how to load an evaluation context and sample records
 * for a source record. Every exposed field is an explicit, allow-listed
 * decision: internal database ids beyond the module's declared stable
 * identities, credentials, and anything not in the registry can never reach
 * a template.
 *
 * Pure and client-safe: this file is types and metadata only.
 */

import type { CellValue } from '@/features/integrations/domain/service-contracts';
import type { SpreadsheetValue } from './expression/functions';
import type { EvaluationContext } from './expression/evaluate';

export type SpreadsheetModuleFieldType = 'text' | 'number' | 'money' | 'date' | 'datetime' | 'boolean';

export type SpreadsheetModuleField = {
  /** Full dotted path as used in templates, e.g. `order.code`. */
  path: string;
  label: string;
  category: string;
  description: string;
  valueType: SpreadsheetModuleFieldType;
  /** Example value shown in the picker and the manual. */
  example: string;
  /** Only the module's designated external identifier qualifies. */
  canBeMatchingKey?: boolean;
  /** Sensitive/internal — documented in the editor as such, still insertable. */
  internal?: boolean;
};

export type SpreadsheetModuleCollection = {
  /** Full template-facing path, e.g. `order.items` or nested `item.parts`. */
  path: string;
  label: string;
  description: string;
  /** The alias a loop binds (`{{#each order.items as item}}`). */
  alias: string;
  /**
   * Fields of ONE entry, keyed by full path as used in templates — always
   * `${alias}.${localName}` (e.g. `item.sku`, `part.line_no`). The engine
   * derives local names automatically.
   */
  itemFields: readonly SpreadsheetModuleField[];
  /** Collections reachable from ONE entry (nested iteration). */
  nestedCollections?: readonly SpreadsheetModuleCollection[];
};

/**
 * The declared surface of one module. `fields` covers everything valid at
 * the top level; `collections` cover loop contexts. The engine validates
 * every saved template against exactly this surface.
 */
export type SpreadsheetModuleAdapter = {
  moduleId: string;
  moduleName: string;
  /** All top-level fields (aggregated legacy item fields included). */
  fields: readonly SpreadsheetModuleField[];
  /** Collections available to `{{#each}}`. */
  collections: readonly SpreadsheetModuleCollection[];
  /** The one field a worksheet's matching column must contain. */
  matchingFieldPath: string;
  /**
   * Aggregate fields that summarize a collection (e.g. `items.count`) —
   * displayed in the picker's collection group rather than the top level.
   */
  collectionSummaryFields?: readonly SpreadsheetModuleField[];
};

/**
 * One evaluation context for one source record, produced server-side by the
 * module's source. The engine renders/generates strictly from this shape.
 */
export type SpreadsheetModuleContext = {
  /** The module's stable identity for the source record (never a row number). */
  sourceRecordId: string;
  /** Root values keyed by full registry path. */
  record: Readonly<Record<string, SpreadsheetValue>>;
  /**
   * Collections keyed by full path; each entry carries its declared item
   * fields keyed by LOCAL name (`sku`, `quantity`, … — the path suffix after
   * the loop alias) plus `__id`, the module's stable identity for that entry
   * (used for generated-row keys, never insertable into templates). Nested
   * collections ride along as `__collection:<path>` arrays.
   */
  collections: Readonly<Record<string, readonly Readonly<Record<string, SpreadsheetValue>>[]>>;
};

/** Coerces a CellValue into the engine's value space. */
export function toModuleValue(value: CellValue): SpreadsheetValue {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value;
  return null;
}

/**
 * Builds the engine's validation scope (and picker data) from an adapter —
 * the single place adapter metadata becomes language scope. Collections are
 * keyed by their template-facing path with LOCAL field names (the suffix
 * after the collection alias), exactly what the loop validator and the
 * evaluator consume.
 */
export function templateScopeForAdapter(adapter: SpreadsheetModuleAdapter): {
  rootFields: ReadonlySet<string>;
  collections: Readonly<Record<string, ReadonlySet<string>>>;
  aliases: Readonly<Record<string, string>>;
} {
  const rootFields = new Set(adapter.fields.map((field) => field.path));
  const collections: Record<string, ReadonlySet<string>> = {};
  const aliases: Record<string, string> = {};

  const registerCollection = (collection: SpreadsheetModuleCollection): void => {
    const localNames = new Set<string>();
    for (const field of collection.itemFields) {
      const local = field.path.startsWith(`${collection.alias}.`)
        ? field.path.slice(collection.alias.length + 1)
        : field.path;
      localNames.add(local);
    }
    collections[collection.path] = localNames;
    aliases[collection.alias] = collection.path;
    for (const nested of collection.nestedCollections ?? []) registerCollection(nested);
  };
  for (const collection of adapter.collections) registerCollection(collection);

  return { rootFields, collections, aliases };
}

/**
 * Adapts a module context into the engine's runtime evaluation context: the
 * module's collections ride into the record under the engine's internal
 * `__collection:<path>` keys, where the evaluator's `{{#each}}` finds them.
 * The mapping is additive — module fields never collide with internal keys.
 */
export function toEvaluationContext(moduleContext: SpreadsheetModuleContext): EvaluationContext {
  const record: Record<string, SpreadsheetValue> = { ...moduleContext.record };
  for (const [path, entries] of Object.entries(moduleContext.collections)) {
    record[`__collection:${path}`] = entries as unknown as SpreadsheetValue;
  }
  return { record, scopes: [] };
}
