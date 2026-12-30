import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';

import { createTestClient } from './setup';
import { createStore, createUserContext, resetDatabase, unique } from '../helpers/factories';

const METADATA_SCOPE = 'https://www.googleapis.com/auth/drive.metadata.readonly';
import { ForbiddenError } from '@/lib/errors';
import { IntegrationDomainError } from '@/features/integrations/domain/errors';
import {
  clearProviderCredentials,
  isProviderConfigured,
  listProviderCredentialViews,
  loadPlatformCredentialBundle,
  saveProviderCredentials,
  testProviderConfiguration,
} from '@/features/integrations/application/credentials';
import { beginProviderConnect, completeProviderOAuth } from '@/features/integrations/application/oauth';
import {
  disconnectConnection,
  listVisibleConnections,
  testConnection,
} from '@/features/integrations/application/connections';
import {
  getSpreadsheetService,
  getStorageService,
  listAvailableConnections,
  listConnectionSpreadsheets,
} from '@/features/integrations/application/service-resolution';
import { decryptPlatformBundle } from '@/features/integrations/application/credential-bundles';
import { IntegrationNotConfiguredError, IntegrationScopeError } from '@/features/integrations/domain/errors';
import type { GoogleHttpClient, GoogleHttpRequest } from '@/integrations/providers/google';

let prisma: PrismaClient;
let superAdmin: Awaited<ReturnType<typeof createUserContext>>;

const CLIENT_SECRET = 'test-client-secret-value';
const ACCESS_TOKEN = 'test-access-token-value';

/** Scripted Google HTTP double: token endpoint + userinfo + Drive list. */
function fakeGoogleHttp(options: {
  identitySub?: string;
  identityEmail?: string;
  refreshAccessToken?: string;
  refreshFails?: boolean;
  userinfoFails?: boolean;
  driveFails?: boolean;
  sheetsFails?: boolean;
  /** Files returned by Drive files.list (native spreadsheet listing). */
  driveFiles?: Array<{ id: string; name: string; modifiedTime?: string }>;
} = {}) {
  const requests: GoogleHttpRequest[] = [];
  const http: GoogleHttpClient = {
    async request(req) {
      requests.push(req);
      const json = (status: number, body: unknown) => {
        const text = JSON.stringify(body);
        return { status, bodyText: text, bodyBytes: new TextEncoder().encode(text) };
      };
      if (req.url.includes('oauth2.googleapis.com/token')) {
        const form = new URLSearchParams(typeof req.body === 'string' ? req.body : '');
        if (form.get('grant_type') === 'refresh_token') {
          if (options.refreshFails) return json(400, { error: 'invalid_grant', error_description: 'revoked' });
          return json(200, { access_token: options.refreshAccessToken ?? 'at-refreshed', expires_in: 3600 });
        }
        return json(200, {
          access_token: ACCESS_TOKEN,
          refresh_token: 'refresh-token-1',
          expires_in: 3600,
          scope: 'openid email profile https://www.googleapis.com/auth/drive.file',
        });
      }
      if (req.url.includes('openidconnect.googleapis.com/v1/userinfo')) {
        if (options.userinfoFails) return json(401, { error: { message: 'bad token' } });
        return json(200, {
          sub: options.identitySub ?? 'google-account-1',
          email: options.identityEmail ?? 'owner@gmail.com',
          name: 'Account Owner',
        });
      }
      if (req.url.includes('drive/v3/files')) {
        if (options.driveFails) return json(401, { error: { message: 'bad drive token' } });
        return json(200, { files: options.driveFiles ?? [] });
      }
      if (req.url.includes('sheets.googleapis.com')) {
        if (options.sheetsFails) return json(403, { error: { message: 'Sheets API has not been used' } });
        // The connection probe reads a nonexistent spreadsheet: 404 means
        // the Sheets grant is present (authorized), per the probe contract.
        return json(404, { error: { message: 'Requested entity was not found.' } });
      }
      return json(404, { error: { message: 'not found' } });
    },
  };
  return { http, requests };
}

