/**
 * AST of the spreadsheet automation expression language.
 *
 * The language is a controlled grammar — never JavaScript. Every node kind
 * listed here is the complete set of things a template can express; there is
 * no node that reaches the host environment, so arbitrary code execution is
 * impossible by construction. Pure and client-safe.
 */

/** A literal operand. */
export type LiteralNode = { kind: 'literal'; value: string | number | boolean | null };

/**
 * A variable reference. `path` is a dotted path validated against the module
 * registry (root fields) or the enclosing loop aliases (`item.sku`,
 * `unit.index`). There is no dynamic property access: only whole, static,
 * registry-checked paths reach the evaluator.
 */
export type VariableNode = { kind: 'variable'; path: string };

/**
 * A call to a registered helper function. `name` must exist in the function
 * registry at parse-validation time; arguments are themselves AST nodes.
 */
export type CallNode = { kind: 'call'; name: string; args: ExprNode[] };

/** Binary operator (`+ - * / % == != > >= < <= && ||`). */
export type BinaryNode = { kind: 'binary'; op: BinaryOperator; left: ExprNode; right: ExprNode };

/** Unary operator (`!`, `-`). */
export type UnaryNode = { kind: 'unary'; op: 'not' | 'negate'; operand: ExprNode };

export type BinaryOperator =
  | '+'
  | '-'
  | '*'
  | '/'
  | '%'
  | '=='
  | '!='
  | '>'
  | '>='
  | '<'
  | '<='
  | '&&'
  | '||';

export type ExprNode = LiteralNode | VariableNode | CallNode | BinaryNode | UnaryNode;

/** One segment of a cell template's top-level body. */
export type BodyNode =
  /** Literal text, copied verbatim (line breaks included). */
  | { kind: 'text'; value: string }
  /** `{{ expr }}` — a value action. */
  | { kind: 'value'; expr: ExprNode }
  /** `{{#each <collection> as <alias>}} body {{/each}}` — collection iteration. */
  | { kind: 'each'; collectionPath: string; alias: string; body: BodyNode[] }
  /** `{{#if <expr>}} body {{else}} elseBody {{/if}}` — condition. */
  | { kind: 'if'; condition: ExprNode; body: BodyNode[]; elseBody: BodyNode[] }
  /**
   * `{{#repeat <countExpr> as <alias> separator="<sep>"}} body {{/repeat}}` —
   * string repetition inside one cell (NOT row generation).
   */
  | { kind: 'repeat'; countExpr: ExprNode; alias: string; separator: string; body: BodyNode[] };

export type CellTemplateAst = { body: BodyNode[] };
