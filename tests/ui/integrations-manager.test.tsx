import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import { IntegrationsManager } from '@/features/integrations/ui/components/integrations-manager';
import type { ConnectionView, ManageableStoreOption, ProviderCatalogEntry } from '@/features/integrations/shared';

const actions = vi.hoisted(() => ({
  beginBusinessConnectAction: vi.fn(),
  beginReauthorizeAction: vi.fn(),
  beginStoreConnectAction: vi.fn(),
  disconnectIntegrationConnectionAction: vi.fn(),
  testIntegrationConnectionAction: vi.fn(),
}));

vi.mock('@/features/integrations/server/actions', () => actions);

const routerStub = vi.hoisted(() => ({
  push: vi.fn(),
  replace: vi.fn(),
  back: vi.fn(),
  forward: vi.fn(),
  refresh: vi.fn(),
  prefetch: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => routerStub,
  usePathname: () => '/integrations',
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() } }));

const stamp = '2026-01-01T00:00:00.000Z';

const google: ProviderCatalogEntry = {
  id: 'google',
  name: 'Google',
  description: 'Google Drive and Sheets',
  logoPath: '/integrations/providers/google.svg',
  authMethod: 'oauth2',
  services: [
    { id: 'storage', name: 'Google Drive', description: 'Drive files', logoPath: '/integrations/services/google-drive.svg' },
    { id: 'spreadsheet', name: 'Google Sheets', description: 'Spreadsheets', logoPath: '/integrations/services/google-sheets.svg' },
  ],
  configured: true,
  supportsOAuth: true,
};

function connection(overrides: Partial<ConnectionView> = {}): ConnectionView {
  return {
    id: 'conn-1',
    provider: 'google',
    providerName: 'Google',
    providerLogoPath: '/integrations/providers/google.svg',
    serviceId: 'storage',
    serviceName: 'Google Drive',
    serviceLogoPath: '/integrations/services/google-drive.svg',
    displayName: 'Owner',
    email: 'owner@gmail.com',
    scopeType: 'BUSINESS',
    storeId: null,
    storeName: null,
    status: 'ACTIVE',
    grantedScopes: ['openid', 'email'],
    expiresAt: null,
    lastVerifiedAt: stamp,
    connectedAt: stamp,
    lastError: null,
    ...overrides,
  };
}

const stores: ManageableStoreOption[] = [{ id: 'store-a', name: 'Alpha Store' }];

function renderManager(overrides: Partial<React.ComponentProps<typeof IntegrationsManager>> = {}) {
  return render(
    <IntegrationsManager
      providers={[google]}
      connections={[connection()]}
      manageableStores={stores}
      canManageBusiness
      activeStoreId="store-a"
      notice={null}
      {...overrides}
    />,
  );
}


