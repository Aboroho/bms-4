import { describe, expect, it, vi } from 'vitest';
import { classifyMetaGraphError, createMetaGraphClient } from '@/features/communications/infrastructure/meta-graph';

/*
 * The Graph API adapter against MOCKED Meta responses — no network, no real
 * credentials. The version is supplied by configuration, conversation
 * resolution uses the official Page Conversations API and degrades to null
 * (never throws into callers) when the API refuses.
 */

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

type GraphTestError = Error & { metaGraphError?: { message: string; code: number | null } };

describe('Meta Graph client (mocked API)', () => {
  it('resolves the conversation ID through the Page Conversations API with the documented platform param', async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      expect(String(url)).toContain('/v27.0/111222333/conversations');
      expect(String(url)).toContain('user_id=psid-42');
      expect(String(url)).toContain('platform=messenger');
      return jsonResponse({ data: [{ id: 't_thread_1' }] });
    });
    const client = createMetaGraphClient('v27.0', fetchImpl);
    await expect(
      client.resolveConversationId({ pageId: '111222333', pageAccessToken: 'page-token', participantId: 'psid-42', platform: 'MESSENGER' }),
    ).resolves.toBe('t_thread_1');
  });

  it('uses the instagram platform value for Instagram conversations', async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      expect(String(url)).toContain('platform=instagram');
      return jsonResponse({ data: [{ id: 't_ig_thread' }] });
    });
    const client = createMetaGraphClient('v27.0', fetchImpl);
    await expect(
      client.resolveConversationId({ pageId: '111222333', pageAccessToken: 'page-token', participantId: 'igsid-42', platform: 'INSTAGRAM' }),
    ).resolves.toBe('t_ig_thread');
  });

  it('degrades to null when the Conversations API refuses (permission gap) — never throws', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ error: { message: '(#200) requires pages_messaging permission' } }, 403));
    const client = createMetaGraphClient('v27.0', fetchImpl);
    await expect(
      client.resolveConversationId({ pageId: '111222333', pageAccessToken: 'page-token', participantId: 'psid-42', platform: 'MESSENGER' }),
    ).resolves.toBeNull();
  });

  it('lists Page candidates with linked Instagram professional accounts', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        data: [
          {
            id: '111222333',
            name: 'Durponia BD',
            access_token: 'page-access-token-1',
            instagram_business_account: { id: '17841400000000000', username: 'durponia.bd', name: 'Durponia BD' },
          },
          { id: '444555666', name: 'Second Page', access_token: 'page-access-token-2' },
          { id: '999999999', name: 'No token — filtered out' },
        ],
      }),
    );
    const client = createMetaGraphClient('v27.0', fetchImpl);
    const result = await client.fetchPageCandidates('user-token');
    expect(result.truncated).toBe(false);
    // The tokenless Page is COUNTED, not silently dropped: the UI must be
    // able to say "Pages exist but none had a usable token" instead of the
    // misleading "Meta returned no Pages".
    expect(result.pagesWithoutToken).toBe(1);
    const candidates = result.candidates;
    expect(candidates).toHaveLength(2);
    expect(candidates[0]).toMatchObject({
      pageId: '111222333',
      name: 'Durponia BD',
      accessToken: 'page-access-token-1',
      instagramAccountId: '17841400000000000',
      instagramUsername: 'durponia.bd',
    });
    expect(candidates[1]!.instagramAccountId).toBeNull();
  });

  it('surfaces Graph API errors as clear errors without embedding the token in the message', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ error: { message: 'Invalid OAuth access token', code: 190 } }, 400));
    const client = createMetaGraphClient('v27.0', fetchImpl);
    const error = (await client
      .testConnection({ platform: 'MESSENGER', externalAccountId: '111222333', accessToken: 'super-secret-token' })
      .then(() => null)
      .catch((caught: GraphTestError) => caught)) as GraphTestError | null;
    expect(error).toBeInstanceOf(Error);
    expect(error?.message).toBe('Invalid OAuth access token');
    expect(error?.message).not.toContain('super-secret-token');
    expect(error?.metaGraphError?.code).toBe(190);
  });

  it('subscribes Page webhooks with the messaging fields and the Page token', async () => {
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      expect(String(url)).toContain('/111222333/subscribed_apps');
      expect(init?.method).toBe('POST');
      return jsonResponse({ success: true });
    });
    const client = createMetaGraphClient('v27.0', fetchImpl);
    await client.subscribePageWebhooks({ pageId: '111222333', pageAccessToken: 'page-token' });
    const [, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(String(init.body)).toContain('messages');
    expect(String(init.body)).toContain('message_echoes');
  });

  it('exchanges an OAuth code for a user token server-side', async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      expect(String(url)).toContain('/v27.0/oauth/access_token');
      expect(String(url)).toContain('client_secret=app-secret');
      return jsonResponse({ access_token: 'short-lived-user-token', token_type: 'bearer', expires_in: 5000 });
    });
    const client = createMetaGraphClient('v27.0', fetchImpl);
    const token = await client.exchangeCodeForToken({ code: 'code-1', appId: 'app-id', appSecret: 'app-secret', redirectUri: 'https://app.example/api/meta/oauth/callback' });
    expect(token.accessToken).toBe('short-lived-user-token');
    expect(token.expiresIn).toBe(5000);
  });

  it('captures Graph error subcode/type/trace for staff diagnostics (never the token)', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({ error: { message: 'Session expired', type: 'OAuthException', code: 190, error_subcode: 463, fbtrace_id: 'trace-xyz' } }, 400),
    );
    const client = createMetaGraphClient('v27.0', fetchImpl);
    const error = (await client
      .fetchPageCandidates('user-token-123')
      .then(() => null)
      .catch((caught: unknown) => caught)) as GraphTestError | null;
    expect(error?.metaGraphError?.code).toBe(190);
    expect((error?.metaGraphError as { subcode?: number } | undefined)?.subcode).toBe(463);
    expect((error?.metaGraphError as { errorType?: string } | undefined)?.errorType).toBe('OAuthException');
    expect((error?.metaGraphError as { fbtraceId?: string } | undefined)?.fbtraceId).toBe('trace-xyz');
    expect(error?.message).not.toContain('user-token-123');
  });

  it('reads Page details (name + linked Instagram) for the manual connection flow', async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      expect(String(url)).toContain('/v27.0/123456789012345?');
      expect(String(url)).toContain('instagram_business_account');
      return jsonResponse({
        id: '123456789012345',
        name: 'Manual Page',
        category: 'Shopping & retail',
        instagram_business_account: { id: '17841400000000001', username: 'manual.page', name: 'Manual Page' },
      });
    });
    const client = createMetaGraphClient('v27.0', fetchImpl);
    const details = await client.fetchPageDetails({ pageId: '123456789012345', pageAccessToken: 'page-token' });
    expect(details).toEqual({
      pageId: '123456789012345',
      name: 'Manual Page',
      category: 'Shopping & retail',
      instagramAccountId: '17841400000000001',
      instagramUsername: 'manual.page',
    });
  });

  it('debugs a token against the configured app without echoing it back', async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      expect(String(url)).toContain('/v27.0/debug_token?');
      expect(String(url)).toContain('input_token=page-token-abc');
      return jsonResponse({
        data: { app_id: '999111', is_valid: true, type: 'PAGE', scopes: ['pages_messaging', 'pages_manage_metadata'], expires_at: 4102444800, user_id: '555' },
      });
    });
    const client = createMetaGraphClient('v27.0', fetchImpl);
    const info = await client.debugToken({ appAccessToken: '999111|app-secret', inputToken: 'page-token-abc' });
    expect(info).toEqual({
      isValid: true,
      appId: '999111',
      type: 'PAGE',
      scopes: ['pages_messaging', 'pages_manage_metadata'],
      expiresAt: 4102444800,
      userId: '555',
    });
  });
});

