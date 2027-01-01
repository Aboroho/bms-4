/**
 * Parser for the spreadsheet automation expression language. Pure and
 * client-safe: it turns the token stream of one `{{ }}` action into an AST
 * (see ./ast) or a precise, human-readable error with position. There is no
 * fallback path that evaluates strings as code — the AST is the only input
 * the evaluator accepts.
 */

import { MAX_EXPRESSION_DEPTH, MAX_EXPRESSION_LENGTH } from '../limits';
import type { BinaryOperator, ExprNode } from './ast';
import { tokenizeExpression, type Token } from './tokenizer';

export type ParseError = { message: string; offset: number };

const BINARY_PRECEDENCE: Record<string, { precedence: number; op: BinaryOperator }> = {
  '||': { precedence: 1, op: '||' },
  '&&': { precedence: 2, op: '&&' },
  '==': { precedence: 3, op: '==' },
  '!=': { precedence: 3, op: '!=' },
  '>': { precedence: 4, op: '>' },
  '>=': { precedence: 4, op: '>=' },
  '<': { precedence: 4, op: '<' },
  '<=': { precedence: 4, op: '<=' },
  '+': { precedence: 5, op: '+' },
  '-': { precedence: 5, op: '-' },
  '*': { precedence: 6, op: '*' },
  '/': { precedence: 6, op: '/' },
  '%': { precedence: 6, op: '%' },
};

const RESERVED_WORDS = new Set(['true', 'false', 'null']);

class Parser {
  private tokens: Token[];
  private position = 0;
  private depth = 0;

  constructor(
    private readonly source: string,
    private readonly onDepth: () => void,
  ) {
    this.tokens = [];
  }

  private peek(): Token | null {
    return this.tokens[this.position] ?? null;
  }

  private next(): Token | null {
    const token = this.tokens[this.position];
    this.position += 1;
    return token ?? null;
  }

  private error(message: string, offset?: number): ParseError {
    return { message, offset: offset ?? this.peek()?.offset ?? this.source.length };
  }

  parse(tokens: Token[]): { ok: true; expr: ExprNode } | { ok: false; error: ParseError } {
    this.tokens = tokens;
    if (tokens.length === 0) return { ok: false, error: this.error('The expression is empty.') };
    const expr = this.parseOr();
    if ('error' in expr) return expr;
    const trailing = this.peek();
    if (trailing) {
      return { ok: false, error: this.error(`Unexpected "${describe(trailing)}" after the expression.`) };
    }
    return { ok: true, expr: expr.expr };
  }

  private parseOr(): { ok: true; expr: ExprNode } | { ok: false; error: ParseError } {
    let left = this.parseAnd();
    if ('error' in left) return left;
    for (;;) {
      const token = this.peek();
      if (!token || token.kind !== 'operator' || token.text !== '||') break;
      this.next();
      const right = this.parseAnd();
      if ('error' in right) return right;
      left = { ok: true, expr: { kind: 'binary', op: '||', left: left.expr, right: right.expr } };
    }
    return left;
  }

  private parseAnd(): { ok: true; expr: ExprNode } | { ok: false; error: ParseError } {
    let left = this.parseEquality();
    if ('error' in left) return left;
    for (;;) {
      const token = this.peek();
      if (!token || token.kind !== 'operator' || token.text !== '&&') break;
      this.next();
      const right = this.parseEquality();
      if ('error' in right) return right;
      left = { ok: true, expr: { kind: 'binary', op: '&&', left: left.expr, right: right.expr } };
    }
    return left;
  }

  private parseEquality(): { ok: true; expr: ExprNode } | { ok: false; error: ParseError } {
    let left = this.parseComparison();
    if ('error' in left) return left;
    for (;;) {
      const token = this.peek();
      if (!token || token.kind !== 'operator' || !(token.text === '==' || token.text === '!=')) break;
      const op = BINARY_PRECEDENCE[token.text]!.op;
      this.next();
      const right = this.parseComparison();
      if ('error' in right) return right;
      left = { ok: true, expr: { kind: 'binary', op, left: left.expr, right: right.expr } };
    }
    return left;
  }

