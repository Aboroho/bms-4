/**
 * The registry of built-in helper functions for spreadsheet expressions.
 *
 * This is the ONLY set of functions a template can call — a call to anything
 * not listed here fails validation before it is ever saved, and the evaluator
 * dispatches through this table, so there is no path to host functions or
 * dynamic code. Pure and client-safe: the mapping editor and the user manual
 * render their function catalogues from this same registry, so they can never
 * silently drift from what the engine actually accepts.
 */

import type { ExprNode } from './ast';

export type SpreadsheetFunctionCategory = 'text' | 'numbers' | 'logic' | 'lists';

export type SpreadsheetFunctionDefinition = {
  name: string;
  category: SpreadsheetFunctionCategory;
  label: string;
  description: string;
  /** Human-readable call shape shown in the editor and the manual. */
  signature: string;
  example: string;
  /** Illustrative result shown in the manual. */
  exampleResult: string;
  minArgs: number;
  maxArgs: number;
};

export const SPREADSHEET_FUNCTIONS: readonly SpreadsheetFunctionDefinition[] = [
  {
    name: 'upper',
    category: 'text',
    label: 'UPPER CASE',
    description: 'Changes text to capital letters.',
    signature: 'upper(value)',
    example: 'upper(item.sku)',
    exampleResult: 'TS-02',
    minArgs: 1,
    maxArgs: 1,
  },
  {
    name: 'lower',
    category: 'text',
    label: 'lower case',
    description: 'Changes text to small letters.',
    signature: 'lower(value)',
    example: 'lower(customer.name)',
    exampleResult: 'rahim uddin',
    minArgs: 1,
    maxArgs: 1,
  },
  {
    name: 'trim',
    category: 'text',
    label: 'Trim spaces',
    description: 'Removes spaces from the start and the end of text.',
    signature: 'trim(value)',
    example: 'trim(customer.name)',
    exampleResult: 'Rahim Uddin',
    minArgs: 1,
    maxArgs: 1,
  },
  {
    name: 'default',
    category: 'logic',
    label: 'Default value',
    description: 'Uses the first value; when it is empty or missing, uses the second.',
    signature: 'default(value, fallback)',
    example: 'default(item.variant, "No variant")',
    exampleResult: 'No variant',
    minArgs: 2,
    maxArgs: 2,
  },
  {
    name: 'concat',
    category: 'text',
    label: 'Join text',
    description: 'Joins two or more values into one text, with empty values skipped.',
    signature: 'concat(value1, value2, …)',
    example: 'concat(order.code, " — ", customer.name)',
    exampleResult: 'ORD-1042 — Rahim Uddin',
    minArgs: 1,
    maxArgs: 10,
  },
  {
    name: 'join',
    category: 'lists',
    label: 'Join lines',
    description: 'Joins several values with a separator (default: a line break).',
    signature: 'join(value1, value2, …, separator)',
    example: 'join(item.sku, item.variant, ", ")',
    exampleResult: 'TS-02, Black / Large',
    minArgs: 1,
    maxArgs: 11,
  },
  {
    name: 'add',
    category: 'numbers',
    label: 'Add (+)',
    description: 'Adds numbers together.',
    signature: 'add(value1, value2, …)',
    example: 'add(item.quantity, 1)',
    exampleResult: '3',
    minArgs: 2,
    maxArgs: 20,
  },
  {
    name: 'subtract',
    category: 'numbers',
    label: 'Subtract (−)',
    description: 'Subtracts the second and further numbers from the first.',
    signature: 'subtract(value1, value2)',
    example: 'subtract(financial.collectable, financial.collected)',
    exampleResult: '0.00',
    minArgs: 2,
    maxArgs: 2,
  },
  {
    name: 'multiply',
    category: 'numbers',
    label: 'Multiply (×)',
    description: 'Multiplies numbers together.',
    signature: 'multiply(value1, value2, …)',
    example: 'multiply(item.unitPrice, item.quantity)',
    exampleResult: '3000.00',
    minArgs: 2,
    maxArgs: 20,
  },
  {
    name: 'divide',
    category: 'numbers',
    label: 'Divide (÷)',
    description: 'Divides the first number by the second. Dividing by zero gives an empty cell.',
    signature: 'divide(value1, value2)',
    example: 'divide(financial.collectable, items.count)',
    exampleResult: '955.00',
    minArgs: 2,
    maxArgs: 2,
  },
  {
    name: 'round',
    category: 'numbers',
    label: 'Round',
    description: 'Rounds a number to the given decimal places (default 2).',
    signature: 'round(value, places?)',
    example: 'round(item.unitPrice, 0)',
    exampleResult: '1500',
    minArgs: 1,
    maxArgs: 2,
  },
  {
    name: 'number',
    category: 'numbers',
    label: 'To number',
    description: 'Converts text like "12" into a number so it can be used in calculations. Empty or non-numeric text becomes an empty value.',
    signature: 'number(value)',
    example: 'number(item.quantity)',
    exampleResult: '2',
    minArgs: 1,
    maxArgs: 1,
  },
  {
    name: 'formatNumber',
    category: 'numbers',
    label: 'Format number',
    description: 'Shows a number with a fixed number of decimal places (default 2).',
    signature: 'formatNumber(value, places?)',
    example: 'formatNumber(multiply(item.unitPrice, item.quantity), 2)',
    exampleResult: '3000.00',
    minArgs: 1,
    maxArgs: 2,
  },
  {
    name: 'formatDate',
    category: 'text',
    label: 'Format date',
    description: 'Shows a date/time value as text (already-formatted dates pass through unchanged).',
    signature: 'formatDate(value)',
    example: 'formatDate(order.date)',
    exampleResult: '30 Dec 2026',
    minArgs: 1,
    maxArgs: 1,
  },
  {
    name: 'equals',
    category: 'logic',
    label: 'Is equal',
    description: 'True when both values are the same.',
    signature: 'equals(value1, value2)',
    example: 'equals(order.status, "Cancelled")',
    exampleResult: 'FALSE',
    minArgs: 2,
    maxArgs: 2,
  },
  {
    name: 'greaterThan',
    category: 'logic',
    label: 'Greater than',
    description: 'True when the first number is greater than the second.',
    signature: 'greaterThan(value1, value2)',
    example: 'greaterThan(item.quantity, 1)',
    exampleResult: 'TRUE',
    minArgs: 2,
    maxArgs: 2,
  },
  {
    name: 'lessThan',
    category: 'logic',
    label: 'Less than',
    description: 'True when the first number is less than the second.',
    signature: 'lessThan(value1, value2)',
    example: 'lessThan(financial.outstanding, 1)',
    exampleResult: 'TRUE',
    minArgs: 2,
    maxArgs: 2,
  },
];

