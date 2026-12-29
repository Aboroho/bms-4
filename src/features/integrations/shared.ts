/**
 * Client-safe contracts for the integrations UI. Type-only re-exports: no
 * server-only module is pulled into client bundles through this barrel.
 */

export type {
  ConnectionView,
  ProviderCatalogEntry,
  ManageableStoreOption,
} from './application/connections';
export type {
  ProviderCredentialFieldView,
  ProviderCredentialView,
  ProviderConfigurationTest,
} from './application/credentials';
export type { IntegrationScope, IntegrationServiceId } from './domain/types';
export type { OAuthConfigurationView } from './domain/provider-definition';
