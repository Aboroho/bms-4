import type { IntegrationAuthMethod, IntegrationServiceId } from './types';

/**
 * Declarative provider/credential metadata — the registry's source of truth.
 * Everything here is safe to show in the browser (labels and field shapes,
 * never values), so the credential UI can be generated generically.
 */

export type CredentialFieldType = 'text' | 'secret' | 'url';

export type CredentialFieldDefinition = {
  /** Stable key inside the provider's credential bundle (e.g. `clientId`). */
  key: string;
  label: string;
  type: CredentialFieldType;
  /** Server-known secret fields are masked and never round-trip to the client. */
  secret: boolean;
  required: boolean;
  helpText?: string;
  placeholder?: string;
};

export type IntegrationServiceDefinition = {
  id: IntegrationServiceId;
  name: string;
  description: string;
};

export type ProviderDefinition = {
  /** Stable provider id stored on credential/connection rows (e.g. `google`). */
  id: string;
  name: string;
  description: string;
  authMethod: IntegrationAuthMethod;
  credentialFields: CredentialFieldDefinition[];
  services: IntegrationServiceDefinition[];
};
