/**
 * Tokenizer for expressions inside `{{ }}` actions. Pure and client-safe.
 *
 * Tokens carry `spaceBefore` so the parser can distinguish the documented
 * call sugar `{{upper item.sku}}` (function name followed by operands) from
 * a single path `{{item.sku}}` — whitespace is otherwise insignificant.
 */

export type TokenKind =
  | 'number'
  | 'string'
  | 'path'
  | 'identifier'
  | 'operator'
  | 'lparen'
  | 'rparen'
  | 'comma';

export type Token = {
  kind: TokenKind;
  /** Raw text (for numbers/paths/identifiers/operators); decoded for strings. */
  text: string;
  spaceBefore: boolean;
  /** Character offset of the token start inside the expression. */
  offset: number;
};

export type TokenizeError = { message: string; offset: number };

export function tokenizeExpression(input: string): { ok: true; tokens: Token[] } | { ok: false; error: TokenizeError } {
  const tokens: Token[] = [];
  let index = 0;
  let spaceBefore = false;
  const isDigit = (ch: string) => ch >= '0' && ch <= '9';
  const isIdentStart = (ch: string) => /[A-Za-z_]/.test(ch);
  const isIdentPart = (ch: string) => /[A-Za-z0-9_]/.test(ch);

  while (index < input.length) {
    const ch = input[index]!;
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      spaceBefore = true;
      index += 1;
      continue;
    }
    const offset = index;
    if (isDigit(ch) || (ch === '.' && isDigit(input[index + 1] ?? ''))) {
      let end = index;
      let dots = 0;
      while (end < input.length && (isDigit(input[end]!) || input[end] === '.')) {
        if (input[end] === '.') dots += 1;
        end += 1;
      }
      const text = input.slice(index, end);
      if (dots > 1) return { ok: false, error: { message: `Invalid number "${text}".`, offset } };
      tokens.push({ kind: 'number', text, spaceBefore, offset });
      index = end;
      spaceBefore = false;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      let end = index + 1;
      let decoded = '';
      let closed = false;
      while (end < input.length) {
        const current = input[end]!;
        if (current === '\\' && end + 1 < input.length) {
          const next = input[end + 1]!;
          decoded += next === 'n' ? '\n' : next === 't' ? '\t' : next === '\\' ? '\\' : next === quote ? quote : next;
          end += 2;
          continue;
        }
        if (current === quote) {
          closed = true;
          end += 1;
          break;
        }
        decoded += current;
        end += 1;
      }
      if (!closed) return { ok: false, error: { message: 'A quoted string is missing its closing quote.', offset } };
      tokens.push({ kind: 'string', text: decoded, spaceBefore, offset });
      index = end;
      spaceBefore = false;
      continue;
    }
    if (isIdentStart(ch)) {
      let end = index;
      while (end < input.length && (isIdentPart(input[end]!) || input[end] === '.')) end += 1;
      // Trailing dot is a path typo, not a path.
      const text = input.slice(index, end).replace(/\.$/, '');
      if (text.includes('..')) {
        return { ok: false, error: { message: `"${input.slice(index, end)}" is not a valid path or name.`, offset } };
      }
      tokens.push({ kind: text.includes('.') ? 'path' : 'identifier', text, spaceBefore, offset });
      index = end;
      spaceBefore = false;
      continue;
    }
    const three = input.slice(index, index + 3);
    const two = input.slice(index, index + 2);
    if (three === '===' ) {
      return { ok: false, error: { message: 'Use "==" for equality (not "===").', offset } };
    }
    if (two === '==' || two === '!=' || two === '>=' || two === '<=' || two === '&&' || two === '||') {
      tokens.push({ kind: 'operator', text: two, spaceBefore, offset });
      index += 2;
      spaceBefore = false;
      continue;
    }
    if (ch === '>' || ch === '<' || ch === '+' || ch === '-' || ch === '*' || ch === '/' || ch === '%' || ch === '!') {
      tokens.push({ kind: 'operator', text: ch, spaceBefore, offset });
      index += 1;
      spaceBefore = false;
      continue;
    }
    if (ch === '(') {
      tokens.push({ kind: 'lparen', text: ch, spaceBefore, offset });
      index += 1;
      spaceBefore = false;
      continue;
    }
    if (ch === ')') {
      tokens.push({ kind: 'rparen', text: ch, spaceBefore, offset });
      index += 1;
      spaceBefore = false;
      continue;
    }
    if (ch === ',') {
      tokens.push({ kind: 'comma', text: ch, spaceBefore, offset });
      index += 1;
      spaceBefore = false;
      continue;
    }
    return {
      ok: false,
      error: { message: `"${ch}" is not allowed in an expression. Quote text like "Hello" to use it as a literal.`, offset },
    };
  }
  return { ok: true, tokens };
}
