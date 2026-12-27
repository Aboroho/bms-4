import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn(), message: vi.fn() } }));

type ManualInput = { pageId: string; accessToken: string; displayName?: string; connectInstagram?: boolean };
type WhatsAppTestInput = { accountId: string; recipientPhone: string; templateName: string; templateLanguage?: string };

const manualAction = vi.fn(async (_input: ManualInput) => ({
  ok: true as const,
  data: {
    accountId: 'acc-1',
    displayName: 'Manual Page',
    webhookStatus: 'ok' as const,
    webhookLastError: null,
    instagramAccountId: null,
    instagramConnected: false,
  },
}));
const whatsappTestAction = vi.fn(async (_input: WhatsAppTestInput) => ({
  ok: true as const,
  data: { messageId: 'wamid.test1', detail: 'Meta accepted the test template. Acceptance is NOT proof of delivery.' },
}));

vi.mock('@/features/communications/server/actions', () => ({
  connectMetaPageManuallyAction: (input: ManualInput) => manualAction(input),
  connectSelectedMetaAccountsAction: vi.fn(async () => ({ ok: true, data: { connected: 0, refreshed: 0 } })),
  connectWhatsAppAccountAction: vi.fn(async () => ({ ok: true, data: undefined })),
  disconnectMetaAccountAction: vi.fn(async () => ({ ok: true, data: undefined })),
  retryMetaWebhookSubscriptionAction: vi.fn(async () => ({ ok: true, data: { ok: true, detail: 'verified' } })),
  sendWhatsAppTestMessageAction: (input: WhatsAppTestInput) => whatsappTestAction(input),
  testMetaAccountAction: vi.fn(async () => ({ ok: true, data: { ok: true, detail: 'working' } })),
  updateMetaAccountAction: vi.fn(async () => ({ ok: true, data: undefined })),
}));

import { MetaSettingsPanel, type WebhookDeliveryInfo } from '@/features/communications/ui/components/meta-settings-panel';
import type { CommunicationAccountView } from '@/features/communications/shared';

/*
 * Meta settings panel states that operators must be able to tell apart:
 * OAuth load failures vs "no Pages" vs "Pages without usable tokens",
 * manual Page connection (token cleared from the DOM), webhook POST
 * diagnostics vs the GET handshake, and the explicit WhatsApp test send.
 * Server actions are mocked — this file asserts rendering + interaction
 * contracts only.
 */

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function accountView(overrides: Partial<CommunicationAccountView> = {}): CommunicationAccountView {
  return {
    id: 'acc-wa',
    storeId: 'store-1',
    platform: 'WHATSAPP',
    externalAccountId: '109876543210987',
    displayName: 'Store WhatsApp',
    facebookPageId: null,
    instagramAccountId: null,
    metaBusinessId: null,
    status: 'CONNECTED',
    tokenStatus: 'valid',
    credentialsConfigured: true,
    credentialsMask: '••••1234',
    lastVerifiedAt: '2026-12-20T10:00:00.000Z',
    lastError: null,
    webhookStatus: 'ok',
    webhookLastError: null,
    webhookVerifiedAt: '2026-12-20T10:00:00.000Z',
    readiness: 'ready',
    createdAt: '2026-12-20T09:00:00.000Z',
    ...overrides,
  };
}

function renderPanel(overrides: Partial<React.ComponentProps<typeof MetaSettingsPanel>> = {}) {
  const props: React.ComponentProps<typeof MetaSettingsPanel> = {
    storeId: 'store-1',
    canManage: true,
    appConfigured: true,
    missingEnv: [],
    encryptionReady: true,
    graphApiVersion: 'v27.0',
    oauthAvailable: true,
    webhook: { callbackUrl: 'https://example.com/api/webhooks/meta/messaging', path: '/api/webhooks/meta/messaging', warnings: [] },
    webhookVerifiedAt: null,
    webhookDelivery: null,
    accounts: [],
    pendingLoad: null,
    initialError: null,
    ...overrides,
  };
  return render(<MetaSettingsPanel {...props} />);
}