describe('classifyMetaGraphError', () => {
  const err = (partial: Partial<{ code: number | null; subcode: number | null; errorType: string | null }>) => ({
    message: 'm',
    code: null,
    subcode: null,
    errorType: null,
    fbtraceId: null,
    ...partial,
  });

  it('recognizes expired/invalid login tokens', () => {
    expect(classifyMetaGraphError(err({ code: 190 }))).toBe('expired-token');
    expect(classifyMetaGraphError(err({ code: 190, subcode: 467 }))).toBe('expired-token');
    expect(classifyMetaGraphError(err({ code: 102 }))).toBe('expired-token');
  });

  it('recognizes permission refusals', () => {
    expect(classifyMetaGraphError(err({ code: 200 }))).toBe('permission');
    expect(classifyMetaGraphError(err({ code: 10 }))).toBe('permission');
    expect(classifyMetaGraphError(err({ code: 294 }))).toBe('permission');
  });

  it('falls back to other (keeping Meta’s own message) for unknown errors', () => {
    expect(classifyMetaGraphError(err({ code: 803 }))).toBe('other');
    expect(classifyMetaGraphError(err({ code: 100, errorType: 'GraphMethodException' }))).toBe('other');
    expect(classifyMetaGraphError(null)).toBe('other');
    expect(classifyMetaGraphError(undefined)).toBe('other');
  });
});

describe('Graph client — history sync and WhatsApp operations (mocked API, regression for v27.0)', () => {
  it('fetches one page of conversation messages with pagination cursors', async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      expect(String(url)).toContain('/v27.0/t_thread_1/messages');
      expect(String(url)).toContain('limit=25');
      expect(String(url)).toContain('before=cursor-abc');
      return jsonResponse({
        data: [
          {
            id: 'm_h1',
            created_time: '2026-12-20T10:00:00+0000',
            from: { id: 'psid-1' },
            to: { data: [{ id: '111222333' }] },
            message: 'Historical hello',
          },
        ],
        paging: { cursors: { before: 'cursor-older', after: 'cursor-newer' } },
      });
    });
    const client = createMetaGraphClient('v27.0', fetchImpl);
    const page = await client.fetchConversationMessages({ conversationId: 't_thread_1', accessToken: 'page-token', limit: 25, beforeCursor: 'cursor-abc' });
    expect(page.messages).toHaveLength(1);
    expect(page.messages[0]).toMatchObject({ id: 'm_h1', senderExternalId: 'psid-1', recipientExternalId: '111222333', text: 'Historical hello' });
    expect(page.beforeCursor).toBe('cursor-older');
  });

  it('verifies a WhatsApp phone number and subscribes the app to the WABA webhooks', async () => {
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).includes('/109876/conversations')) throw new Error('unexpected');
      if ((init?.method ?? 'GET') === 'POST') {
        expect(String(url)).toContain('/v27.0/waba-555/subscribed_apps');
        return jsonResponse({ success: true });
      }
      expect(String(url)).toContain('/v27.0/109876');
      return jsonResponse({ display_phone_number: '8801700000000', verified_name: 'Durponia BD' });
    });
    const client = createMetaGraphClient('v27.0', fetchImpl);
    const verified = await client.verifyWhatsAppNumber({ phoneNumberId: '109876', accessToken: 'wa-token' });
    expect(verified).toEqual({ displayPhoneNumber: '8801700000000', verifiedName: 'Durponia BD' });
    await client.subscribeWabaWebhooks({ wabaId: 'waba-555', accessToken: 'wa-token' });
  });
});