/** jsdom's Location resists vi.spyOn; replace window.location wholesale. */
function stubLocationAssign() {
  const assign = vi.fn();
  const original = window.location;
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: {
      assign,
      href: original.href,
      origin: original.origin,
      pathname: original.pathname,
      search: original.search,
      hash: original.hash,
      protocol: original.protocol,
      host: original.host,
    },
  });
  return {
    assign,
    restore: () => Object.defineProperty(window, 'location', { configurable: true, value: original }),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  actions.beginBusinessConnectAction.mockResolvedValue({
    ok: true,
    data: { authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth?state=x' },
  });
  actions.beginStoreConnectAction.mockResolvedValue({
    ok: true,
    data: { authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth?state=y' },
  });
  actions.beginReauthorizeAction.mockResolvedValue({
    ok: true,
    data: { authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth?state=z' },
  });
  actions.testIntegrationConnectionAction.mockResolvedValue({
    ok: true,
    data: { status: 'ACTIVE', verifiedAt: stamp },
  });
  actions.disconnectIntegrationConnectionAction.mockResolvedValue({ ok: true, data: undefined });
});

afterEach(() => cleanup());

describe('IntegrationsManager', () => {
  it('renders provider, business and store sections with connection status', () => {
    renderManager({
      connections: [
        connection(),
        connection({ id: 'conn-2', scopeType: 'STORE', storeId: 'store-a', storeName: 'Alpha Store', displayName: 'Store Owner' }),
      ],
    });
    expect(screen.getByText('Business connections')).toBeTruthy();
    expect(screen.getByText('Store connections')).toBeTruthy();
    expect(screen.getAllByText(/owner@gmail\.com/).length).toBe(2);
    expect(screen.getByText('Store Owner')).toBeTruthy();
    expect(screen.getAllByText('Connected').length).toBe(2);
  });

  it('shows friendly notices and hides management without permission', () => {
    renderManager({ notice: { kind: 'connected' }, canManageBusiness: false, manageableStores: [] });
    expect(screen.getByText(/connected successfully/i)).toBeTruthy();
    // A view-only user gets no usable connect affordance.
    const connectButton = screen.getByRole('button', { name: /connect google drive/i });
    expect((connectButton as HTMLButtonElement).disabled).toBe(true);
  });

  it('starts a BUSINESS connect and redirects to the authorize URL', async () => {
    const { restore } = stubLocationAssign();
    renderManager();
    fireEvent.click(screen.getByRole('button', { name: /connect google drive/i }));
    // Dialog: business scope is the default; the provider defaults to Google.
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/available to every store/i)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: /continue to provider/i }));
    await waitFor(() => expect(actions.beginBusinessConnectAction).toHaveBeenCalledWith({ provider: 'google', serviceId: 'storage' }));
    await waitFor(() =>
      expect(window.location.href).toBe('https://accounts.google.com/o/oauth2/v2/auth?state=x'),
    );
    restore();
  });

  it('starts a STORE connect for the selected store only', async () => {
    const { restore } = stubLocationAssign();
    renderManager();
    fireEvent.click(screen.getByRole('button', { name: /connect google drive/i }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByLabelText(/specific store/i));
    fireEvent.click(within(dialog).getByRole('button', { name: /continue to provider/i }));
    await waitFor(() =>
      expect(actions.beginStoreConnectAction).toHaveBeenCalledWith({ provider: 'google', serviceId: 'storage', storeId: 'store-a' }),
    );
    restore();
  });

  it('tests a connection and surfaces the refreshed status', async () => {
    renderManager();
    fireEvent.click(screen.getByRole('button', { name: /test/i }));
    await waitFor(() => expect(actions.testIntegrationConnectionAction).toHaveBeenCalled());
    expect(actions.testIntegrationConnectionAction.mock.calls[0]?.[0]).toMatchObject({ connectionId: 'conn-1' });
  });

  it('disconnects only after inline confirmation', async () => {
    renderManager();
    fireEvent.click(screen.getByRole('button', { name: /disconnect/i }));
    expect(actions.disconnectIntegrationConnectionAction).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /confirm disconnect/i }));
    await waitFor(() => expect(actions.disconnectIntegrationConnectionAction).toHaveBeenCalled());
  });

  it('renders per-service cards with brand logos and no implied cross-connection', () => {
    renderManager();
    expect(screen.getAllByAltText('Google Drive logo').length).toBeGreaterThan(0);
    expect(screen.getAllByAltText('Google Sheets logo').length).toBeGreaterThan(0);
    expect(screen.getAllByAltText('Google logo').length).toBeGreaterThan(0);
    const driveLogo = screen.getAllByAltText('Google Drive logo')[0] as HTMLImageElement;
    expect(driveLogo.src).toContain('/integrations/services/google-drive.svg');
    // Only Drive is connected (default fixture): Sheets must not look connected.
    expect(screen.getByText('1 connected account')).toBeTruthy();
    expect(screen.getAllByText('Not connected')).toHaveLength(1);
    expect(screen.getByRole('button', { name: /connect google sheets/i })).toBeTruthy();
  });

  it('connects Sheets separately from Drive with its own scope dialog', async () => {
    const { restore } = stubLocationAssign();
    renderManager({ connections: [] });
    fireEvent.click(screen.getByRole('button', { name: /connect google sheets/i }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: /connect google sheets/i })).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: /continue to provider/i }));
    await waitFor(() =>
      expect(actions.beginBusinessConnectAction).toHaveBeenCalledWith({ provider: 'google', serviceId: 'spreadsheet' }),
    );
    restore();
  });
});
