import 'server-only';

/**
 * Minimal Meta Graph API adapter for the messaging integration.
 *
 * Only the operations this feature actually needs are implemented, each behind
 * an injectable `fetch` so automated tests run against mocked responses — the
 * test suite never needs real Meta credentials. Every response is treated as
 * untrusted input and parsed defensively; Graph errors are surfaced as clear,
 * non-secret messages (access tokens are never logged or embedded in errors).
 *
 * The Graph API version comes from centralized configuration, not from a
 * hardcoded tutorial value.
 */

export type MetaFetch = (input: string, init?: RequestInit) => Promise<Response>;

export type MetaGraphError = { message: string; code: number | null };

export type MetaPageCandidate = {
  pageId: string;
  name: string;
  /** Page access token — server-side only, encrypted before persistence. */
  accessToken: string;
  /** Instagram Professional account linked to this Page, when present. */
  instagramAccountId: string | null;
  instagramUsername: string | null;
};

/** One message returned by the Conversation messages API (history sync). */
export type FetchedConversationMessage = {
  id: string;
  createdAt: Date;
  senderExternalId: string | null;
  recipientExternalId: string | null;
  text: string | null;
  attachments: Array<{ externalAttachmentId: string | null; type: string; url: string | null }>;
};

export type FetchedConversationPage = {
  messages: FetchedConversationMessage[];
  /** Paging cursors for further synchronization. */
  beforeCursor: string | null;
  afterCursor: string | null;
};

export type MetaGraphClient = {
  /** Exchanges an OAuth code for a user access token. */
  exchangeCodeForToken(params: { appId: string; appSecret: string; redirectUri: string; code: string }): Promise<{ accessToken: string; expiresIn: number | null }>;
  /** Lists the Pages (and their linked Instagram accounts) the user can connect. */
  fetchPageCandidates(userAccessToken: string): Promise<MetaPageCandidate[]>;
  /** Subscribes the app to the Page's messaging webhook fields. */
  subscribePageWebhooks(params: { pageId: string; pageAccessToken: string }): Promise<void>;
  /** Verifies a stored Page/Instagram token still works and returns basic profile info. */
  testConnection(params: { externalAccountId: string; accessToken: string }): Promise<{ name: string | null }>;
  /**
   * Resolves the conversation (UnifiedThread) ID between the Page and one
   * participant through the official Page Conversations API:
   * GET /{page-id}/conversations?user_id={participant-id}&platform=…
   * Returns null when the API cannot resolve one (never guesses).
   */
  resolveConversationId(params: { pageId: string; platform: 'MESSENGER' | 'INSTAGRAM'; participantId: string; pageAccessToken: string }): Promise<string | null>;
  /**
   * Fetches one page of a conversation's message history
   * (GET /{conversation-id}/messages). Meta only exposes history this way for
   * Messenger/Instagram Page conversations — the WhatsApp Cloud API has NO
   * history endpoint, which callers must handle honestly.
   */
  fetchConversationMessages(params: {
    conversationId: string;
    accessToken: string;
    limit: number;
    /** "after" continues towards NEWER messages, "before" towards older. */
    afterCursor?: string | null;
    beforeCursor?: string | null;
  }): Promise<FetchedConversationPage>;
  /**
   * Verifies a WhatsApp phone number through the Cloud API and returns its
   * display data (GET /{phone-number-id}).
   */
  verifyWhatsAppNumber(params: { phoneNumberId: string; accessToken: string }): Promise<{ displayPhoneNumber: string | null; verifiedName: string | null }>;
  /**
   * Subscribes this app to a WhatsApp Business Account's webhooks
   * (POST /{waba-id}/subscribed_apps). WABA webhook delivery still requires
   * the callback + verification to be configured on the app's WhatsApp
   * product — this call only creates the WABA-side subscription.
   */
  subscribeWabaWebhooks(params: { wabaId: string; accessToken: string }): Promise<void>;
};

const GRAPH_BASE = 'https://graph.facebook.com';

