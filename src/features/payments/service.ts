/**
 * Compatibility shim for the payments module split.
 *
 * All use cases moved into application/, infrastructure/ and domain/; this
 * file re-exports them so existing importers keep working until they are
 * rerouted to the feature's approved public interfaces (shared/server).
 * Remove once nothing imports this path any more.
 */
export * from './application/commands/payment-allocation';
export * from './application/queries/payment-list';
export * from './application/queries/payment-summary';
export * from './application/queries/payment-reconciliation';
export * from './application/commands/payment-sync';
