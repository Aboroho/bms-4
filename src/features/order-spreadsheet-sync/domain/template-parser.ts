import { isKnownSpreadsheetField } from './field-registry';

/**
 * Deterministic `{{path}}` template parser. Only well-formed field tokens
 * and literal text are accepted — there is no expression, loop, or property
 * access syntax to evaluate, ever.
 */

export type TemplateSegment =
  | { type: 'text'; value: string }
  | { type: 'field'; path: string };

export type TemplateParseResult =
  | { ok: true; segments: TemplateSegment[] }
  | { ok: false; errors: string[] };

const MAX_TEMPLATE_LENGTH = 4000;
const FIELD_PATH_PATTERN = /^[a-z][a-zA-Z0-9]*(\.[a-z][a-zA-Z0-9]*)+$/;

export function templateFieldToken(path: string): string {
  return `{{${path}}}`;
}

export function parseTemplate(template: string): TemplateParseResult {
  if (typeof template !== 'string') return { ok: false, errors: ['Template must be text.'] };
  if (template.length > MAX_TEMPLATE_LENGTH) {
    return { ok: false, errors: [`Template is too long (maximum ${MAX_TEMPLATE_LENGTH} characters).`] };
  }
  const segments: TemplateSegment[] = [];
  const errors: string[] = [];
  let cursor = 0;
  while (cursor < template.length) {
    const open = template.indexOf('{{', cursor);
    const strayClose = template.indexOf('}}', cursor);
    if (strayClose !== -1 && (open === -1 || strayClose < open)) {
      errors.push('Template contains "}}" without a matching "{{".');
      break;
    }
    if (open === -1) {
      const tail = template.slice(cursor);
      if (tail) segments.push({ type: 'text', value: tail });
      break;
    }
    if (open > cursor) segments.push({ type: 'text', value: template.slice(cursor, open) });
    const close = template.indexOf('}}', open + 2);
    if (close === -1) {
      errors.push('Template contains "{{" without a closing "}}".');
      break;
    }
    const rawToken = template.slice(open + 2, close);
    if (rawToken.includes('{{')) {
      errors.push('Template tokens cannot be nested.');
      break;
    }
    const path = rawToken.trim();
    if (!path) {
      errors.push('Template contains an empty field token "{{}}".');
    } else if (!FIELD_PATH_PATTERN.test(path)) {
      errors.push(`"${path}" is not a valid field path. Use a path like {{order.code}}.`);
    } else {
      segments.push({ type: 'field', path });
    }
    cursor = close + 2;
  }
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, segments };
}

/** Parse + registry validation. Returns human-readable errors (empty = valid). */
export function validateTemplate(template: string): string[] {
  const parsed = parseTemplate(template);
  if (!parsed.ok) return parsed.errors;
  const errors: string[] = [];
  for (const segment of parsed.segments) {
    if (segment.type === 'field' && !isKnownSpreadsheetField(segment.path)) {
      errors.push(`Unknown field "${segment.path}". Pick a field from the BMS field library.`);
    }
  }
  return errors;
}

/** Field paths referenced by a (previously validated) template, in order. */
export function templateFieldPaths(template: string): string[] {
  const parsed = parseTemplate(template);
  if (!parsed.ok) return [];
  return parsed.segments.filter((s) => s.type === 'field').map((s) => s.path);
}

/**
 * True when the template is exactly one field token (surrounding whitespace
 * inside/outside the braces is tolerated) — the matching-column requirement.
 */
export function singleFieldPath(template: string): string | null {
  const parsed = parseTemplate(template.trim());
  if (!parsed.ok) return null;
  const meaningful = parsed.segments.filter((s) => !(s.type === 'text' && s.value.trim() === ''));
  if (meaningful.length !== 1) return null;
  const only = meaningful[0]!;
  return only.type === 'field' ? only.path : null;
}
