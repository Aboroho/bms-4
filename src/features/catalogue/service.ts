/**
 * Compatibility shim for the catalogue module split.
 *
 * All use cases moved into application/, infrastructure/ and domain/; this
 * file re-exports them so existing importers keep working until they are
 * rerouted to the feature's approved public interfaces (shared/server).
 * Remove once nothing imports this path any more.
 */
export * from './domain/policies/cost-visibility.policy';
export * from './application/queries/product-detail';
export * from './application/commands/create-product';
export * from './application/commands/update-product';
export * from './application/commands/set-stock-item-cost';
export * from './application/commands/product-lifecycle';
