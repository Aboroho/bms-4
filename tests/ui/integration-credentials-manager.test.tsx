import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import { IntegrationCredentialsManager } from '@/features/integrations/ui/components/integration-credentials-manager';
import type { ProviderCredentialView } from '@/features/integrations/shared';

const actions = vi.hoisted(() => ({
  clearProviderCredentialsAction: vi.fn(),
  saveProviderCredentialsAction: vi.fn(),
  testProviderCredentialsAction: vi.fn(),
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
  usePathname: () => '/admin/integration-credentials',
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() } }));

const stamp = '2026-01-01T00:00:00.000Z';

function googleView(overrides: Partial<ProviderCredentialView> = {}): ProviderCredentialView {
  return {
    provider: 'google',
    providerName: 'Google',
    description: 'Google Drive and Sheets',
    logoPath: '/integrations/providers/google.svg',
    oauthConfig: {
      title: 'Google OAuth configuration',
      redirectUri: 'https://bms.example.com/api/integrations/google/callback',
      source: 'PUBLIC_BASE_URL',
      valid: true,
      problems: [],
      instructions: ['Add the redirect URI above under Authorized redirect URIs.'],
    },
    configured: true,
    updatedAt: stamp,
    unreadable: false,
    fields: [
      { key: 'clientId', label: 'OAuth Client ID', type: 'text', secret: false, required: true, configured: true, value: 'test-client-id' },
      { key: 'clientSecret', label: 'OAuth Client Secret', type: 'secret', secret: true, required: true, configured: true, value: null },
      { key: 'apiKey', label: 'API Key (optional)', type: 'secret', secret: true, required: false, configured: false, value: null },
    ],
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  actions.saveProviderCredentialsAction.mockResolvedValue({ ok: true, data: googleView() });
  actions.testProviderCredentialsAction.mockResolvedValue({
    ok: true,
    data: { configured: true, problems: [] },
  });
  actions.clearProviderCredentialsAction.mockResolvedValue({ ok: true, data: undefined });
});

afterEach(() => cleanup());

describe('IntegrationCredentialsManager', () => {
  it('renders generated fields with secrets write-only and masked', () => {
    render(<IntegrationCredentialsManager views={[googleView()]} />);
    const clientId = screen.getByLabelText(/oauth client id/i) as HTMLInputElement;
    const clientSecret = screen.getByLabelText(/oauth client secret/i) as HTMLInputElement;
    expect(clientId.value).toBe('test-client-id');
    // Secret values never round-trip: the input starts blank with a keep hint.
    expect(clientSecret.value).toBe('');
    expect(clientSecret.placeholder).toContain('leave blank to keep');
    expect(clientSecret.type).toBe('password');
    expect(screen.getByText(/a value is saved\. Enter a new one only to rotate it/i)).toBeTruthy();
    expect(screen.getByText(/never shown again after saving/i)).toBeTruthy();
  });

  it('saves blank secrets as blank (preserve) and typed secrets as rotations', async () => {
    render(<IntegrationCredentialsManager views={[googleView()]} />);
    fireEvent.click(screen.getByRole('button', { name: /save credentials/i }));
    await waitFor(() => expect(actions.saveProviderCredentialsAction).toHaveBeenCalled());
    expect(actions.saveProviderCredentialsAction.mock.calls[0]?.[0]).toMatchObject({
      provider: 'google',
      values: { clientId: 'test-client-id', clientSecret: '' },
    });

    vi.clearAllMocks();
    actions.saveProviderCredentialsAction.mockResolvedValue({ ok: true, data: googleView() });
    const clientSecret = screen.getByLabelText(/oauth client secret/i);
    fireEvent.change(clientSecret, { target: { value: 'rotated-secret' } });
    fireEvent.click(screen.getByRole('button', { name: /save credentials/i }));
    await waitFor(() => expect(actions.saveProviderCredentialsAction).toHaveBeenCalled());
    expect(actions.saveProviderCredentialsAction.mock.calls[0]?.[0]).toMatchObject({
      values: { clientSecret: 'rotated-secret' },
    });
  });

  it('surfaces server field errors inline', async () => {
    actions.saveProviderCredentialsAction.mockResolvedValue({
      ok: false,
      error: 'Some fields need attention.',
      fieldErrors: { clientSecret: ['OAuth Client Secret is required.'] },
    });
    render(<IntegrationCredentialsManager views={[googleView({ configured: false })]} />);
    fireEvent.click(screen.getByRole('button', { name: /save credentials/i }));
    await waitFor(() => expect(screen.getByText('OAuth Client Secret is required.')).toBeTruthy());
  });

  it('tests configuration and lists problems', async () => {
    actions.testProviderCredentialsAction.mockResolvedValue({
      ok: true,
      data: { configured: false, problems: ['OAuth Client Secret is not set.'] },
    });
    render(<IntegrationCredentialsManager views={[googleView()]} />);
    fireEvent.click(screen.getByRole('button', { name: /test configuration/i }));
    await waitFor(() => expect(screen.getByText('OAuth Client Secret is not set.')).toBeTruthy());
  });

  it('clears only after confirmation', async () => {
    render(<IntegrationCredentialsManager views={[googleView()]} />);
    fireEvent.click(screen.getByRole('button', { name: /^clear$/i }));
    expect(actions.clearProviderCredentialsAction).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /confirm clear/i }));
    await waitFor(() => expect(actions.clearProviderCredentialsAction).toHaveBeenCalledWith({ provider: 'google' }));
  });

  it('warns when stored values are unreadable', () => {
    render(<IntegrationCredentialsManager views={[googleView({ unreadable: true, configured: false })]} />);
    expect(screen.getByText(/cannot be decrypted with the server/i)).toBeTruthy();
  });

  it('shows the exact OAuth redirect URI with its source and a copy button', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
    render(<IntegrationCredentialsManager views={[googleView()]} />);
    expect(screen.getByText('Google OAuth configuration')).toBeTruthy();
    expect(screen.getByText('https://bms.example.com/api/integrations/google/callback')).toBeTruthy();
    expect(screen.getByText(/from PUBLIC_BASE_URL/i)).toBeTruthy();
    expect(screen.getAllByAltText('Google logo').length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: /copy/i }));
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith('https://bms.example.com/api/integrations/google/callback'),
    );
  });

  it('shows blocking problems (naming the variable to fix) when OAuth is misconfigured', () => {
    render(
      <IntegrationCredentialsManager
        views={[
          googleView({
            oauthConfig: {
              title: 'Google OAuth configuration',
              redirectUri: null,
              source: null,
              valid: false,
              problems: ['PUBLIC_BASE_URL is not set. Set PUBLIC_BASE_URL in the deployment environment (Dokploy).'],
              instructions: [],
            },
          }),
        ]}
      />,
    );
    expect(screen.getByText(/OAuth cannot start until this is fixed/i)).toBeTruthy();
    expect(screen.getByText(/PUBLIC_BASE_URL is not set/i)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /copy/i })).toBeNull();
  });
});
