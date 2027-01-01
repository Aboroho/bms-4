/**
 * AST evaluator for the spreadsheet automation engine. Pure and client-safe.
 *
 * Hard guarantees:
 * - The ONLY input is the AST produced by the parser — there is no string
 *   path to host code anywhere in this file.
 * - Values are exclusively string | number | boolean | null (plus arrays
 *   inside loop contexts). No implicit numeric coercion: `+` on a string
 *   yields null (an empty cell), never a surprise concatenation or NaN.
 * - Every node visit and every loop iteration charges the step budget; a
 *   template that exceeds it fails with a budget error instead of hanging
 *   a preview request or the background worker.
 * - Division/modulo by zero yields null (empty cell), documented.
 * - Missing values are null everywhere: rendering an absent field is an
 *   empty cell, never an error.
 */

import { MAX_REPEAT_COUNT, MAX_RENDER_STEPS } from '../limits';
import type { BodyNode, ExprNode } from './ast';
import { evaluateSpreadsheetFunction, getSpreadsheetFunction, type SpreadsheetValue } from './functions';

export type LoopScope = {
  alias: string;
  /** Field values of the current entry, keyed by the item field's local name. */
  fields: Readonly<Record<string, SpreadsheetValue>>;
  index: number;
  first: boolean;
  last: boolean;
};

export type EvaluationContext = {
  /** Root record values keyed by their full registry path. */
  record: Readonly<Record<string, SpreadsheetValue>>;
  scopes: readonly LoopScope[];
};

export type EvaluateIssue = { message: string };

export type EvaluationRun = { steps: number };

class BudgetExceededError extends Error {
  constructor() {
    super('The mapping is too heavy to evaluate. Simplify it or use fewer repetitions.');
  }
}

export class Evaluator {
  private steps = 0;

  private charge(): void {
    this.steps += 1;
    if (this.steps > MAX_RENDER_STEPS) throw new BudgetExceededError();
  }

  evaluateExpression(node: ExprNode, context: EvaluationContext): SpreadsheetValue | SpreadsheetValue[] {
    this.charge();
    switch (node.kind) {
      case 'literal':
        return node.value;
      case 'variable':
        return this.resolveVariable(node.path, context);
      case 'unary': {
        const operand = this.evaluateExpression(node.operand, context);
        if (node.op === 'negate') {
          const n = typeof operand === 'number' ? operand : null;
          return n === null ? null : -n;
        }
        return !isTruthy(operand);
      }
      case 'binary':
        return this.evaluateBinary(node, context);
      case 'call': {
        const definition = getSpreadsheetFunction(node.name);
        if (!definition) return null;
        const args = node.args.map((arg) => this.evaluateExpression(arg, context));
        const result = evaluateSpreadsheetFunction(node.name, args);
        return result.ok ? result.value : null;
      }
    }
  }

  /** A collection operand collapses to its joined text inside operators. */
  private scalarOf(value: SpreadsheetValue | SpreadsheetValue[]): SpreadsheetValue {
    return Array.isArray(value) ? stringify(value) : value;
  }

  private resolveVariable(path: string, context: EvaluationContext): SpreadsheetValue | SpreadsheetValue[] {
    // Innermost scope wins: a repeat alias shadows an each alias with the
    // same name, an each alias shadows the root record.
    for (let i = context.scopes.length - 1; i >= 0; i -= 1) {
      const scope = context.scopes[i]!;
      if (path === scope.alias || path.startsWith(`${scope.alias}.`)) {
        const local = path === scope.alias ? '' : path.slice(scope.alias.length + 1);
        if (local === 'index') return scope.index + 1;
        if (local === 'first') return scope.first;
        if (local === 'last') return scope.last;
        if (local === '') return scope.fields.__id ?? null;
        return scope.fields[local] ?? null;
      }
    }
    return context.record[path] ?? null;
  }

