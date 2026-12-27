import { describe, expect, it, vi } from 'vitest';
import { createMetaGraphClient } from '@/features/communications/infrastructure/meta-graph';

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
