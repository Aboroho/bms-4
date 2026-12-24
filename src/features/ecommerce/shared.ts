// Feature shared barrel — client-safe contracts (domain rules, schemas,
// and named ui exports). Regenerate with scripts/refactor/barrels.mjs --generate.
export * from './domain/api-routes';
export * from './domain/openapi';
export * from './domain/playground-catalog';
export * from './domain/policies/store.policy';
export * from './domain/policies/customer-status';
export * from './domain/policies/content';
export * from './domain/purchase-event';
export * from './schemas/ecommerce.schema';
export * from './ui/tracking-client';
