import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { toast } from 'sonner';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn(), message: vi.fn() } }));

type ManualInput = { pageId: string; accessToken: string; displayName?: string; connectInstagram?: boolean };
type WhatsAppTestInput = { accountId: string; recipientPhone: string; templateName: string; templateLanguage?: string };

const manualAction = vi.fn<(input: ManualInput) => Promise<{ ok: true; data: { accountId: string; displayName: string; webhookStatus: 'ok'; webhookLastError: null; instagramAccountId: null; instagramConnected: boolean } }>>(async () => ({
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
const whatsappTestAction = vi.fn<(input: WhatsAppTestInput) => Promise<{ ok: true; data: { messageId: string; detail: string } }>>(async () => ({
  ok: true as const,
  data: { messageId: 'wamid.test1', detail: 'Meta accepted the test template. Acceptance is NOT proof of delivery.' },
}));
const removeAction = vi.fn<(input: { accountId: string }) => Promise<{ ok: true; data: undefined } | { ok: false; error: string }>>(async () => ({ ok: true, data: undefined }));
const updateAction = vi.fn<(input: { accountId: string; metaBusinessId?: string | null }) => Promise<{ ok: true; data: undefined }>>(async () => ({ ok: true as const, data: undefined }));

vi.mock('@/features/communications/server/actions', () => ({
  connectMetaPageManuallyAction: (input: ManualInput) => manualAction(input),
  connectSelectedMetaAccountsAction: vi.fn(async () => ({ ok: true, data: { connected: 0, refreshed: 0 } })),
  connectWhatsAppAccountAction: vi.fn(async () => ({ ok: true, data: undefined })),
  disconnectMetaAccountAction: vi.fn(async () => ({ ok: true, data: undefined })),
  removeMetaAccountAction: (input: { accountId: string }) => removeAction(input),
  retryMetaWebhookSubscriptionAction: vi.fn(async () => ({ ok: true, data: { ok: true, detail: 'verified' } })),
  sendWhatsAppTestMessageAction: (input: WhatsAppTestInput) => whatsappTestAction(input),
  testMetaAccountAction: vi.fn(async () => ({ ok: true, data: { ok: true, detail: 'working' } })),
  updateMetaAccountAction: (input: { accountId: string; metaBusinessId?: string | null }) => updateAction(input),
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

/** The manual/WhatsApp connection methods live behind "More ways to connect". */
function expandMoreWaysToConnect() {
  fireEvent.click(screen.getByRole('button', { name: /More ways to connect/ }));
}
/** Webhook diagnostics live behind "Advanced setup & diagnostics". */
function expandAdvancedDiagnostics() {
  fireEvent.click(screen.getByRole('button', { name: /Advanced setup & diagnostics/ }));
}
/** Per-account credential/Business-ID/test details live behind "Details & settings". */
function expandAccountDetails() {
  fireEvent.click(screen.getByRole('button', { name: /Details & settings/ }));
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
    expandMoreWaysToConnect();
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
    expandMoreWaysToConnect();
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
    expandAdvancedDiagnostics();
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
    expandAdvancedDiagnostics();
    expect(screen.getByText(/INVALID — Meta’s deliveries are being rejected/)).toBeInTheDocument();
    expect(screen.getAllByText(/META_APP_SECRET/).length).toBeGreaterThan(0);
  });
});

describe('WhatsApp test-send form', () => {
  it('renders for a WhatsApp account and calls the explicit test action with the entered values', async () => {
    renderPanel({ accounts: [accountView()] });
    expandAccountDetails();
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

describe('simplified settings layout', () => {
  it('shows connected accounts and the primary connect action first; verbose diagnostics stay folded away', () => {
    renderPanel({
      accounts: [accountView({ id: 'acc-msg', platform: 'MESSENGER', displayName: 'Durponia BD', externalAccountId: '111222333', metaBusinessId: '1029384756' })],
    });
    // Primary view: account + prominent OAuth connect.
    expect(screen.getByText('Connected accounts')).toBeInTheDocument();
    expect(screen.getByText('Durponia BD')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Connect account/ })).toBeInTheDocument();
    // Verbose setup/diagnostics are NOT in the normal view…
    expect(screen.queryByText('Latest webhook POST delivery')).not.toBeInTheDocument();
    expect(screen.queryByText(/Configure in the Meta Developer Dashboard/)).not.toBeInTheDocument();
    expect(screen.queryByText('Connect a Facebook Page manually')).not.toBeInTheDocument();
    // …but remain one click away.
    expandAdvancedDiagnostics();
    expect(screen.getByText('Latest webhook POST delivery')).toBeInTheDocument();
    expect(screen.getByText(/Configure in the Meta Developer Dashboard/)).toBeInTheDocument();
    expect(screen.getByText(/Webhook callback URL/)).toBeInTheDocument();
  });

  it('keeps manual Page and WhatsApp connection available under “More ways to connect”', () => {
    renderPanel();
    expandMoreWaysToConnect();
    expect(screen.getByText('Connect a Facebook Page manually')).toBeInTheDocument();
    expect(screen.getByText('Connect a WhatsApp number (Cloud API)')).toBeInTheDocument();
    expect(screen.getByLabelText('Facebook Page ID')).toBeInTheDocument();
    expect(screen.getByLabelText('WhatsApp Business Account ID')).toBeInTheDocument();
  });

  it('flags a Messenger/Instagram account with no Business ID in its compact row', () => {
    renderPanel({
      accounts: [accountView({ id: 'acc-msg', platform: 'MESSENGER', displayName: 'NoBiz Page', metaBusinessId: null })],
    });
    expect(screen.getByText(/Business ID not set/)).toBeInTheDocument();
  });
});

describe('account actions: disconnect vs remove', () => {
  it('a connected account offers Disconnect (never Remove)', () => {
    renderPanel({ accounts: [accountView({ id: 'acc-msg', platform: 'MESSENGER', status: 'CONNECTED', readiness: 'ready' })] });
    expect(screen.getByText('Disconnect')).toBeInTheDocument();
    expect(screen.queryByText('Remove from settings')).not.toBeInTheDocument();
  });

  it('a disconnected account offers Remove from settings behind a confirmation, then calls the action', async () => {
    renderPanel({
      accounts: [accountView({ id: 'acc-msg', platform: 'MESSENGER', displayName: 'Old Page', status: 'DISCONNECTED', readiness: 'disconnected', credentialsConfigured: false })],
    });
    expect(screen.queryByText('Disconnect')).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('Remove from settings'));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(/Remove .* from settings\?/)).toBeInTheDocument();
    expect(within(dialog).getByText(/nothing is deleted/)).toBeInTheDocument();
    // Cancelling must not call the action.
    fireEvent.click(within(dialog).getByText('Cancel'));
    expect(removeAction).not.toHaveBeenCalled();
    // Confirming calls it once with the account id.
    fireEvent.click(screen.getByText('Remove from settings'));
    const dialog2 = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog2).getByText('Remove from settings'));
    await waitFor(() => expect(removeAction).toHaveBeenCalledTimes(1));
    expect(removeAction.mock.calls[0]![0]).toEqual({ accountId: 'acc-msg' });
  });

  it('surfaces a failed removal as an understandable error toast', async () => {
    removeAction.mockResolvedValueOnce({ ok: false as const, error: 'Only a disconnected account can be removed from settings.' });
    renderPanel({
      accounts: [accountView({ id: 'acc-x', platform: 'MESSENGER', status: 'DISCONNECTED', readiness: 'disconnected', credentialsConfigured: false })],
    });
    fireEvent.click(screen.getByText('Remove from settings'));
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByText('Remove from settings'));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('Only a disconnected account')));
  });
});

describe('per-account Business ID editing (in details)', () => {
  it('keeps the Meta Business ID editable under Details & settings', async () => {
    renderPanel({
      accounts: [accountView({ id: 'acc-msg', platform: 'MESSENGER', metaBusinessId: '111000111', status: 'CONNECTED' })],
    });
    // Not in the compact row as an editable field.
    expect(screen.queryByLabelText('Meta Business ID (for direct inbox links)')).not.toBeInTheDocument();
    expandAccountDetails();
    const input = screen.getByLabelText('Meta Business ID (for direct inbox links)') as HTMLInputElement;
    expect(input.value).toBe('111000111');
    fireEvent.change(input, { target: { value: '1029384756' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(updateAction).toHaveBeenCalledTimes(1));
    expect(updateAction.mock.calls[0]![0]).toEqual({ accountId: 'acc-msg', metaBusinessId: '1029384756' });
  });
});
