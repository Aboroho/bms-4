/**
 * Compatibility shim for the orders module split.
 *
 * All use cases moved into application/, infrastructure/ and domain/; this
 * file re-exports them so existing importers keep working until they are
 * rerouted to the feature's approved public interfaces (shared/server).
 * Remove once nothing imports this path any more.
 */
export * from './domain/policies/order-workflow.policy';
export * from './application/commands/create-order';
export * from './application/commands/update-order';
export * from './application/commands/order-labels';
export * from './application/commands/change-order-status';
export * from './application/commands/dispatch-order';
export * from './application/commands/cancel-order';
export * from './application/commands/order-payments';
export * from './application/commands/order-delivery-outcomes';
export * from './application/queries/order-detail';
export * from './application/queries/order-list';