  private parseComparison(): { ok: true; expr: ExprNode } | { ok: false; error: ParseError } {
    let left = this.parseAdditive();
    if ('error' in left) return left;
    for (;;) {
      const token = this.peek();
      if (!token || token.kind !== 'operator' || !['>', '>=', '<', '<='].includes(token.text)) break;
      const op = BINARY_PRECEDENCE[token.text]!.op;
      this.next();
      const right = this.parseAdditive();
      if ('error' in right) return right;
      left = { ok: true, expr: { kind: 'binary', op, left: left.expr, right: right.expr } };
    }
    return left;
  }

  private parseAdditive(): { ok: true; expr: ExprNode } | { ok: false; error: ParseError } {
    let left = this.parseMultiplicative();
    if ('error' in left) return left;
    for (;;) {
      const token = this.peek();
      if (!token || token.kind !== 'operator' || !['+', '-'].includes(token.text)) break;
      const op = BINARY_PRECEDENCE[token.text]!.op;
      this.next();
      const right = this.parseMultiplicative();
      if ('error' in right) return right;
      left = { ok: true, expr: { kind: 'binary', op, left: left.expr, right: right.expr } };
    }
    return left;
  }

  private parseMultiplicative(): { ok: true; expr: ExprNode } | { ok: false; error: ParseError } {
    let left = this.parseUnary();
    if ('error' in left) return left;
    for (;;) {
      const token = this.peek();
      if (!token || token.kind !== 'operator' || !['*', '/', '%'].includes(token.text)) break;
      const op = BINARY_PRECEDENCE[token.text]!.op;
      this.next();
      const right = this.parseUnary();
      if ('error' in right) return right;
      left = { ok: true, expr: { kind: 'binary', op, left: left.expr, right: right.expr } };
    }
    return left;
  }

  private parseUnary(): { ok: true; expr: ExprNode } | { ok: false; error: ParseError } {
    const token = this.peek();
    if (token && token.kind === 'operator' && (token.text === '!' || token.text === '-')) {
      this.next();
      const operand = this.parseUnary();
      if ('error' in operand) return operand;
      return {
        ok: true,
        expr: { kind: 'unary', op: token.text === '!' ? 'not' : 'negate', operand: operand.expr },
      };
    }
    return this.parsePrimary();
  }

  private parsePrimary(): { ok: true; expr: ExprNode } | { ok: false; error: ParseError } {
    const token = this.next();
    if (!token) return { ok: false, error: this.error('The expression ends unexpectedly.') };

    if (token.kind === 'number') {
      const value = Number(token.text);
      if (!Number.isFinite(value)) return { ok: false, error: this.error(`"${token.text}" is not a valid number.`, token.offset) };
      return { ok: true, expr: { kind: 'literal', value } };
    }
    if (token.kind === 'string') {
      return { ok: true, expr: { kind: 'literal', value: token.text } };
    }
    if (token.kind === 'identifier') {
      if (token.text === 'true') return { ok: true, expr: { kind: 'literal', value: true } };
      if (token.text === 'false') return { ok: true, expr: { kind: 'literal', value: false } };
      if (token.text === 'null') return { ok: true, expr: { kind: 'literal', value: null } };
      const next = this.peek();
      if (next && next.kind === 'lparen') {
        return this.parseCall(token);
      }
      // Documented call sugar: `{{upper item.sku}}` — a function name followed
      // by whitespace-separated operands. Each operand is a simple value
      // (path, number, string, boolean, null); compositions use parens.
      if (next && next.spaceBefore && (next.kind === 'path' || next.kind === 'number' || next.kind === 'string' || (next.kind === 'identifier' && RESERVED_WORDS.has(next.text)))) {
        if (!isFunctionNameShape(token.text)) {
          return { ok: false, error: this.error(`"${token.text}" is not a known function.`, token.offset) };
        }
        const args: ExprNode[] = [];
        for (;;) {
          const operand = this.peek();
          if (!operand) break;
          if (operand.kind === 'path' || operand.kind === 'number' || operand.kind === 'string') {
            this.next();
            args.push(this.primaryFromToken(operand));
            continue;
          }
          if (operand.kind === 'identifier' && RESERVED_WORDS.has(operand.text)) {
            this.next();
            args.push({ kind: 'literal', value: operand.text === 'true' ? true : operand.text === 'false' ? false : null });
            continue;
          }
          break;
        }
        if (args.length === 0) return { ok: false, error: this.error(`"${token.text}" needs at least one value.`, token.offset) };
        return { ok: true, expr: { kind: 'call', name: token.text, args } };
      }
      return { ok: true, expr: { kind: 'variable', path: token.text } };
    }
    if (token.kind === 'path') {
      return { ok: true, expr: { kind: 'variable', path: token.text } };
    }
    if (token.kind === 'lparen') {
      this.depth += 1;
      if (this.depth > MAX_EXPRESSION_DEPTH) {
        return { ok: false, error: this.error('The expression is nested too deeply. Simplify it.', token.offset) };
      }
      this.onDepth();
      const inner = this.parseOr();
      if ('error' in inner) return inner;
      const close = this.next();
      this.depth -= 1;
      if (!close || close.kind !== 'rparen') {
        return { ok: false, error: this.error('A ")" is missing to close "(...".') };
      }
      return inner;
    }
    return { ok: false, error: this.error(`Unexpected "${describe(token)}" in the expression.`, token.offset) };
  }

