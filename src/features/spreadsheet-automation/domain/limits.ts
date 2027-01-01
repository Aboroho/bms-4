/**
 * Execution-safety limits for the spreadsheet automation engine.
 *
 * Every bound here exists so a malformed or extreme configuration can never
 * consume unbounded CPU or memory — neither in a preview request nor in the
 * background synchronization worker. They are enforced by the parser (syntax
 * size/depth), the evaluator (work budget, repetition counts), the row
 * generator (rows per source record), and the configuration validator.
 * Pure and client-safe: the editor surfaces the same numbers the engine
 * enforces.
 */

/** Longest single cell template (characters). */
export const MAX_TEMPLATE_LENGTH = 4000;

/** Longest single expression inside one action (characters). */
export const MAX_EXPRESSION_LENGTH = 600;

/** Maximum AST depth of one expression (parentheses/function nesting). */
export const MAX_EXPRESSION_DEPTH = 20;

/** Maximum nesting of `{{#each}}` blocks inside one cell template. */
export const MAX_EACH_NESTING = 2;

/** Maximum nesting of `{{#repeat}}` blocks inside one cell template. */
export const MAX_REPEAT_NESTING = 1;

/** Upper bound one `{{#repeat}}` may evaluate to. */
export const MAX_REPEAT_COUNT = 500;

/** Maximum number of row templates on one worksheet. */
export const MAX_ROW_TEMPLATES = 10;

/** Maximum rows one collection item may generate on one worksheet. */
export const MAX_ROWS_PER_ITEM = 200;

/** Maximum generated rows for one source record on one worksheet. */
export const MAX_GENERATED_ROWS_PER_RECORD = 500;

/**
 * Evaluation work budget per rendered cell (AST node visits + loop
 * iterations). A template that exceeds it fails with a budget error instead
 * of hanging the preview or the worker.
 */
export const MAX_RENDER_STEPS = 20_000;

/** Maximum generated rows across one whole synchronization operation. */
export const MAX_GENERATED_ROWS_PER_OPERATION = 5_000;