  private evaluateBinary(node: Extract<ExprNode, { kind: 'binary' }>, context: EvaluationContext): SpreadsheetValue {
    // && and || short-circuit (and pass through the raw operands).
    if (node.op === '&&') {
      const left = this.evaluateExpression(node.left, context);
      return isTruthy(left) ? this.scalarOf(this.evaluateExpression(node.right, context)) : (coerceBool(left) as SpreadsheetValue);
    }
    if (node.op === '||') {
      const left = this.evaluateExpression(node.left, context);
      return isTruthy(left) ? (coerceBool(left) as SpreadsheetValue) : this.scalarOf(this.evaluateExpression(node.right, context));
    }
    const left = this.evaluateExpression(node.left, context);
    const right = this.evaluateExpression(node.right, context);
    switch (node.op) {
      case '==':
        return valuesEqual(left, right);
      case '!=':
        return !valuesEqual(left, right);
      case '>':
      case '>=':
      case '<':
      case '<=': {
        const a = typeof left === 'number' ? left : null;
        const b = typeof right === 'number' ? right : null;
        if (a === null || b === null) return null;
        if (node.op === '>') return a > b;
        if (node.op === '>=') return a >= b;
        if (node.op === '<') return a < b;
        return a <= b;
      }
      case '+':
      case '-':
      case '*':
      case '/':
      case '%': {
        const a = typeof left === 'number' ? left : null;
        const b = typeof right === 'number' ? right : null;
        if (a === null || b === null) return null;
        if ((node.op === '/' || node.op === '%') && b === 0) return null;
        switch (node.op) {
          case '+':
            return a + b;
          case '-':
            return a - b;
          case '*':
            return a * b;
          case '/':
            return a / b;
          default:
            return a % b;
        }
      }
    }
    return null;
  }

  /**
   * Evaluates a template body to its cell value. A body that is exactly one
   * value action preserves the native value (numbers stay numbers, empty
   * stays null) — the same contract the legacy one-row renderer honored, so
   * numeric spreadsheet cells keep their type.
   */
  evaluateBody(body: readonly BodyNode[], context: EvaluationContext): SpreadsheetValue {
    const meaningful = body.filter((node) => !(node.kind === 'text' && node.value === ''));
    if (meaningful.length === 1 && meaningful[0]!.kind === 'value') {
      const value = this.evaluateExpression(meaningful[0]!.expr, context);
      if (Array.isArray(value)) return value.length === 0 ? null : value.map((v) => stringify(v)).join('\n');
      return value;
    }
    let rendered = '';
    for (const node of body) {
      this.charge();
      switch (node.kind) {
        case 'text':
          rendered += node.value;
          break;
        case 'value': {
          const value = this.evaluateExpression(node.expr, context);
          if (Array.isArray(value)) {
            rendered += value.length === 0 ? '' : value.map((v) => stringify(v)).join('\n');
          } else {
            rendered += stringify(value);
          }
          break;
        }
        case 'each': {
          const items = this.resolveCollection(node.collectionPath, context);
          // A body written as `{{item.sku}}\n` (newline inside the block) is
          // the idiomatic line-per-entry form; the dangling newline after the
          // LAST entry is chomped so the cell does not end with an empty line.
          const shouldChomp = bodyEndsWithNewline(node.body);
          items.forEach((item, index) => {
            this.charge();
            const scope: LoopScope = {
              alias: node.alias,
              fields: item,
              index,
              first: index === 0,
              last: index === items.length - 1,
            };
            const next: EvaluationContext = { record: context.record, scopes: [...context.scopes, scope] };
            rendered += stringify(this.evaluateBody(node.body, next));
          });
          if (shouldChomp) rendered = rendered.replace(/\n$/, '');
          break;
        }
        case 'if': {
          const condition = this.evaluateExpression(node.condition, context);
          rendered += stringify(
            isTruthy(condition) ? this.evaluateBody(node.body, context) : this.evaluateBody(node.elseBody, context),
          );
          break;
        }
        case 'repeat': {
          const countValue = this.evaluateExpression(node.countExpr, context);
          const count = requireBoundedCount(countValue);
          const parts: string[] = [];
          for (let i = 0; i < count; i += 1) {
            this.charge();
            const scope: LoopScope = {
              alias: node.alias,
              fields: {},
              index: i,
              first: i === 0,
              last: i === count - 1,
            };
            const next: EvaluationContext = { record: context.record, scopes: [...context.scopes, scope] };
            parts.push(stringify(this.evaluateBody(node.body, next)));
          }
          rendered += parts.join(node.separator);
          break;
        }
      }
    }
    return rendered === '' ? null : rendered;
  }