const BY_NAME = new Map(SPREADSHEET_FUNCTIONS.map((fn) => [fn.name, fn]));

export function getSpreadsheetFunction(name: string): SpreadsheetFunctionDefinition | undefined {
  return BY_NAME.get(name);
}

export function isKnownSpreadsheetFunction(name: string): boolean {
  return BY_NAME.has(name);
}

export const SPREADSHEET_FUNCTION_CATEGORIES: SpreadsheetFunctionCategory[] = [
  ...new Set(SPREADSHEET_FUNCTIONS.map((fn) => fn.category)),
];

// ---------------------------------------------------------------------------
// Pure implementations. Every function is total: it never throws on ordinary
// user data — invalid input yields null (an empty cell), documented.
// ---------------------------------------------------------------------------

const isNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

/** Strict number coercion: numbers pass; nothing else converts implicitly. */
function asNumber(value: unknown): number | null {
  if (isNumber(value)) return value;
  return null;
}

function asText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return Number.isInteger(value) ? String(value) : String(value);
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  return '';
}

function isEmpty(value: unknown): boolean {
  return value === null || value === undefined || value === '' || (Array.isArray(value) && value.length === 0);
}

export type FunctionArgs = readonly ExprNode[];

/** The value space of the engine — no other runtime types exist. */
export type SpreadsheetValue = string | number | boolean | null;

/**
 * Evaluates one registered function over already-evaluated argument values.
 * `evaluateArgs` is supplied by the evaluator so nested nodes recurse through
 * the same budget accounting.
 */
