// Feature server barrel — server-only entry point (commands, queries,
// infrastructure). Importing it also registers the built-in approval
// handlers (product content/media) via the handler registry.
import 'server-only';

export * from './application/apply';
export * from './application/create-approval';
export * from './application/decide';
export * from './application/expire';
export * from './application/queries';
export * from './infrastructure/handler-registry';
export * from './schemas/approvals.schema';
