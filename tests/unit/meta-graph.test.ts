import { describe, expect, it, vi } from 'vitest';
import { classifyMetaGraphError, createMetaGraphClient } from '@/features/communications/infrastructure/meta-graph';

/*
 * The Graph API adapter against MOCKED Meta responses — no network, no real
 * credentials. The version is supplied by configuration, conversation
 * resolution uses the official Page Conversations API and reports a
 * STRUCTURED outcome (empty list vs refusal told apart, never throws into
 * callers), the Messenger User Profile API is parsed leniently (never
 * fabricated), and Page displays carry the owning Business ID when Meta
 * returns the `business{id}` expansion.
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
      expect(String(url)).toContain('access_token=page-token');
      return jsonResponse({ data: [{ id: 't_thread_1' }] });
    });
    const client = createMetaGraphClient('v27.0', fetchImpl);
    await expect(
      client.resolveConversationId({ pageId: '111222333', pageAccessToken: 'page-token', participantId: 'psid-42', platform: 'MESSENGER' }),
    ).resolves.toEqual({ conversationId: 't_thread_1', metaInboxSelectedItemId: null, error: null });
  });

  it('uses the instagram platform value for Instagram conversations', async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      expect(String(url)).toContain('platform=instagram');
      return jsonResponse({ data: [{ id: 't_ig_thread' }] });
    });
    const client = createMetaGraphClient('v27.0', fetchImpl);
    await expect(
      client.resolveConversationId({ pageId: '111222333', pageAccessToken: 'page-token', participantId: 'igsid-42', platform: 'INSTAGRAM' }),
    ).resolves.toEqual({ conversationId: 't_ig_thread', metaInboxSelectedItemId: null, error: null });
  });

  it('distinguishes an empty listing (no thread) from an API refusal — never throws either way', async () => {
    const emptyClient = createMetaGraphClient('v27.0', vi.fn(async () => jsonResponse({ data: [] })));
    await expect(
      emptyClient.resolveConversationId({ pageId: '111222333', pageAccessToken: 'page-token', participantId: 'psid-42', platform: 'MESSENGER' }),
    ).resolves.toEqual({ conversationId: null, metaInboxSelectedItemId: null, error: null });

    const refusingClient = createMetaGraphClient(
      'v27.0',
      vi.fn(async () =>
        jsonResponse({ error: { message: '(#200) requires pages_messaging permission', code: 200, error_subcode: 18000, fbtrace_id: 'trace-thread' } }, 403),
      ),
    );
    const refused = await refusingClient.resolveConversationId({
      pageId: '111222333',
      pageAccessToken: 'page-token',
      participantId: 'psid-42',
      platform: 'MESSENGER',
    });
    expect(refused.conversationId).toBeNull();
    expect(refused.error).toMatchObject({ code: 200, subcode: 18000, fbtraceId: 'trace-thread' });
    expect(refused.error?.message).not.toContain('page-token');
  });

  it('never accepts the participant PSID or the Page ID as a thread result (selected_item_id must be a real thread)', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({ data: [{ id: 'psid-42' }, { id: '111222333' }, { id: 't_real_thread' }] }),
    );
    const client = createMetaGraphClient('v27.0', fetchImpl);
    await expect(
      client.resolveConversationId({ pageId: '111222333', pageAccessToken: 'page-token', participantId: 'psid-42', platform: 'MESSENGER' }),
    ).resolves.toEqual({ conversationId: 't_real_thread', metaInboxSelectedItemId: null, error: null });

    const onlyPsid = createMetaGraphClient('v27.0', vi.fn(async () => jsonResponse({ data: [{ id: 'psid-42' }] })));
    await expect(
      onlyPsid.resolveConversationId({ pageId: '111222333', pageAccessToken: 'page-token', participantId: 'psid-42', platform: 'MESSENGER' }),
    ).resolves.toEqual({ conversationId: null, metaInboxSelectedItemId: null, error: null });
  });

  it('extracts the Business Suite item id from the entry link — separately from the Graph conversation id', async () => {
    // Realistic Page Conversations response shape: the Graph conversation ID
    // stays available for API calls, and the inbox item ID comes ONLY from
    // the link's /inbox/{id}/ segment.
    const client = createMetaGraphClient(
      'v27.0',
      vi.fn(async () =>
        jsonResponse({
          data: [
            {
              id: 't_1653201599299320',
              snippet: 'Hi there',
              participants: { data: [{ id: 'psid-42' }] },
              link: '/DurponiaBD/inbox/61595951237043/',
            },
          ],
        }),
      ),
    );
    await expect(
      client.resolveConversationId({ pageId: '111222333', pageAccessToken: 'page-token', participantId: 'psid-42', platform: 'MESSENGER' }),
    ).resolves.toEqual({ conversationId: 't_1653201599299320', metaInboxSelectedItemId: '61595951237043', error: null });

    // An absolute facebook.com link extracts identically.
    const absolute = createMetaGraphClient(
      'v27.0',
      vi.fn(async () => jsonResponse({ data: [{ id: 't_1653201599299320', link: 'https://www.facebook.com/DurponiaBD/inbox/61595951237043/' }] })),
    );
    expect(
      (await absolute.resolveConversationId({ pageId: '111222333', pageAccessToken: 'page-token', participantId: 'psid-42', platform: 'MESSENGER' }))
        .metaInboxSelectedItemId,
    ).toBe('61595951237043');
  });

  it('leaves the item id null when the link is missing, malformed, foreign, or echoes the Page/PSID', async () => {
    const cases: unknown[][] = [
      [{ id: 't_1' }], // no link at all — Meta does not always return one
      [{ id: 't_1', link: 'https://example.com/Page/inbox/61595951237043/' }], // foreign host
      [{ id: 't_1', link: '/Page/inbox/not-a-number/' }],
      [{ id: 't_1', link: '/Page/inbox/111222333/' }], // the Page ID itself
      [{ id: 't_1', link: 42 }], // non-string link
    ];
    for (const data of cases) {
      const client = createMetaGraphClient('v27.0', vi.fn(async () => jsonResponse({ data })));
      const resolved = await client.resolveConversationId({
        pageId: '111222333',
        pageAccessToken: 'page-token',
        participantId: 'psid-42',
        platform: 'MESSENGER',
      });
      // The Graph conversation ID is still resolved for API use...
      expect(resolved.conversationId).toBe('t_1');
      // ...but no Business Suite item ID is ever fabricated from it.
      expect(resolved.metaInboxSelectedItemId).toBeNull();
    }

    // Instagram never produces a Messenger item ID, even from an inbox-shaped link.
    const ig = createMetaGraphClient(
      'v27.0',
      vi.fn(async () => jsonResponse({ data: [{ id: 't_ig_1', link: '/SomePage/inbox/61595951237043/' }] })),
    );
    const igResolved = await ig.resolveConversationId({
      pageId: '111222333',
      pageAccessToken: 'page-token',
      participantId: 'igsid-42',
      platform: 'INSTAGRAM',
    });
    expect(igResolved.conversationId).toBe('t_ig_1');
    expect(igResolved.metaInboxSelectedItemId).toBeNull();
  });

  it('lists Page candidates with linked Instagram professional accounts', async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      // The business expansion is requested (best-effort discovery of the
      // owning Business Manager for scoped inbox links).
      expect(decodeURIComponent(String(url))).toContain('business{id,name}');
      return jsonResponse({
        data: [
          {
            id: '111222333',
            name: 'Durponia BD',
            access_token: 'page-access-token-1',
            instagram_business_account: { id: '17841400000000000', username: 'durponia.bd', name: 'Durponia BD' },
            business: { id: '1029384756', name: 'Durponia Business' },
          },
          { id: '444555666', name: 'Second Page', access_token: 'page-access-token-2' },
          { id: '999999999', name: 'No token — filtered out' },
        ],
      });
    });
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
      businessId: '1029384756',
    });
    expect(candidates[1]!.instagramAccountId).toBeNull();
    // Meta did not return a business for this Page — null, never invented.
    expect(candidates[1]!.businessId).toBeNull();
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

  it('reads Page details (name + linked Instagram + owning business) for the manual connection flow', async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      expect(String(url)).toContain('/v27.0/123456789012345?');
      expect(String(url)).toContain('instagram_business_account');
      expect(decodeURIComponent(String(url))).toContain('business{id,name}');
      return jsonResponse({
        id: '123456789012345',
        name: 'Manual Page',
        category: 'Shopping & retail',
        instagram_business_account: { id: '17841400000000001', username: 'manual.page', name: 'Manual Page' },
        business: { id: '9988776655', name: 'Manual Business' },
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
      businessId: '9988776655',
    });

    // No business expansion in the response → null (callers keep any saved/manual ID).
    const noBusiness = createMetaGraphClient('v27.0', vi.fn(async () => jsonResponse({ id: '123456789012345', name: 'Manual Page', category: null })));
    expect((await noBusiness.fetchPageDetails({ pageId: '123456789012345', pageAccessToken: 'page-token' })).businessId).toBeNull();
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

describe('Messenger User Profile API (mocked API)', () => {
  it('fetches first/last/full name for a PSID with the Page token and the documented fields', async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      expect(String(url)).toContain('/v27.0/psid-99?');
      expect(decodeURIComponent(String(url))).toContain('fields=first_name,last_name,name');
      expect(String(url)).toContain('access_token=page-token');
      return jsonResponse({ id: 'psid-99', first_name: 'Ayesha', last_name: 'Rahman', name: 'Ayesha Rahman' });
    });
    const client = createMetaGraphClient('v27.0', fetchImpl);
    await expect(client.fetchMessengerUserProfile({ psid: 'psid-99', pageAccessToken: 'page-token' })).resolves.toEqual({
      firstName: 'Ayesha',
      lastName: 'Rahman',
      name: 'Ayesha Rahman',
    });
  });

  it('parses partial and empty profiles leniently (no name access) without fabricating anything', async () => {
    // Only a combined name is public.
    const nameOnly = createMetaGraphClient('v27.0', vi.fn(async () => jsonResponse({ id: 'psid-1', name: 'Shakib Hasan' })));
    await expect(nameOnly.fetchMessengerUserProfile({ psid: 'psid-1', pageAccessToken: 'page-token' })).resolves.toEqual({
      firstName: null,
      lastName: null,
      name: 'Shakib Hasan',
    });
    // Meta answers with an empty object when the app lacks profile access.
    const empty = createMetaGraphClient('v27.0', vi.fn(async () => jsonResponse({})));
    await expect(empty.fetchMessengerUserProfile({ psid: 'psid-2', pageAccessToken: 'page-token' })).resolves.toEqual({
      firstName: null,
      lastName: null,
      name: null,
    });
    // Whitespace-only parts are treated as absent.
    const blank = createMetaGraphClient('v27.0', vi.fn(async () => jsonResponse({ first_name: '  ', last_name: '' })));
    await expect(blank.fetchMessengerUserProfile({ psid: 'psid-3', pageAccessToken: 'page-token' })).resolves.toEqual({
      firstName: null,
      lastName: null,
      name: null,
    });
  });

  it('surfaces a refusal (structured metaGraphError, token never included) for callers to record', async () => {
    const client = createMetaGraphClient(
      'v27.0',
      vi.fn(async () =>
        jsonResponse({ error: { message: 'No profile available for this user', code: 2018218, fbtrace_id: 'trace-profile' } }, 400),
      ),
    );
    const error = (await client
      .fetchMessengerUserProfile({ psid: 'psid-4', pageAccessToken: 'secret-page-token' })
      .then(() => null)
      .catch((caught: unknown) => caught)) as GraphTestError | null;
    expect(error).toBeInstanceOf(Error);
    expect((error?.metaGraphError as { code?: number } | undefined)?.code).toBe(2018218);
    expect(error?.message).not.toContain('secret-page-token');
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