async function saveGooglePlatformCredentials() {
  return saveProviderCredentials(superAdmin, 'google', {
    clientId: 'test-client-id',
    clientSecret: CLIENT_SECRET,
  });
}

/** Drives a complete begin→callback round-trip with the fake Google HTTP layer. */
async function connectGoogle(
  user: Awaited<ReturnType<typeof createUserContext>>,
  input: { scopeType: 'BUSINESS' | 'STORE'; serviceId?: 'storage' | 'spreadsheet'; storeId?: string | null; connectionId?: string | null; http: GoogleHttpClient },
) {
  const started = await beginProviderConnect(user, {
    provider: 'google',
    serviceId: input.serviceId ?? 'storage',
    scopeType: input.scopeType,
    storeId: input.storeId ?? null,
    connectionId: input.connectionId ?? null,
  });
  return completeProviderOAuth(user, {
    provider: 'google',
    stateParam: started.state,
    cookieState: started.state,
    code: 'auth-code-1',
    http: input.http,
  });
}

beforeAll(() => {
  prisma = createTestClient();
});

afterAll(async () => {
  await prisma.$disconnect();
});

beforeEach(async () => {
  await resetDatabase(prisma);
  superAdmin = await createUserContext(prisma, { isSuperAdmin: true });
});

describe('platform credentials', () => {
  it('lets a Super Administrator save credentials and never returns secrets', async () => {
    const view = await saveGooglePlatformCredentials();
    expect(view.configured).toBe(true);
    const secretField = view.fields.find((f) => f.key === 'clientSecret')!;
    const idField = view.fields.find((f) => f.key === 'clientId')!;
    expect(secretField.value).toBeNull();
    expect(secretField.configured).toBe(true);
    expect(idField.value).toBe('test-client-id');

    const row = await prisma.integrationProviderCredential.findUnique({ where: { provider: 'google' } });
    expect(row).not.toBeNull();
    expect(row!.encryptedCredentials).not.toContain(CLIENT_SECRET);
    expect(decryptPlatformBundle(row!.encryptedCredentials).clientSecret).toBe(CLIENT_SECRET);
    expect(await isProviderConfigured('google')).toBe(true);
  });

  it('preserves existing secrets when the edit leaves them blank, and rotates on new values', async () => {
    await saveGooglePlatformCredentials();
    const preserved = await saveProviderCredentials(superAdmin, 'google', { clientSecret: '', clientId: 'test-client-id' });
    expect(preserved.configured).toBe(true);
    expect((await loadPlatformCredentialBundle('google')).clientSecret).toBe(CLIENT_SECRET);

    await saveProviderCredentials(superAdmin, 'google', { clientSecret: 'rotated-secret' });
    expect((await loadPlatformCredentialBundle('google')).clientSecret).toBe('rotated-secret');
  });

  it('clears credentials explicitly', async () => {
    await saveGooglePlatformCredentials();
    await clearProviderCredentials(superAdmin, 'google');
    expect(await prisma.integrationProviderCredential.findUnique({ where: { provider: 'google' } })).toBeNull();
    await expect(loadPlatformCredentialBundle('google')).rejects.toBeInstanceOf(IntegrationNotConfiguredError);
  });

  it('reports missing required fields on test', async () => {
    const result = await testProviderConfiguration(superAdmin, 'google');
    expect(result.configured).toBe(false);
    expect(result.problems.join(' ')).toContain('OAuth Client ID');
    expect(result.problems.join(' ')).toContain('OAuth Client Secret');
  });

  it('denies Global Administrators and store users completely', async () => {
    const globalAdmin = await createUserContext(prisma, {
      globalPermissions: ['integrations.business.view', 'integrations.business.manage', 'integrations.business.use'],
    });
    await expect(listProviderCredentialViews(globalAdmin)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(saveProviderCredentials(globalAdmin, 'google', { clientId: 'x', clientSecret: 'y' })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(clearProviderCredentials(globalAdmin, 'google')).rejects.toBeInstanceOf(ForbiddenError);
    await expect(testProviderConfiguration(globalAdmin, 'google')).rejects.toBeInstanceOf(ForbiddenError);

    const storeA = await createStore(prisma);
    const storeUser = await createUserContext(prisma, {
      storePermissions: ['integrations.store.view', 'integrations.store.manage', 'integrations.store.use'],
      storeIds: [storeA.id],
    });
    await expect(listProviderCredentialViews(storeUser)).rejects.toBeInstanceOf(ForbiddenError);
    expect(await prisma.integrationProviderCredential.count()).toBe(0);
  });
});

describe('connections and OAuth', () => {
  it('connects a BUSINESS account end-to-end and blocks duplicate actives', async () => {
    await saveGooglePlatformCredentials();
    const { http } = fakeGoogleHttp();
    const result = await connectGoogle(superAdmin, { scopeType: 'BUSINESS', http });
    expect(result.scopeType).toBe('BUSINESS');
    expect(result.serviceId).toBe('storage');
    expect(result.storeId).toBeNull();

    const row = await prisma.integrationConnection.findUnique({ where: { id: result.connectionId } });
    expect(row).toMatchObject({ provider: 'google', serviceId: 'storage', externalAccountId: 'google-account-1', scopeType: 'BUSINESS', storeId: null });
    expect(row!.encryptedCredentials).not.toContain(ACCESS_TOKEN);
    expect(row!.connectionStatus).toBe('ACTIVE');

    // Reconnecting the same account reactivates the same row (no duplicate).
    const again = await connectGoogle(superAdmin, { scopeType: 'BUSINESS', http });
    expect(again.connectionId).toBe(result.connectionId);
    expect(await prisma.integrationConnection.count()).toBe(1);
  });

  it('supports multiple accounts and the same account under different scopes', async () => {
    await saveGooglePlatformCredentials();
    const storeA = await createStore(prisma);
    const first = fakeGoogleHttp({ identitySub: 'acct-1' });
    const second = fakeGoogleHttp({ identitySub: 'acct-2' });

    const a = await connectGoogle(superAdmin, { scopeType: 'BUSINESS', http: first.http });
    const b = await connectGoogle(superAdmin, { scopeType: 'BUSINESS', http: second.http });
    const c = await connectGoogle(superAdmin, { scopeType: 'STORE', storeId: storeA.id, http: first.http });

    expect(new Set([a.connectionId, b.connectionId, c.connectionId]).size).toBe(3);
    expect(await prisma.integrationConnection.count({ where: { disconnectedAt: null } })).toBe(3);
  });

  it('rejects invalid, expired, reused, and user-mismatched OAuth states', async () => {
    await saveGooglePlatformCredentials();
    const { http } = fakeGoogleHttp();

    // Unknown state.
    await expect(
      completeProviderOAuth(superAdmin, { provider: 'google', stateParam: 'bogus-state', cookieState: 'bogus-state', code: 'c', http }),
    ).rejects.toBeInstanceOf(IntegrationScopeError);

    // Cookie mismatch.
    const started = await beginProviderConnect(superAdmin, { provider: 'google', serviceId: 'storage', scopeType: 'BUSINESS' });
    await expect(
      completeProviderOAuth(superAdmin, { provider: 'google', stateParam: started.state, cookieState: 'other', code: 'c', http }),
    ).rejects.toBeInstanceOf(IntegrationScopeError);

    // Expired state.
    await prisma.integrationOAuthState.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });
    await expect(
      completeProviderOAuth(superAdmin, { provider: 'google', stateParam: started.state, cookieState: started.state, code: 'c', http }),
    ).rejects.toBeInstanceOf(IntegrationScopeError);

    // User mismatch + one-time consumption.
    const otherUser = await createUserContext(prisma, { isSuperAdmin: true });
    const fresh = await beginProviderConnect(superAdmin, { provider: 'google', serviceId: 'storage', scopeType: 'BUSINESS' });
    await expect(
      completeProviderOAuth(otherUser, { provider: 'google', stateParam: fresh.state, cookieState: fresh.state, code: 'c', http }),
    ).rejects.toBeInstanceOf(IntegrationScopeError);
    await completeProviderOAuth(superAdmin, { provider: 'google', stateParam: fresh.state, cookieState: fresh.state, code: 'auth-code-1', http });
    await expect(
      completeProviderOAuth(superAdmin, { provider: 'google', stateParam: fresh.state, cookieState: fresh.state, code: 'auth-code-1', http }),
    ).rejects.toBeInstanceOf(IntegrationScopeError);
    expect(await prisma.integrationConnection.count()).toBe(1);
  });

  it('fails closed when platform credentials are not configured', async () => {
    const { http } = fakeGoogleHttp();
    await expect(
      beginProviderConnect(superAdmin, { provider: 'google', serviceId: 'storage', scopeType: 'BUSINESS' }),
    ).rejects.toBeInstanceOf(IntegrationNotConfiguredError);
    expect(await prisma.integrationOAuthState.count()).toBe(0);
    void http;
  });

  it('reauthorization upserts instead of duplicating, preserving the refresh token path', async () => {
    await saveGooglePlatformCredentials();
    const { http } = fakeGoogleHttp();
    const first = await connectGoogle(superAdmin, { scopeType: 'BUSINESS', http });
    const second = await connectGoogle(superAdmin, { scopeType: 'BUSINESS', connectionId: first.connectionId, http });
    expect(second.connectionId).toBe(first.connectionId);
    expect(second.reauthorized).toBe(true);
    expect(await prisma.integrationConnection.count()).toBe(1);
  });
});

