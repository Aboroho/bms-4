/**
 * Parser for whole cell templates: literal text interleaved with `{{ }}`
 * actions and `{{#each}} / {{#if}} / {{#repeat}} / {{/...}}` blocks.
 *
 * Produces a `BodyNode[]` AST or precise errors with the offending position.
 * Pure and client-safe; the mapping editor validates drafts with this exact
 * parser, so what the user sees is what the engine runs.
 */

import { MAX_EACH_NESTING, MAX_REPEAT_NESTING, MAX_TEMPLATE_LENGTH } from '../limits';
import type { BodyNode, ExprNode } from './ast';
import { parseExpression } from './parser';

export type TemplateParseIssue = { message: string; position: number };

export type TemplateParseResult =
  | { ok: true; body: BodyNode[] }
  | { ok: false; issues: TemplateParseIssue[] };

const BLOCK_OPEN = /^\s*#\s*(each|if|repeat)\b(.*)$/;
const BLOCK_CLOSE = /^\s*\/\s*(each|if|repeat)\s*$/;
const ELSE_CLAUSE = /^\s*else\s*$/;
const EACH_CLAUSE = /^\s*#\s*each\s+([a-zA-Z][a-zA-Z0-9_.]*)\s+as\s+([a-zA-Z][a-zA-Z0-9_]*)\s*$/;
const REPEAT_CLAUSE =
  /^\s*#\s*repeat\s+([a-zA-Z][a-zA-Z0-9_.]*)\s+as\s+([a-zA-Z][a-zA-Z0-9_]*)(?:\s+separator\s*=\s*(?:"([^"]*)"|'([^']*)'))?\s*$/;

type ParseState = {
  issues: TemplateParseIssue[];
  eachDepth: number;
  repeatDepth: number;
};

