/**
 * Compatibility shim for the ecommerce module split.
 *
 * All use cases moved into application/, infrastructure/ and domain/; this
 * file re-exports them so existing importers keep working until they are
 * rerouted to the feature's approved public interfaces (shared/server).
 * Remove once nothing imports this path any more.
 */
export * from './application/queries/site-admin-queries';
export * from './application/commands/site-admin';
export * from './application/commands/site-credentials';
export * from './application/commands/site-tracking';
export * from './application/queries/tracking-logs';
export * from './application/queries/public-catalogue';
export * from './application/queries/public-offers';
export * from './application/commands/cart';
export * from './domain/purchase-event';
export * from './application/workflows/place-order';
export * from './application/commands/customer-auth';
export * from './application/commands/customer-account';
export * from './application/queries/customer-account';
export * from './application/queries/order-tracking';
export * from './application/queries/meta-feed';
