/**
 * Static validation of cell templates against a module's declared surface.
 *
 * Everything a template references must be declared: root fields by the
 * module's field registry, collection entries by the collection's item
 * fields, functions by the function registry. Validation runs in the editor
 * (client-safe, same code) and again on the server before a configuration is
 * saved, and defensively in the worker. This is why an invalid mapping can
 * never loop in the background failing forever.
 */

import { MAX_EACH_NESTING, MAX_REPEAT_NESTING } from '../limits';
import type { BodyNode, ExprNode } from './ast';
import { getSpreadsheetFunction, SPREADSHEET_FUNCTIONS } from './functions';
import { parseCellTemplate } from './template-parser';

/** What one validation context allows. Derived from a module adapter. */
export type TemplateScope = {
  /** Root field paths (e.g. `order.code`) valid at the top level. */
  rootFields: ReadonlySet<string>;
  /**
   * Collections by full path (`order.items`), each with its item field local
   * names (`sku`, `quantity`, …) — loop aliases expose exactly these plus
   * `index`, `first`, `last`.
   */
  collections: Readonly<Record<string, ReadonlySet<string>>>;
  /**
   * The default alias each collection is documented with (`order.items` →
   * `item`). Referencing an alias outside a loop produces the "wrap it in an
   * each" error instead of a generic unknown-field error.
   */
  aliases?: Readonly<Record<string, string>>;
  /**
   * Aliases already bound by the surrounding context — e.g. a row template
   * whose source IS a collection binds its alias for the whole row, no
   * explicit {{#each}} needed. Seeded into the walk before the body.
   */
  boundAliases?: Readonly<Record<string, string>>;
};

export type ValidationIssue = { message: string; position?: number };

const LOOP_META_FIELDS = new Set(['index', 'first', 'last']);

type WalkState = {
  issues: ValidationIssue[];
  /** alias → collection path, for the body currently being walked. */
  bindings: Readonly<Record<string, string>>;
  eachDepth: number;
  repeatDepth: number;
};

export function validateCellTemplate(source: string, scope: TemplateScope): ValidationIssue[] {
  const parsed = parseCellTemplate(source);
  if (!parsed.ok) return parsed.issues;
  const state: WalkState = {
    issues: [],
    bindings: scope.boundAliases ? { ...scope.boundAliases } : {},
    eachDepth: 0,
    repeatDepth: 0,
  };
  walkBody(parsed.body, scope, state);
  return state.issues;
}

function walkBody(body: readonly BodyNode[], scope: TemplateScope, state: WalkState): void {
  for (const node of body) {
    switch (node.kind) {
      case 'text':
        break;
      case 'value':
        walkExpression(node.expr, scope, state);
        break;
      case 'each': {
        if (!scope.collections[node.collectionPath]) {
          const available = Object.keys(scope.collections);
          state.issues.push({
            message: `"${node.collectionPath}" is not a list this module offers.${available.length > 0 ? ` Available lists: ${available.join(', ')}.` : ''}`,
          });
        }
        state.eachDepth += 1;
        if (state.eachDepth > MAX_EACH_NESTING) {
          state.issues.push({ message: `Lists can be nested at most ${MAX_EACH_NESTING} levels deep.` });
        }
        walkBody(node.body, scope, {
          ...state,
          bindings: { ...state.bindings, [node.alias]: node.collectionPath },
        });
        state.eachDepth -= 1;
        break;
      }
      case 'if':
        walkExpression(node.condition, scope, state);
        walkBody(node.body, scope, state);
        walkBody(node.elseBody, scope, state);
        break;
      case 'repeat': {
        state.repeatDepth += 1;
        if (state.repeatDepth > MAX_REPEAT_NESTING) {
          state.issues.push({ message: 'Repeat blocks cannot be nested inside another repeat block.' });
        }
        walkExpression(node.countExpr, scope, state);
        walkBody(node.body, scope, {
          ...state,
          bindings: { ...state.bindings, [node.alias]: '__repeat__' },
        });
        state.repeatDepth -= 1;
        break;
      }
    }
  }
}

function walkExpression(node: ExprNode, scope: TemplateScope, state: WalkState): void {
  switch (node.kind) {
    case 'literal':
      break;
    case 'variable':
      state.issues.push(...validateVariablePath(node.path, scope, state));
      break;
    case 'unary':
      walkExpression(node.operand, scope, state);
      break;
    case 'binary':
      walkExpression(node.left, scope, state);
      walkExpression(node.right, scope, state);
      break;
    case 'call': {
      const fn = getSpreadsheetFunction(node.name);
      if (!fn) {
        const suggestions = SPREADSHEET_FUNCTIONS.slice(0, 6).map((f) => f.name).join(', ');
        state.issues.push({
          message: `"${node.name}" is not a known function. Known functions include: ${suggestions}, …`,
        });
        node.args.forEach((arg) => walkExpression(arg, scope, state));
        break;
      }
      if (node.args.length < fn.minArgs || node.args.length > fn.maxArgs) {
        state.issues.push({
          message:
            node.args.length < fn.minArgs
              ? `"${fn.name}" needs at least ${fn.minArgs} value${fn.minArgs === 1 ? '' : 's'}: ${fn.signature}.`
              : `"${fn.name}" accepts at most ${fn.maxArgs} values: ${fn.signature}.`,
        });
      }
      node.args.forEach((arg) => walkExpression(arg, scope, state));
      break;
    }
  }
}

function validateVariablePath(path: string, scope: TemplateScope, state: WalkState): ValidationIssue[] {
  // Loop alias references: `item.sku`, `unit.index`, … (innermost wins).
  for (const [alias, collectionPath] of Object.entries(state.bindings)) {
    if (path === alias || path.startsWith(`${alias}.`)) {
      if (collectionPath === '__repeat__') {
        const local = path === alias ? '' : path.slice(alias.length + 1);
        if (local === '' || LOOP_META_FIELDS.has(local)) return [];
        return [
          { message: `"${alias}" is a repeat counter — it has no fields. Use ${alias}.index, ${alias}.first or ${alias}.last.` },
        ];
      }
      const fields = scope.collections[collectionPath];
      if (!fields) return []; // unknown collection already reported at the block
      const local = path === alias ? '' : path.slice(alias.length + 1);
      if (local === '' || LOOP_META_FIELDS.has(local)) return [];
      if (fields.has(local)) return [];
      return [
        {
          message: `"${path}" is not a field of "${alias}". Available: ${[...fields].join(', ')}, index, first, last.`,
        },
      ];
    }
  }
  if (scope.rootFields.has(path)) return [];
  // A bare path that looks like it wants a collection entry without a loop.
  for (const collectionPath of Object.keys(scope.collections)) {
    if (path === collectionPath) {
      return [
        { message: `"${path}" is a list — iterate it with {{#each ${path} as item}} … {{/each}}.` },
      ];
    }
    if (path.startsWith(`${collectionPath}.`)) {
      return [
        { message: `"${path}" addresses one list entry — wrap it in {{#each ${collectionPath} as item}} … {{/each}}.` },
      ];
    }
  }
  // A default-alias reference outside a loop ({{item.sku}} with no each).
  for (const [alias, collectionPath] of Object.entries(scope.aliases ?? {})) {
    if (path === alias || path.startsWith(`${alias}.`)) {
      return [
        { message: `"${path}" addresses one list entry — wrap it in {{#each ${collectionPath} as ${alias}}} … {{/each}}.` },
      ];
    }
  }
  return [{ message: `"${path}" is not a field this module offers. Pick a field from the field library.` }];
}