describe('manual Facebook Page connection card', () => {
  it('renders the manual form, submits Page ID + token to the server action, and clears the token field', async () => {
    renderPanel();
    expect(screen.getByText('Connect a Facebook Page manually')).toBeInTheDocument();
    const tokenInput = screen.getByLabelText('Page access token') as HTMLInputElement;
    expect(tokenInput.type).toBe('password');

    fireEvent.change(screen.getByLabelText('Facebook Page ID'), { target: { value: '123456789012345' } });
    fireEvent.change(tokenInput, { target: { value: 'page-token-secret' } });
    fireEvent.click(screen.getByText('Connect Page manually'));

    await waitFor(() => expect(manualAction).toHaveBeenCalledTimes(1));
    expect(manualAction.mock.calls[0]![0]).toMatchObject({ pageId: '123456789012345', accessToken: 'page-token-secret' });
    // The token does not linger in the DOM after submit.
    await waitFor(() => expect(tokenInput.value).toBe(''));
  });

  it('disables manual connection with an explanation when the Meta app is not configured', () => {
    renderPanel({ appConfigured: false });
    expect(screen.getByText('Connect Page manually')).toBeDisabled();
    expect(screen.getByText(/cannot be verified against this app yet/)).toBeInTheDocument();
  });
});

describe('OAuth candidate load states', () => {
  it('shows the classified error (expired login) — never “Meta returned no Pages” for an API failure', () => {
    renderPanel({
      pendingLoad: {
        status: 'error',
        kind: 'expired-token',
        message: 'Your Facebook login token has expired or was rejected by Meta, so BMS could not list the Pages this login can access.',
      },
    });
    expect(screen.getByText('Facebook connection needs attention')).toBeInTheDocument();
    expect(screen.getByText(/login token has expired/)).toBeInTheDocument();
    expect(screen.queryByText(/Meta returned no Pages/)).not.toBeInTheDocument();
  });

  it('distinguishes Pages WITHOUT usable tokens from genuinely no Pages', () => {
    renderPanel({ pendingLoad: { status: 'ready', candidates: [], truncated: false, pagesWithoutToken: 2 } });
    expect(screen.getByText(/Meta DID return 2 Pages/)).toBeInTheDocument();
    expect(screen.getByText(/none of them included a usable Page access token/)).toBeInTheDocument();
  });

  it('says “no Pages” only when Meta really returned none', () => {
    renderPanel({ pendingLoad: { status: 'ready', candidates: [], truncated: false, pagesWithoutToken: 0 } });
    expect(screen.getByText(/Meta returned no Pages for this login/)).toBeInTheDocument();
  });
});

describe('webhook POST diagnostics', () => {
  it('explains that no POST has arrived yet and that GET verification is not delivery proof', () => {
    renderPanel({ webhookDelivery: null });
    expect(screen.getByText('Latest webhook POST delivery')).toBeInTheDocument();
    expect(screen.getByText(/No webhook POST has been received yet/)).toBeInTheDocument();
    expect(screen.getByText(/does NOT prove message deliveries arrive/)).toBeInTheDocument();
  });

  it('surfaces invalid-signature diagnostics with the META_APP_SECRET hint', () => {
    const delivery: WebhookDeliveryInfo = {
      at: '2026-12-20T11:00:00.000Z',
      object: null,
      stage: 'signature',
      signatureValid: false,
      phoneNumberMatched: null,
      incoming: 0,
      statuses: 0,
      ignored: 0,
      stored: 0,
      duplicates: 0,
      unknownAccounts: 0,
      statusUpdates: 0,
      persistence: 'not-attempted',
      error: 'X-Hub-Signature-256 did not verify against META_APP_SECRET.',
    };
    renderPanel({ webhookDelivery: delivery });
    expect(screen.getByText(/INVALID — Meta’s deliveries are being rejected/)).toBeInTheDocument();
    expect(screen.getAllByText(/META_APP_SECRET/).length).toBeGreaterThan(0);
  });
});

describe('WhatsApp test-send form', () => {
  it('renders for a WhatsApp account and calls the explicit test action with the entered values', async () => {
    renderPanel({ accounts: [accountView()] });
    fireEvent.change(screen.getByLabelText('Test recipient phone (with country code)'), { target: { value: '+8801700000000' } });
    fireEvent.change(screen.getByLabelText('Approved template name'), { target: { value: 'order_update' } });
    fireEvent.click(screen.getByText('Send test template'));
    await waitFor(() => expect(whatsappTestAction).toHaveBeenCalledTimes(1));
    expect(whatsappTestAction.mock.calls[0]![0]).toMatchObject({
      accountId: 'acc-wa',
      recipientPhone: '+8801700000000',
      templateName: 'order_update',
      templateLanguage: 'en',
    });
    expect(screen.getByText(/nothing is sent automatically/)).toBeInTheDocument();
  });

  it('does not render the test-send form for non-WhatsApp accounts', () => {
    renderPanel({ accounts: [accountView({ id: 'acc-msg', platform: 'MESSENGER', externalAccountId: '111222333' })] });
    expect(screen.queryByLabelText('Test recipient phone (with country code)')).not.toBeInTheDocument();
  });
});