function parseBody(source: string, start: number, end: number, state: ParseState): { nodes: BodyNode[]; cursor: number } {
  const nodes: BodyNode[] = [];
  let cursor = start;
  let textStart = cursor;

  const flushText = (upTo: number) => {
    if (upTo > textStart) nodes.push({ kind: 'text', value: source.slice(textStart, upTo) });
  };

  while (cursor < end) {
    const open = source.indexOf('{{', cursor);
    if (open === -1 || open >= end) break;
    const close = source.indexOf('}}', open + 2);
    if (close === -1 || close >= end) {
      state.issues.push({ message: 'A "{{" is missing its closing "}}".', position: open });
      return { nodes, cursor: end };
    }
    const inner = source.slice(open + 2, close);
    if (inner.includes('{{')) {
      state.issues.push({ message: 'Template actions cannot be nested inside each other — close the previous "{{" first.', position: open });
      return { nodes, cursor: end };
    }

    // Block open?
    const clause = inner.trim();
    const openMatch = BLOCK_OPEN.exec(clause);
    if (openMatch) {
      const blockKind = openMatch[1]!;
      const rest = openMatch[2] ?? '';
      flushText(open);
      if (blockKind === 'each') {
        if (state.eachDepth >= MAX_EACH_NESTING) {
          state.issues.push({ message: 'Lists can be nested at most ' + MAX_EACH_NESTING + ' levels deep.', position: open });
          return { nodes, cursor: end };
        }
        const eachMatch = EACH_CLAUSE.exec(inner);
        if (!eachMatch) {
          state.issues.push({ message: 'Use {{#each order.items as item}} … {{/each}} — a list name, then "as", then a name for one entry.', position: open });
          return { nodes, cursor: end };
        }
        state.eachDepth += 1;
        const block = findBlockEnd(source, close + 2, end, state, 'each', open);
        state.eachDepth -= 1;
        if (block === null) return { nodes, cursor: end };
        const body = parseBody(source, close + 2, block.bodyEnd, state);
        nodes.push({
          kind: 'each',
          collectionPath: eachMatch[1]!,
          alias: eachMatch[2]!,
          body: body.nodes,
        });
        cursor = block.end;
        textStart = cursor;
        continue;
      }
      if (blockKind === 'repeat') {
        if (state.repeatDepth >= MAX_REPEAT_NESTING) {
          state.issues.push({ message: 'Repeat blocks cannot be nested inside another repeat block.', position: open });
          return { nodes, cursor: end };
        }
        const repeatMatch = REPEAT_CLAUSE.exec(inner);
        if (!repeatMatch) {
          state.issues.push({
            message: 'Use {{#repeat item.quantity as unit separator=" "}} … {{/repeat}} — a quantity, then "as", then a name.',
            position: open,
          });
          return { nodes, cursor: end };
        }
        const separator = repeatMatch[3] ?? repeatMatch[4] ?? '';
        const countExpr = parseExpression(repeatMatch[1]!);
        if (!countExpr.ok) {
          state.issues.push({
            message: `The repeat count "${repeatMatch[1]}" is not valid: ${countExpr.error.message}`,
            position: open,
          });
          return { nodes, cursor: end };
        }
        state.repeatDepth += 1;
        const block = findBlockEnd(source, close + 2, end, state, 'repeat', open);
        state.repeatDepth -= 1;
        if (block === null) return { nodes, cursor: end };
        const body = parseBody(source, close + 2, block.bodyEnd, state);
        nodes.push({
          kind: 'repeat',
          countExpr: countExpr.expr,
          alias: repeatMatch[2]!,
          separator,
          body: body.nodes,
        });
        cursor = block.end;
        textStart = cursor;
        continue;
      }
      // #if
      const conditionSource = rest.trim();
      if (!conditionSource) {
        state.issues.push({ message: '{{#if}} needs a condition, e.g. {{#if item.variant}}.', position: open });
        return { nodes, cursor: end };
      }
      const condition = parseExpression(conditionSource);
      if (!condition.ok) {
        state.issues.push({
          message: `The condition "${conditionSource}" is not valid: ${condition.error.message}`,
          position: open,
        });
        return { nodes, cursor: end };
      }
      // Body until {{else}} or {{/if}}.
      const split = findElseOrEnd(source, close + 2, end, state, open);
      if (split === null) return { nodes, cursor: end };
      const body = parseBody(source, close + 2, split.thenBodyEnd, state);
      let elseBody: BodyNode[] = [];
      if (split.elseBodyStart !== null) {
        elseBody = parseBody(source, split.elseBodyStart, split.ifBodyEnd, state).nodes;
      }
      nodes.push({ kind: 'if', condition: condition.expr, body: body.nodes, elseBody });
      cursor = split.end;
      textStart = cursor;
      continue;
    }

    if (BLOCK_CLOSE.test(clause) || ELSE_CLAUSE.test(clause)) {
      // A closer without an opener at this level: the enclosing parse loop
      // (findBlockEnd/findElseOrEnd) consumes its own; reaching here means a
      // stray closer.
      state.issues.push({ message: `"${clause}" closes a block that was never opened.`, position: open });
      return { nodes, cursor: end };
    }

    // Value action: `{{ expr }}`.
    flushText(open);
    const expressionSource = inner.trim();
    if (expressionSource === '') {
      state.issues.push({ message: 'An empty action "{{}}" has no meaning. Remove it or choose a field.', position: open });
      return { nodes, cursor: end };
    }
    const expr = parseExpression(expressionSource);
    if (!expr.ok) {
      state.issues.push({ message: `The expression "${expressionSource}" is not valid: ${expr.error.message}`, position: open });
      return { nodes, cursor: end };
    }
    nodes.push({ kind: 'value', expr: expr.expr as ExprNode });
    cursor = close + 2;
    textStart = cursor;
  }
  flushText(end);
  return { nodes, cursor: end };
}

/**
 * Locates this block's closing `{{/each}}` / `{{/repeat}}` tag, respecting
 * nesting of the same block kind. Returns the body end (the index of the
 * closing tag's `{{`) and the index just past the closing tag. Returns null
 * after pushing an issue when the block is never closed.
 */