  private primaryFromToken(token: Token): ExprNode {
    if (token.kind === 'number') return { kind: 'literal', value: Number(token.text) };
    if (token.kind === 'string') return { kind: 'literal', value: token.text };
    return { kind: 'variable', path: token.text };
  }

  private parseCall(nameToken: Token): { ok: true; expr: ExprNode } | { ok: false; error: ParseError } {
    if (!isFunctionNameShape(nameToken.text)) {
      return { ok: false, error: this.error(`"${nameToken.text}" is not a known function.`, nameToken.offset) };
    }
    this.next(); // consume '('
    this.depth += 1;
    if (this.depth > MAX_EXPRESSION_DEPTH) {
      return { ok: false, error: this.error('The expression is nested too deeply. Simplify it.', nameToken.offset) };
    }
    this.onDepth();
    const args: ExprNode[] = [];
    const first = this.peek();
    if (first && first.kind === 'rparen') {
      this.next();
      this.depth -= 1;
      return { ok: true, expr: { kind: 'call', name: nameToken.text, args } };
    }
    for (;;) {
      const arg = this.parseOr();
      if ('error' in arg) return arg;
      args.push(arg.expr);
      const token = this.next();
      if (!token) return { ok: false, error: this.error('A ")" is missing to close the function call.') };
      if (token.kind === 'rparen') break;
      if (token.kind !== 'comma') {
        return { ok: false, error: this.error('Function arguments must be separated by commas.', token.offset) };
      }
    }
    this.depth -= 1;
    return { ok: true, expr: { kind: 'call', name: nameToken.text, args } };
  }
}

function isFunctionNameShape(text: string): boolean {
  return /^[a-z][a-zA-Z0-9]*$/.test(text);
}

function describe(token: Token): string {
  if (token.kind === 'string') return `"${token.text}"`;
  return token.text;
}

/**
 * Parses one expression (the content of a `{{ }}` action or a condition or a
 * repeat count). Enforces the length and depth limits.
 */
export function parseExpression(source: string): { ok: true; expr: ExprNode } | { ok: false; error: ParseError } {
  if (source.length > MAX_EXPRESSION_LENGTH) {
    return { ok: false, error: { message: `The expression is too long (maximum ${MAX_EXPRESSION_LENGTH} characters).`, offset: 0 } };
  }
  const tokens = tokenizeExpression(source);
  if (!tokens.ok) return { ok: false, error: tokens.error };
  const parser = new Parser(source, () => undefined);
  return parser.parse(tokens.tokens);
}
