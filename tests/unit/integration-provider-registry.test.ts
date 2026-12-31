import { describe, expect, it } from 'vitest';

import {
  getProviderDefinition,
  getProviderRegistration,
  listProviderDefinitions,
  providerSupportsService,
} from '@/features/integrations/infrastructure/provider-registry';
import { GOOGLE_PROVIDER_DEFINITION } from '@/integrations/providers/google';
import {
  assertScopeStoreInvariant,
  isConnectionUsableInStore,
} from '@/features/integrations/domain/scope-policy';
import { IntegrationScopeError } from '@/features/integrations/domain/errors';

describe('provider registry', () => {
  it('registers Google with declarative credential fields and two services', () => {
    const registration = getProviderRegistration('google');
    expect(registration).not.toBeNull();
    expect(registration!.definition).toBe(GOOGLE_PROVIDER_DEFINITION);

    const fields = Object.fromEntries(GOOGLE_PROVIDER_DEFINITION.credentialFields.map((f) => [f.key, f]));
    expect(fields.clientId).toMatchObject({ type: 'text', secret: false, required: true });
    expect(fields.clientSecret).toMatchObject({ type: 'secret', secret: true, required: true });
    // The former Picker apiKey/projectNumber fields were removed with the
    // Google Picker flow — the provider declares exactly OAuth credentials.
    expect(fields.apiKey).toBeUndefined();
    expect(fields.projectNumber).toBeUndefined();
    expect(GOOGLE_PROVIDER_DEFINITION.credentialFields).toHaveLength(2);

    expect(GOOGLE_PROVIDER_DEFINITION.services.map((s) => s.id)).toEqual(['storage', 'spreadsheet']);
    expect(GOOGLE_PROVIDER_DEFINITION.authMethod).toBe('oauth2');
    expect(typeof registration!.createStorageService).toBe('function');
    expect(typeof registration!.createSpreadsheetService).toBe('function');
    expect(registration!.oauth).toBeDefined();
  });

  it('validates service capabilities', () => {
    expect(providerSupportsService('google', 'storage')).toBe(true);
    expect(providerSupportsService('google', 'spreadsheet')).toBe(true);
    expect(providerSupportsService('google', 'messaging')).toBe(false);
    expect(providerSupportsService('dropbox', 'storage')).toBe(false);
  });

  it('returns null for unknown providers and lists definitions', () => {
    expect(getProviderDefinition('dropbox')).toBeNull();
    expect(listProviderDefinitions().map((d) => d.id)).toContain('google');
  });
});

describe('scope policy', () => {
  it('enforces the BUSINESS/STORE storeId invariant', () => {
    expect(() => assertScopeStoreInvariant('BUSINESS', null)).not.toThrow();
    expect(() => assertScopeStoreInvariant('STORE', 'store-1')).not.toThrow();
    expect(() => assertScopeStoreInvariant('BUSINESS', 'store-1')).toThrow(IntegrationScopeError);
    expect(() => assertScopeStoreInvariant('STORE', null)).toThrow(IntegrationScopeError);
  });

  it('decides store usability by scope', () => {
    const business = { scopeType: 'BUSINESS' as const, storeId: null, connectionStatus: 'ACTIVE' as const, disconnectedAt: null };
    const store = { scopeType: 'STORE' as const, storeId: 'store-a', connectionStatus: 'ACTIVE' as const, disconnectedAt: null };

    expect(isConnectionUsableInStore(business, 'store-a')).toBe(true);
    expect(isConnectionUsableInStore(business, 'store-b')).toBe(true);
    expect(isConnectionUsableInStore(business, null)).toBe(true);
    expect(isConnectionUsableInStore(store, 'store-a')).toBe(true);
    expect(isConnectionUsableInStore(store, 'store-b')).toBe(false);
    expect(isConnectionUsableInStore(store, null)).toBe(false);
    expect(isConnectionUsableInStore({ ...business, connectionStatus: 'ERROR' as const }, 'store-a')).toBe(false);
    expect(isConnectionUsableInStore({ ...business, disconnectedAt: new Date() }, 'store-a')).toBe(false);
  });
});
