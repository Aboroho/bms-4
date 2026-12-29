/**
 * Core integration vocabulary. These unions intentionally mirror the Prisma
 * enums (`IntegrationScopeType`, `IntegrationConnectionStatus`) without
 * importing Prisma values into the domain layer.
 */

/** BUSINESS connections are available to every store; STORE ones only to theirs. */
export type IntegrationScope = 'BUSINESS' | 'STORE';

export type IntegrationConnectionStatus = 'ACTIVE' | 'ERROR' | 'REVOKED' | 'DISCONNECTED';

/** Stable service kinds a provider can expose. Add new kinds here, never per-provider. */
export type IntegrationServiceId = 'storage' | 'spreadsheet' | 'messaging';

/** How a provider authenticates connecting accounts (extensible by design). */
export type IntegrationAuthMethod = 'oauth2' | 'apiKey' | 'apiKeySecret' | 'botToken' | 'providerSpecific';

/** A scope selection as submitted by a client, before server-side validation. */
export type IntegrationScopeSelection = {
  scopeType: IntegrationScope;
  /** Required for STORE, must be null for BUSINESS. Never trusted from the client. */
  storeId: string | null;
};
