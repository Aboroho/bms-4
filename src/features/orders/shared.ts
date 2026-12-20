// Feature shared barrel — client-safe contracts (domain rules, schemas,
// and named ui exports). Regenerate with scripts/refactor/barrels.mjs --generate.
export * from './domain/hold-until';
export * from './domain/permissions';
export * from './domain/policies/order-status.policy';
export * from './domain/policies/order-workflow.policy';
export * from './domain/pricing';
export * from './domain/status';
export * from './schemas/orders.schema';
export * from './ui/components/order-detail-tab-props';
export * from './ui/forms/order-form-schema';
export * from './ui/hooks/use-order-customer';
export * from './ui/hooks/use-order-form';
export * from './ui/hooks/use-order-line-selection';
export * from './ui/hooks/use-order-product-picker';
export * from './ui/hooks/use-order-submission';
export * from './ui/view-models/order-list-card-data';
