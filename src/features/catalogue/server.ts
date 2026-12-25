// Feature server barrel — server-only entry point (commands, queries,
// workflows, infrastructure, actions). Regenerate with scripts/refactor/barrels.mjs --generate.
import 'server-only';

export * from './application/commands/category-attributes';
export * from './application/commands/create-product';
export * from './application/commands/product-details-sync';
export * from './application/commands/size-guides';
export * from './application/commands/product-lifecycle';
export * from './application/commands/delete-product';
export * from './application/commands/quick-edit';
export * from './application/commands/set-attribute-image-priority';
export * from './application/commands/set-stock-item-cost';
export * from './application/commands/update-product';
export * from './application/commands/update-product-classification';
export * from './application/commands/update-product-content';
export * from './application/commands/update-product-media';
export * from './application/commands/update-product-pricing';
export * from './application/commands/update-product-stock-policy';
export * from './application/commands/update-variant-bulk';
export * from './application/commands/update-variant-media';
export * from './application/commands/update-variant-pricing';
export * from './application/commands/variant-sync';
export * from './application/pricing-sync';
export * from './application/queries';
export * from './application/queries/product-detail';
export * from './application/queries/product-extras';
export * from './application/queries/product-detail-page';
export * from './application/queries/product-duplication-source';
export * from './application/queries/product-grid';
export * from './application/queries/product-overview';
export * from './application/transfer/export-products';
export * from './application/transfer/import-workflow';
export * from './server/actions';
export * from './server/picker.actions';
