/**
 * Compatibility shim for the purchases module split.
 *
 * All use cases moved into application/, infrastructure/ and domain/; this
 * file re-exports them so existing importers keep working until they are
 * rerouted to the feature's approved public interfaces (shared/server).
 * Remove once nothing imports this path any more.
 */
export * from './domain/purchase-rules';
export * from './application/commands/create-purchase';
export * from './application/commands/update-purchase';
export * from './application/commands/receive-purchase';
export * from './application/commands/receipt-corrections';
export * from './application/commands/complete-purchase';
export * from './application/queries/purchase-queries';