  private resolveCollection(
    collectionPath: string,
    context: EvaluationContext,
  ): Array<Record<string, SpreadsheetValue>> {
    this.charge();
    // A collection reference may come from a scope alias (nested collections)
    // or from the root record. Root: `context.record['__collection:' + path]`.
    const rootValue = context.record[`__collection:${collectionPath}`];
    if (Array.isArray(rootValue)) return rootValue as Array<Record<string, SpreadsheetValue>>;
    for (let i = context.scopes.length - 1; i >= 0; i -= 1) {
      const scope = context.scopes[i]!;
      const nested = scope.fields[`__collection:${collectionPath}`];
      if (Array.isArray(nested)) return nested as Array<Record<string, SpreadsheetValue>>;
    }
    return [];
  }

  get stepCount(): number {
    return this.steps;
  }
}

/**
 * A repeat count must be a bounded positive integer. Zero or missing → no
 * repetitions (an empty result, documented); a value beyond the engine's
 * repetition limit throws the budget error — the caller (preview or worker)
 * surfaces it as "this mapping repeats too many times" instead of silently
 * truncating data.
 */
export function requireBoundedCount(value: SpreadsheetValue | SpreadsheetValue[] | undefined): number {
  if (value === null || value === undefined || value === false || value === '') return 0;
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  const integer = Math.floor(value);
  if (integer <= 0) return 0;
  if (integer > MAX_REPEAT_COUNT) {
    throw new BudgetExceededError();
  }
  return integer;
}

export function normalizeCount(value: SpreadsheetValue | SpreadsheetValue[] | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  const integer = Math.floor(value);
  if (integer <= 0) return 0;
  return Math.min(integer, MAX_REPEAT_COUNT);
}

export function isTruthy(value: SpreadsheetValue | SpreadsheetValue[] | undefined): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value === 'string') return value.trim() !== '';
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  if (Array.isArray(value)) return value.length > 0;
  return false;
}

function coerceBool(value: SpreadsheetValue | SpreadsheetValue[] | undefined): boolean {
  return isTruthy(value);
}

/** Equality with a small type discipline: mixed number/string never equal. */
function valuesEqual(left: SpreadsheetValue | SpreadsheetValue[], right: SpreadsheetValue | SpreadsheetValue[]): boolean {
  if (Array.isArray(left) || Array.isArray(right)) return left === right;
  if (typeof left === 'string' && left === '' && right === null) return true;
  if (typeof right === 'string' && right === '' && left === null) return true;
  return left === right;
}

/** The single canonical stringification used by every rendered cell. */
/** True when the block body's last text node ends with a newline. */
function bodyEndsWithNewline(body: readonly BodyNode[]): boolean {
  const last = body[body.length - 1];
  return Boolean(last && last.kind === 'text' && last.value.endsWith('\n'));
}

export function stringify(value: SpreadsheetValue | SpreadsheetValue[] | null | undefined): string {
  if (value === null || value === undefined) return '';
  if (Array.isArray(value)) return value.length === 0 ? '' : value.map((v) => stringify(v)).join('\n');
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  if (typeof value === 'number') return Number.isInteger(value) ? String(value) : String(value);
  return value;
}

export function isBudgetError(error: unknown): boolean {
  return error instanceof BudgetExceededError;
}
