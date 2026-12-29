/**
 * Integration domain errors. Messages are always safe to surface: they never
 * embed tokens, client secrets, authorization codes, or provider payloads.
 */
export class IntegrationDomainError extends Error {
  readonly code: string;
  constructor(message: string, code = 'INTEGRATION') {
    super(message);
    this.name = 'IntegrationDomainError';
    this.code = code;
  }
}

/** Raised when a provider's platform credentials are missing/incomplete. */
export class IntegrationNotConfiguredError extends IntegrationDomainError {
  constructor(providerId: string) {
    super(
      `The ${providerId} integration is not configured yet. A Super Administrator must save its platform credentials first.`,
      'INTEGRATION_NOT_CONFIGURED',
    );
    this.name = 'IntegrationNotConfiguredError';
  }
}

/** Scope/store invariant or scope-authorization failure. */
export class IntegrationScopeError extends IntegrationDomainError {
  constructor(message: string) {
    super(message, 'INTEGRATION_SCOPE');
    this.name = 'IntegrationScopeError';
  }
}

/** A provider call failed; `providerStatus` is the HTTP status when known. */
export class IntegrationProviderError extends IntegrationDomainError {
  readonly providerStatus: number | null;
  /** Provider machine-readable error code when known (e.g. Google `invalid_grant`). */
  readonly providerErrorCode: string | null;
  constructor(message: string, providerStatus: number | null = null, providerErrorCode: string | null = null) {
    super(message, 'INTEGRATION_PROVIDER');
    this.name = 'IntegrationProviderError';
    this.providerStatus = providerStatus;
    this.providerErrorCode = providerErrorCode;
  }
}