async function graphJson(fetchImpl: MetaFetch, url: string, init?: RequestInit): Promise<Record<string, unknown>> {
  const response = await fetchImpl(url, init);
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  const record = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
  if (!response.ok || record.error) {
    const error = typeof record.error === 'object' && record.error !== null ? (record.error as Record<string, unknown>) : {};
    const message = typeof error.message === 'string' ? error.message : `Meta API request failed (HTTP ${response.status}).`;
    const err = new Error(message) as Error & { metaGraphError?: MetaGraphError };
    err.metaGraphError = { message, code: typeof error.code === 'number' ? error.code : null };
    throw err;
  }
  return record;
}

export function createMetaGraphClient(version: string, fetchImpl: MetaFetch = fetch): MetaGraphClient {
  const base = `${GRAPH_BASE}/${version}`;

  return {
    async exchangeCodeForToken({ appId, appSecret, redirectUri, code }) {
      const params = new URLSearchParams({ client_id: appId, client_secret: appSecret, redirect_uri: redirectUri, code });
      const body = await graphJson(fetchImpl, `${base}/oauth/access_token?${params.toString()}`);
      const accessToken = typeof body.access_token === 'string' ? body.access_token : '';
      if (!accessToken) throw new Error('Meta did not return an access token for the authorization code.');
      return { accessToken, expiresIn: typeof body.expires_in === 'number' ? body.expires_in : null };
    },

    async fetchPageCandidates(userAccessToken) {
      const params = new URLSearchParams({
        fields: 'id,name,access_token,instagram_business_account{id,username,name}',
        limit: '100',
        access_token: userAccessToken,
      });
      const body = await graphJson(fetchImpl, `${base}/me/accounts?${params.toString()}`);
      const data = Array.isArray(body.data) ? body.data : [];
      return data
        .map((raw): MetaPageCandidate | null => {
          const page = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : null;
          if (!page) return null;
          const pageId = typeof page.id === 'string' ? page.id : null;
          const name = typeof page.name === 'string' ? page.name : null;
          const accessToken = typeof page.access_token === 'string' ? page.access_token : null;
          if (!pageId || !accessToken) return null;
          const ig = typeof page.instagram_business_account === 'object' && page.instagram_business_account !== null
            ? (page.instagram_business_account as Record<string, unknown>)
            : null;
          return {
            pageId,
            name: name ?? `Page ${pageId}`,
            accessToken,
            instagramAccountId: ig && typeof ig.id === 'string' ? ig.id : null,
            instagramUsername: ig && typeof ig.username === 'string' ? ig.username : null,
          };
        })
        .filter((candidate): candidate is MetaPageCandidate => candidate !== null);
    },

    async subscribePageWebhooks({ pageId, pageAccessToken }) {
      const params = new URLSearchParams({ subscribed_fields: 'messages,message_echoes', access_token: pageAccessToken });
      await graphJson(fetchImpl, `${base}/${encodeURIComponent(pageId)}/subscribed_apps`, { method: 'POST', body: params });
    },

    async testConnection({ externalAccountId, accessToken }) {
      const params = new URLSearchParams({ fields: 'id,name,username,display_phone_number,verified_name', access_token: accessToken });
      const body = await graphJson(fetchImpl, `${base}/${encodeURIComponent(externalAccountId)}?${params.toString()}`);
      const name =
        typeof body.name === 'string'
          ? body.name
          : typeof body.username === 'string'
            ? body.username
            : typeof body.verified_name === 'string'
              ? body.verified_name
              : typeof body.display_phone_number === 'string'
                ? body.display_phone_number
                : null;
      return { name };
    },

    async fetchConversationMessages({ conversationId, accessToken, limit, afterCursor, beforeCursor }) {
      const params = new URLSearchParams({
        fields: 'id,created_time,from,to,message,attachments',
        limit: String(Math.min(Math.max(limit, 1), 50)),
        access_token: accessToken,
      });
      if (afterCursor) params.set('after', afterCursor);
      if (beforeCursor) params.set('before', beforeCursor);
      const body = await graphJson(fetchImpl, `${base}/${encodeURIComponent(conversationId)}/messages?${params.toString()}`);
      const data = Array.isArray(body.data) ? body.data : [];
      const messages = data
        .map((raw): FetchedConversationMessage | null => {
          const message = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : null;
          if (!message) return null;
          const id = typeof message.id === 'string' ? message.id : null;
          if (!id) return null;
          const from = typeof message.from === 'object' && message.from !== null ? (message.from as Record<string, unknown>) : null;
          const toContainer = typeof message.to === 'object' && message.to !== null ? (message.to as Record<string, unknown>) : null;
          const toList = toContainer && Array.isArray(toContainer.data) ? toContainer.data : [];
          const toFirst = typeof toList[0] === 'object' && toList[0] !== null ? (toList[0] as Record<string, unknown>) : null;
          const createdTime = typeof message.created_time === 'string' ? new Date(message.created_time) : new Date();
          const attachmentsRaw = Array.isArray(message.attachments) ? message.attachments : [];
          const attachments = attachmentsRaw
            .map((rawAttachment) => {
              const attachment = typeof rawAttachment === 'object' && rawAttachment !== null ? (rawAttachment as Record<string, unknown>) : null;
              if (!attachment) return null;
              const payload = typeof attachment.payload === 'object' && attachment.payload !== null ? (attachment.payload as Record<string, unknown>) : null;
              return {
                externalAttachmentId: null,
                type: typeof attachment.mime_type === 'string' ? attachment.mime_type.split('/')[0]! : 'file',
                url: payload && typeof payload.url === 'string' ? payload.url : null,
              };
            })
            .filter((attachment): attachment is NonNullable<typeof attachment> => attachment !== null);
          return {
            id: id.slice(0, 128),
            createdAt: Number.isNaN(createdTime.getTime()) ? new Date() : createdTime,
            senderExternalId: from && typeof from.id === 'string' ? from.id : null,
            recipientExternalId: toFirst && typeof toFirst.id === 'string' ? toFirst.id : null,
            text: typeof message.message === 'string' ? message.message.slice(0, 4000) : null,
            attachments,
          };
        })
        .filter((message): message is FetchedConversationMessage => message !== null);
      const paging = typeof body.paging === 'object' && body.paging !== null ? (body.paging as Record<string, unknown>) : {};
      const cursors = typeof paging.cursors === 'object' && paging.cursors !== null ? (paging.cursors as Record<string, unknown>) : {};
      return {
        messages,
        beforeCursor: typeof cursors.before === 'string' ? cursors.before : null,
        afterCursor: typeof cursors.after === 'string' ? cursors.after : null,
      };
    },

    async verifyWhatsAppNumber({ phoneNumberId, accessToken }) {
      const params = new URLSearchParams({ fields: 'display_phone_number,verified_name', access_token: accessToken });
      const body = await graphJson(fetchImpl, `${base}/${encodeURIComponent(phoneNumberId)}?${params.toString()}`);
      return {
        displayPhoneNumber: typeof body.display_phone_number === 'string' ? body.display_phone_number : null,
        verifiedName: typeof body.verified_name === 'string' ? body.verified_name : null,
      };
    },

    async subscribeWabaWebhooks({ wabaId, accessToken }) {
      const params = new URLSearchParams({ access_token: accessToken });
      await graphJson(fetchImpl, `${base}/${encodeURIComponent(wabaId)}/subscribed_apps`, { method: 'POST', body: params });
    },

    async resolveConversationId({ pageId, platform, participantId, pageAccessToken }) {
      /*
       * The official Page Conversations API. `user_id` filters by the
       * customer-side participant and `platform` selects Messenger or
       * Instagram, exactly as documented on the Page Conversations reference.
       * The returned UnifiedThread id is the only thread identifier this
       * integration ever uses for a direct inbox link.
       */
      const params = new URLSearchParams({
        user_id: participantId,
        platform: platform === 'INSTAGRAM' ? 'instagram' : 'messenger',
        access_token: pageAccessToken,
      });
      try {
        const body = await graphJson(fetchImpl, `${base}/${encodeURIComponent(pageId)}/conversations?${params.toString()}`);
        const data = Array.isArray(body.data) ? body.data : [];
        const first = data[0];
        const conversation = typeof first === 'object' && first !== null ? (first as Record<string, unknown>) : null;
        const id = conversation && typeof conversation.id === 'string' ? conversation.id : null;
        return id;
      } catch {
        // Resolution is best-effort: a permission gap or API change degrades to
        // the fallback inbox link, never to a broken page.
        return null;
      }
    },
  };
}
