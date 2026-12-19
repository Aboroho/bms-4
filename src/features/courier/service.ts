/**
 * Compatibility shim for the courier module split.
 *
 * All use cases moved into application/, infrastructure/ and domain/; this
 * file re-exports them so existing importers keep working until they are
 * rerouted to the feature's approved public interfaces (shared/server).
 * Remove once nothing imports this path any more.
 */
export * from './application/queries/courier-settings';
export * from './application/commands/courier-accounts';
export * from './application/commands/book-consignment';
export * from './application/commands/cancel-consignment';
export * from './application/commands/courier-status-sync';
export * from './application/workflows/courier-webhooks';
export * from './application/queries/courier-webhook-events';
export * from './application/commands/courier-demo';
export * from './application/commands/courier-pickup';
export * from './application/queries/courier-provider-queries';