function findBlockEnd(
  source: string,
  from: number,
  end: number,
  state: ParseState,
  kind: 'each' | 'repeat',
  openPosition: number,
): { bodyEnd: number; end: number } | null {
  let cursor = from;
  let depth = 1;
  while (cursor < end) {
    const open = source.indexOf('{{', cursor);
    if (open === -1 || open >= end) break;
    const close = source.indexOf('}}', open + 2);
    if (close === -1 || close >= end) break;
    const clause = source.slice(open + 2, close).trim();
    if (clause.startsWith('#') && clause.slice(1).trim().startsWith(kind)) depth += 1;
    if (clause === `/${kind}` || clause === `/ ${kind}`) {
      depth -= 1;
      if (depth === 0) return { bodyEnd: open, end: close + 2 };
    }
    cursor = close + 2;
  }
  state.issues.push({ message: `The {{#${kind}}} opened here is never closed with {{/${kind}}}.`, position: openPosition });
  return null;
}

/**
 * Locates the branches of an {{#if}} block. Returns the then-body end (start
 * of `{{else}}` or `{{/if}}`), the else-body start (just past `{{else}}`,
 * when present), the else-body end (start of `{{/if}}`), and the index just
 * past `{{/if}}`.
 */
function findElseOrEnd(
  source: string,
  from: number,
  end: number,
  state: ParseState,
  openPosition: number,
): { thenBodyEnd: number; elseBodyStart: number | null; ifBodyEnd: number; end: number } | null {
  let cursor = from;
  let ifDepth = 1;
  while (cursor < end) {
    const open = source.indexOf('{{', cursor);
    if (open === -1 || open >= end) break;
    const close = source.indexOf('}}', open + 2);
    if (close === -1 || close >= end) break;
    const clause = source.slice(open + 2, close).trim();
    if (clause.startsWith('#') && clause.slice(1).trim().startsWith('if')) {
      ifDepth += 1;
    } else if (clause.startsWith('/if') && ifDepth === 1) {
      return { thenBodyEnd: open, elseBodyStart: null, ifBodyEnd: open, end: close + 2 };
    } else if (ELSE_CLAUSE.test(clause) && ifDepth === 1) {
      const ifTag = findIfEnd(source, close + 2, end, state, openPosition);
      if (ifTag === null) return null;
      return { thenBodyEnd: open, elseBodyStart: close + 2, ifBodyEnd: ifTag.bodyEnd, end: ifTag.end };
    }
    cursor = close + 2;
  }
  state.issues.push({ message: 'The {{#if}} opened here is never closed with {{/if}}.', position: openPosition });
  return null;
}

function findIfEnd(
  source: string,
  from: number,
  end: number,
  state: ParseState,
  openPosition: number,
): { bodyEnd: number; end: number } | null {
  let cursor = from;
  let depth = 0;
  while (cursor < end) {
    const open = source.indexOf('{{', cursor);
    if (open === -1 || open >= end) break;
    const close = source.indexOf('}}', open + 2);
    if (close === -1 || close >= end) break;
    const clause = source.slice(open + 2, close).trim();
    if (clause.startsWith('#') && clause.slice(1).trim().startsWith('if')) depth += 1;
    if (clause.startsWith('/if')) {
      if (depth === 0) return { bodyEnd: open, end: close + 2 };
      depth -= 1;
    }
    cursor = close + 2;
  }
  state.issues.push({ message: 'The {{#if}} opened here is never closed with {{/if}}.', position: openPosition });
  return null;
}

export function parseCellTemplate(source: string): TemplateParseResult {
  if (typeof source !== 'string') return { ok: false, issues: [{ message: 'A mapping must be text.', position: 0 }] };
  if (source.length > MAX_TEMPLATE_LENGTH) {
    return { ok: false, issues: [{ message: `The mapping is too long (maximum ${MAX_TEMPLATE_LENGTH} characters).`, position: 0 }] };
  }
  const state: ParseState = { issues: [], eachDepth: 0, repeatDepth: 0 };
  const parsed = parseBody(source, 0, source.length, state);
  if (state.issues.length > 0) return { ok: false, issues: state.issues };
  return { ok: true, body: parsed.nodes };
}
