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
      const params = new URLSearchParams({ fields: 'id,name,username', access_token: accessToken });
      const body = await graphJson(fetchImpl, `${base}/${encodeURIComponent(externalAccountId)}?${params.toString()}`);
      const name = typeof body.name === 'string' ? body.name : typeof body.username === 'string' ? body.username : null;
      return { name };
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