describe('scope isolation and service resolution', () => {
  it('keeps a STORE connection inside its store and shares BUSINESS everywhere', async () => {
    await saveGooglePlatformCredentials();
    const storeA = await createStore(prisma, unique('Alpha'));
    const storeB = await createStore(prisma, unique('Beta'));
    const { http } = fakeGoogleHttp();

    const business = await connectGoogle(superAdmin, { scopeType: 'BUSINESS', http });
    const storeConn = await connectGoogle(superAdmin, { scopeType: 'STORE', storeId: storeA.id, http });

    const userA = await createUserContext(prisma, {
      storePermissions: ['integrations.store.view', 'integrations.store.use'],
      globalPermissions: ['integrations.business.view', 'integrations.business.use'],
      storeIds: [storeA.id],
    });

    const inA = await listAvailableConnections(userA, { service: 'storage', storeId: storeA.id });
    expect(inA.map((c) => c.id).sort()).toEqual([business.connectionId, storeConn.connectionId].sort());

    const inB = await listAvailableConnections(userA, { service: 'storage', storeId: storeB.id });
    expect(inB.map((c) => c.id)).toEqual([business.connectionId]);

    // Explicit resolution across the boundary is refused.
    await expect(
      getStorageService(userA, { connectionId: storeConn.connectionId, storeId: storeB.id, http }),
    ).rejects.toBeInstanceOf(IntegrationScopeError);
    const service = await getStorageService(userA, { connectionId: storeConn.connectionId, storeId: storeA.id, http });
    await expect(service.listFiles({})).resolves.toMatchObject({ files: [] });
    // A Drive connection never resolves as Sheets (cross-service rejection);
    // a dedicated Sheets connection does.
    await expect(
      getSpreadsheetService(userA, { connectionId: business.connectionId, storeId: storeB.id, http }),
    ).rejects.toMatchObject({ code: 'INTEGRATION_SERVICE_MISMATCH' });
    const sheetsConn = await connectGoogle(superAdmin, { scopeType: 'BUSINESS', serviceId: 'spreadsheet', http });
    const sheets = await getSpreadsheetService(userA, { connectionId: sheetsConn.connectionId, storeId: storeB.id, http });
    expect(typeof sheets.readRange).toBe('function');
  });

  it('cannot be widened by a forged storeId or missing use permission', async () => {
    await saveGooglePlatformCredentials();
    const storeA = await createStore(prisma);
    const storeB = await createStore(prisma);
    const { http } = fakeGoogleHttp();
    await connectGoogle(superAdmin, { scopeType: 'STORE', storeId: storeA.id, http });

    // User manages only store A: beginning a connection for store B is refused.
    const managerA = await createUserContext(prisma, {
      storePermissions: ['integrations.store.view', 'integrations.store.manage'],
      storeIds: [storeA.id],
    });
    await expect(
      beginProviderConnect(managerA, { provider: 'google', serviceId: 'storage', scopeType: 'STORE', storeId: storeB.id }),
    ).rejects.toBeInstanceOf(ForbiddenError);

    // Viewer without `use` sees nothing usable and cannot resolve services.
    const viewer = await createUserContext(prisma, {
      storePermissions: ['integrations.store.view'],
      globalPermissions: ['integrations.business.view'],
      storeIds: [storeA.id],
    });
    expect(await listAvailableConnections(viewer, { service: 'storage', storeId: storeA.id })).toEqual([]);
    const [conn] = await prisma.integrationConnection.findMany();
    await expect(getStorageService(viewer, { connectionId: conn!.id, storeId: storeA.id, http })).rejects.toBeInstanceOf(ForbiddenError);
  });

  it('refreshes expired tokens server-side and revokes on invalid_grant', async () => {
    await saveGooglePlatformCredentials();
    const storeA = await createStore(prisma);
    const ok = fakeGoogleHttp({ refreshAccessToken: 'at-after-refresh' });
    const connected = await connectGoogle(superAdmin, { scopeType: 'STORE', storeId: storeA.id, http: ok.http });

    // Expire the stored access token; resolution must refresh before use.
    await prisma.integrationConnection.update({
      where: { id: connected.connectionId },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    const userA = await createUserContext(prisma, {
      storePermissions: ['integrations.store.view', 'integrations.store.use'],
      storeIds: [storeA.id],
    });
    const service = await getStorageService(userA, { connectionId: connected.connectionId, storeId: storeA.id, http: ok.http });
    await service.listFiles({});
    const tokenHits = ok.requests.filter((r) => r.url.includes('oauth2.googleapis.com/token') && String(r.body).includes('refresh_token'));
    expect(tokenHits.length).toBeGreaterThan(0);
    const row = await prisma.integrationConnection.findUnique({ where: { id: connected.connectionId } });
    expect(row!.encryptedCredentials).not.toContain('at-after-refresh');

    // Now the provider revokes: refresh fails invalid_grant → REVOKED.
    await prisma.integrationConnection.update({
      where: { id: connected.connectionId },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    const revoked = fakeGoogleHttp({ refreshFails: true });
    const service2 = await getStorageService(userA, { connectionId: connected.connectionId, storeId: storeA.id, http: revoked.http });
    await expect(service2.listFiles({})).rejects.toMatchObject({ providerErrorCode: 'invalid_grant' });
    const after = await prisma.integrationConnection.findUnique({ where: { id: connected.connectionId } });
    expect(after!.connectionStatus).toBe('REVOKED');
  });

  it('tests and disconnects one connection without affecting others', async () => {
    await saveGooglePlatformCredentials();
    const { http } = fakeGoogleHttp();
    const a = await connectGoogle(superAdmin, { scopeType: 'BUSINESS', http });
    const b = await connectGoogle(superAdmin, {
      scopeType: 'BUSINESS',
      http: fakeGoogleHttp({ identitySub: 'acct-2' }).http,
    });

    const tested = await testConnection(superAdmin, a.connectionId, http);
    expect(tested.status).toBe('ACTIVE');
    const rowA = await prisma.integrationConnection.findUnique({ where: { id: a.connectionId } });
    expect(rowA!.lastVerifiedAt).not.toBeNull();

    await disconnectConnection(superAdmin, a.connectionId);
    const afterA = await prisma.integrationConnection.findUnique({ where: { id: a.connectionId } });
    const afterB = await prisma.integrationConnection.findUnique({ where: { id: b.connectionId } });
    expect(afterA).toMatchObject({ connectionStatus: 'DISCONNECTED' });
    expect(afterA!.disconnectedAt).not.toBeNull();
    expect(afterA!.encryptedCredentials).toBe('');
    expect(afterB).toMatchObject({ connectionStatus: 'ACTIVE', disconnectedAt: null });

    await expect(
      getStorageService(superAdmin, { connectionId: a.connectionId, storeId: null, http }),
    ).rejects.toMatchObject({ code: 'INTEGRATION_CONNECTION_INACTIVE' });
  });

  it('marks failed tests as ERROR without leaking provider internals', async () => {
    await saveGooglePlatformCredentials();
    const good = fakeGoogleHttp();
    const connected = await connectGoogle(superAdmin, { scopeType: 'BUSINESS', http: good.http });
    const bad = fakeGoogleHttp({ driveFails: true });
    await expect(testConnection(superAdmin, connected.connectionId, bad.http)).rejects.toThrow();
    const row = await prisma.integrationConnection.findUnique({ where: { id: connected.connectionId } });
    expect(row!.connectionStatus).toBe('ERROR');
    expect(row!.lastError).not.toContain(ACCESS_TOKEN);
  });

  it('lists visible connections per scope permission', async () => {
    await saveGooglePlatformCredentials();
    const storeA = await createStore(prisma);
    const { http } = fakeGoogleHttp();
    await connectGoogle(superAdmin, { scopeType: 'BUSINESS', http });
    await connectGoogle(superAdmin, { scopeType: 'STORE', storeId: storeA.id, http });

    const businessOnly = await createUserContext(prisma, { globalPermissions: ['integrations.business.view'] });
    const businessView = await listVisibleConnections(businessOnly);
    expect(businessView.map((c) => c.scopeType)).toEqual(['BUSINESS']);

    const storeOnly = await createUserContext(prisma, {
      storePermissions: ['integrations.store.view'],
      storeIds: [storeA.id],
    });
    const storeView = await listVisibleConnections(storeOnly);
    expect(storeView.map((c) => c.scopeType)).toEqual(['STORE']);
    expect(storeView[0]!.storeName).toBe(storeA.name);
    // Views carry no credential material.
    expect(JSON.stringify(storeView)).not.toContain(ACCESS_TOKEN);
    expect(JSON.stringify(storeView)).not.toContain('refresh-token-1');
  });
});

describe('service-specific connections', () => {
  it('keeps Drive and Sheets connections for the same account fully independent', async () => {
    await saveGooglePlatformCredentials();
    const { http } = fakeGoogleHttp();
    const drive = await connectGoogle(superAdmin, { scopeType: 'BUSINESS', serviceId: 'storage', http });
    const sheets = await connectGoogle(superAdmin, { scopeType: 'BUSINESS', serviceId: 'spreadsheet', http });
    expect(drive.connectionId).not.toBe(sheets.connectionId);
    expect(
      await prisma.integrationConnection.count({
        where: { provider: 'google', externalAccountId: 'google-account-1', disconnectedAt: null },
      }),
    ).toBe(2);

    const driveRow = await prisma.integrationConnection.findUnique({ where: { id: drive.connectionId } });
    const sheetsRow = await prisma.integrationConnection.findUnique({ where: { id: sheets.connectionId } });
    expect(driveRow).toMatchObject({ serviceId: 'storage', connectionStatus: 'ACTIVE' });
    expect(sheetsRow).toMatchObject({ serviceId: 'spreadsheet', connectionStatus: 'ACTIVE' });

    // Exact-service listing: each service sees only its own connections.
    const availableDrive = await listAvailableConnections(superAdmin, { service: 'storage', storeId: null });
    const availableSheets = await listAvailableConnections(superAdmin, { service: 'spreadsheet', storeId: null });
    expect(availableDrive.map((c) => c.id)).toEqual([drive.connectionId]);
    expect(availableSheets.map((c) => c.id)).toEqual([sheets.connectionId]);
    expect(availableSheets[0]).toMatchObject({ serviceId: 'spreadsheet' });

    // Cross-service resolution is rejected in both directions.
    await expect(
      getStorageService(superAdmin, { connectionId: sheets.connectionId, storeId: null, http }),
    ).rejects.toMatchObject({ code: 'INTEGRATION_SERVICE_MISMATCH' });
    await expect(
      getSpreadsheetService(superAdmin, { connectionId: drive.connectionId, storeId: null, http }),
    ).rejects.toMatchObject({ code: 'INTEGRATION_SERVICE_MISMATCH' });

    // Disconnecting Drive leaves Sheets untouched.
    await disconnectConnection(superAdmin, drive.connectionId);
    const sheetsAfter = await prisma.integrationConnection.findUnique({ where: { id: sheets.connectionId } });
    expect(sheetsAfter).toMatchObject({ serviceId: 'spreadsheet', connectionStatus: 'ACTIVE', disconnectedAt: null });
    expect(await listAvailableConnections(superAdmin, { service: 'spreadsheet', storeId: null })).toHaveLength(1);
    expect(await listAvailableConnections(superAdmin, { service: 'storage', storeId: null })).toEqual([]);
  });

  it('reauthorizing a Sheets connection retains its service and scope', async () => {
    await saveGooglePlatformCredentials();
    const { http } = fakeGoogleHttp();
    const sheets = await connectGoogle(superAdmin, { scopeType: 'BUSINESS', serviceId: 'spreadsheet', http });
    const reauthorized = await connectGoogle(superAdmin, {
      scopeType: 'BUSINESS',
      serviceId: 'spreadsheet',
      connectionId: sheets.connectionId,
      http,
    });
    expect(reauthorized.connectionId).toBe(sheets.connectionId);
    expect(reauthorized.serviceId).toBe('spreadsheet');
    expect(reauthorized.reauthorized).toBe(true);
    expect(await prisma.integrationConnection.count()).toBe(1);

    // Rebeginning the same connection as a different service is refused:
    // a Sheets connection can never be converted into a Drive one.
    await expect(
      beginProviderConnect(superAdmin, {
        provider: 'google',
        serviceId: 'storage',
        scopeType: 'BUSINESS',
        connectionId: sheets.connectionId,
      }),
    ).rejects.toThrow();
  });

  it('tests each connection against its own service API', async () => {
    await saveGooglePlatformCredentials();
    const { http } = fakeGoogleHttp();
    const drive = await connectGoogle(superAdmin, { scopeType: 'BUSINESS', serviceId: 'storage', http });
    const sheets = await connectGoogle(superAdmin, { scopeType: 'BUSINESS', serviceId: 'spreadsheet', http });

    const driveProbe = fakeGoogleHttp();
    await testConnection(superAdmin, drive.connectionId, driveProbe.http);
    expect(driveProbe.requests.some((r) => r.url.includes('drive/v3/files'))).toBe(true);
    expect(driveProbe.requests.some((r) => r.url.includes('sheets.googleapis.com'))).toBe(false);

    const sheetsProbe = fakeGoogleHttp();
    await testConnection(superAdmin, sheets.connectionId, sheetsProbe.http);
    expect(sheetsProbe.requests.some((r) => r.url.includes('sheets.googleapis.com'))).toBe(true);

    // Identity success alone is insufficient: a Sheets connection whose
    // Sheets grant is missing fails its test.
    const denied = fakeGoogleHttp({ sheetsFails: true });
    await expect(testConnection(superAdmin, sheets.connectionId, denied.http)).rejects.toThrow();
    const sheetsRow = await prisma.integrationConnection.findUnique({ where: { id: sheets.connectionId } });
    expect(sheetsRow!.connectionStatus).toBe('ERROR');
  });

  it('keeps a STORE Sheets connection inside its store', async () => {
    await saveGooglePlatformCredentials();
    const storeA = await createStore(prisma);
    const storeB = await createStore(prisma);
    const { http } = fakeGoogleHttp();
    const sheetsStore = await connectGoogle(superAdmin, {
      scopeType: 'STORE',
      serviceId: 'spreadsheet',
      storeId: storeA.id,
      http,
    });

    const userA = await createUserContext(prisma, {
      storePermissions: ['integrations.store.view', 'integrations.store.use'],
      storeIds: [storeA.id],
    });
    expect((await listAvailableConnections(userA, { service: 'spreadsheet', storeId: storeA.id })).map((c) => c.id)).toEqual([
      sheetsStore.connectionId,
    ]);
    expect(await listAvailableConnections(userA, { service: 'spreadsheet', storeId: storeB.id })).toEqual([]);
    await expect(
      getSpreadsheetService(userA, { connectionId: sheetsStore.connectionId, storeId: storeB.id, http }),
    ).rejects.toBeInstanceOf(IntegrationScopeError);
  });
});

describe('native spreadsheet listing (Method B)', () => {
  it('a connection authorized before the metadata scope exists asks for reauthorization instead of listing', async () => {
    await saveGooglePlatformCredentials();
    const { http } = fakeGoogleHttp();
    const sheets = await connectGoogle(superAdmin, { scopeType: 'BUSINESS', serviceId: 'spreadsheet', http });

    await expect(
      listConnectionSpreadsheets(superAdmin, { connectionId: sheets.connectionId, storeId: null, http }),
    ).rejects.toMatchObject({ code: 'METADATA_SCOPE_REAUTHORIZATION_REQUIRED' });
  });

  it('lists read-only spreadsheet metadata through the connection once the scope is granted', async () => {
    await saveGooglePlatformCredentials();
    const { http, requests } = fakeGoogleHttp({
      driveFiles: [{ id: 'wb-1', name: 'Order Log', modifiedTime: '2026-12-01T10:00:00.000Z' }],
    });
    const drive = await connectGoogle(superAdmin, { scopeType: 'BUSINESS', serviceId: 'storage', http });
    const sheets = await connectGoogle(superAdmin, { scopeType: 'BUSINESS', serviceId: 'spreadsheet', http });
    await prisma.integrationConnection.update({
      where: { id: sheets.connectionId },
      data: { grantedScopes: `openid email profile https://www.googleapis.com/auth/drive.file ${METADATA_SCOPE}` },
    });

    const result = await listConnectionSpreadsheets(superAdmin, {
      connectionId: sheets.connectionId,
      storeId: null,
      http,
      search: 'order',
      pageSize: 20,
    });
    expect(result.spreadsheets).toEqual([
      { spreadsheetId: 'wb-1', name: 'Order Log', modifiedAt: '2026-12-01T10:00:00.000Z' },
    ]);
    expect(result.incomplete).toBe(false);
    const listRequest = requests.filter((r) => r.url.includes('drive/v3/files?')).at(-1)!;
    const params = new URL(listRequest.url).searchParams;
    expect(params.get('q')).toContain("mimeType = 'application/vnd.google-apps.spreadsheet'");
    expect(params.get('q')).toContain('trashed = false');
    expect(params.get('q')).toContain('name contains');
    expect(params.get('supportsAllDrives')).toBe('true');

    // A Drive (storage) connection can never be used for spreadsheet listing.
    await expect(
      listConnectionSpreadsheets(superAdmin, { connectionId: drive.connectionId, storeId: null, http }),
    ).rejects.toBeInstanceOf(IntegrationDomainError);
  });

  it('a user without the connection-use permission can never list, even with spreadsheet-manage rights', async () => {
    await saveGooglePlatformCredentials();
    const { http } = fakeGoogleHttp();
    const store = await createStore(prisma);
    const sheets = await connectGoogle(superAdmin, {
      scopeType: 'STORE',
      serviceId: 'spreadsheet',
      storeId: store.id,
      http,
    });
    await prisma.integrationConnection.update({
      where: { id: sheets.connectionId },
      data: { grantedScopes: `openid email profile https://www.googleapis.com/auth/drive.file ${METADATA_SCOPE}` },
    });
    // Has orders.spreadsheet.manage (the action gate) but NOT integrations.store.use.
    const staffer = await createUserContext(prisma, {
      storeIds: [store.id],
      storePermissions: ['orders.spreadsheet.manage'],
    });

    await expect(
      listConnectionSpreadsheets(staffer, { connectionId: sheets.connectionId, storeId: store.id, http }),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });
});