export function evaluateSpreadsheetFunction(
  name: string,
  args: readonly unknown[],
): { ok: true; value: SpreadsheetValue } | { ok: false; message: string } {
  switch (name) {
    case 'upper': {
      const [value] = args;
      return { ok: true, value: asText(value).toUpperCase() };
    }
    case 'lower': {
      const [value] = args;
      return { ok: true, value: asText(value).toLowerCase() };
    }
    case 'trim': {
      const [value] = args;
      return { ok: true, value: asText(value).trim() };
    }
    case 'default': {
      const [value, fallback] = args;
      return { ok: true, value: (isEmpty(value) ? fallback ?? null : value) as string | number | boolean | null };
    }
    case 'concat': {
      const parts = args.filter((a) => !isEmpty(a)).map((a) => asText(a));
      return { ok: true, value: parts.join('') };
    }
    case 'join': {
      // Last argument, when there are several and it is a plain short string,
      // is the separator; everything else is joined.
      if (args.length === 0) return { ok: true, value: '' };
      const last = args[args.length - 1];
      const separator = args.length >= 2 && typeof last === 'string' ? last : '\n';
      const values = (separator === '\n' ? args : args.slice(0, -1)).filter((a) => !isEmpty(a)).map((a) => asText(a));
      return { ok: true, value: values.join(separator) };
    }
    case 'add': {
      const numbers = args.map(asNumber);
      if (numbers.some((n) => n === null)) return { ok: true, value: null };
      return { ok: true, value: (numbers as number[]).reduce((sum, n) => sum + n, 0) };
    }
    case 'subtract': {
      const [first, second] = args.map(asNumber);
      if (first === null || second === null) return { ok: true, value: null };
      return { ok: true, value: first - second };
    }
    case 'multiply': {
      const numbers = args.map(asNumber);
      if (numbers.some((n) => n === null)) return { ok: true, value: null };
      return { ok: true, value: (numbers as number[]).reduce((product, n) => product * n, 1) };
    }
    case 'divide': {
      const [first, second] = args.map(asNumber);
      if (first === null || second === null || second === 0) return { ok: true, value: null };
      return { ok: true, value: first / second };
    }
    case 'round': {
      const [value, places] = args;
      const n = asNumber(value);
      if (n === null) return { ok: true, value: null };
      const p = places === undefined ? 2 : asNumber(places);
      if (p === null || p < 0 || p > 10) return { ok: true, value: null };
      const factor = 10 ** p;
      return { ok: true, value: Math.round((n + Number.EPSILON) * factor) / factor };
    }
    case 'number': {
      const [value] = args;
      if (isNumber(value)) return { ok: true, value };
      if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) {
        return { ok: true, value: Number(value) };
      }
      if (typeof value === 'boolean') return { ok: true, value: value ? 1 : 0 };
      return { ok: true, value: null };
    }
    case 'formatNumber': {
      const [value, places] = args;
      const n = asNumber(value);
      if (n === null) return { ok: true, value: '' };
      const p = places === undefined ? 2 : asNumber(places);
      if (p === null || p < 0 || p > 10) return { ok: true, value: '' };
      return { ok: true, value: n.toFixed(p) };
    }
    case 'formatDate': {
      const [value] = args;
      // Dates arrive from module adapters already formatted as text; the
      // function exists so users can apply it explicitly and so non-date
      // values pass through unchanged rather than crashing.
      if (value === null || value === undefined) return { ok: true, value: '' };
      return { ok: true, value: asText(value) };
    }
    case 'equals': {
      const [first, second] = args;
      if (isEmpty(first) && isEmpty(second)) return { ok: true, value: true };
      return { ok: true, value: first === second };
    }
    case 'greaterThan': {
      const [first, second] = args.map(asNumber);
      if (first === null || second === null) return { ok: true, value: null };
      return { ok: true, value: first > second };
    }
    case 'lessThan': {
      const [first, second] = args.map(asNumber);
      if (first === null || second === null) return { ok: true, value: null };
      return { ok: true, value: first < second };
    }
    default:
      return { ok: false, message: `"${name}" is not a known function.` };
  }
}
