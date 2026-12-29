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
  /** Stable service id stored on connection rows (e.g. `storage`, `spreadsheet`). */
  id: IntegrationServiceId;
  name: string;
  description: string;
  /**
   * Local static brand logo (SVG under `public/integrations/services/`).
   * Paths come only from these source-controlled definitions — never from
   * database values.
   */
  logoPath: string;
  /**
   * OAuth scopes this service requests when a user connects it, identity
   * scopes included. Absent for providers whose auth is not scope-based.
   * Each service is authorized independently, so a connection requests only
   * its own service's scopes.
   */
  oauthScopes?: readonly string[];
};

export type ProviderDefinition = {
  /** Stable provider id stored on credential/connection rows (e.g. `google`). */
  id: string;
  name: string;
  description: string;
  /** Local static brand logo (SVG under `public/integrations/providers/`). */
  logoPath: string;
  authMethod: IntegrationAuthMethod;
  credentialFields: CredentialFieldDefinition[];
  services: IntegrationServiceDefinition[];
};

/**
 * Operator-facing OAuth configuration diagnostics for a provider (currently
 * the Google redirect URI), computed server-side from the same resolver the
 * OAuth flow itself uses — the UI never reconstructs it. Safe to show to a
 * Super Administrator: contains no credentials or tokens.
 */
export type OAuthConfigurationView = {
  /** Section heading, e.g. "Google OAuth configuration". */
  title: string;
  /** Exact computed redirect URI, or null when the configuration is invalid. */
  redirectUri: string | null;
  /** Which environment variable supplied the public base URL. */
  source: 'PUBLIC_BASE_URL' | 'BETTER_AUTH_URL' | null;
  valid: boolean;
  /** Actionable problems (each names the variable to fix). Empty when valid. */
  problems: string[];
  /** Brief setup instructions for the provider's developer console. */
  instructions: string[];
};
