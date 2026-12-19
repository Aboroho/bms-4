/**
 * Compatibility shim for the returns module split.
 *
 * All use cases moved into application/, infrastructure/ and domain/; this
 * file re-exports them so existing importers keep working until they are
 * rerouted to the feature's approved public interfaces (shared/server).
 * Remove once nothing imports this path any more.
 */
export * from './application/commands/process-return';
export * from './application/workflows/create-exchange';
export * from './application/commands/exchange-lifecycle';
export * from './application/queries/return-context';
