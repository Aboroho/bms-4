import 'server-only';

import { extractMetaInboxSelectedItemId } from '../domain/inbox-url';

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

export type MetaGraphError = {
  message: string;
  code: number | null;
  /** Graph `error_subcode` (e.g. 463 = access token expired) — safe to show staff. */
  subcode: number | null;
  /** Graph error `type` (e.g. "OAuthException") — never contains credentials. */
  errorType: string | null;
  /** Graph `fbtrace_id` for correlating with Meta support — not a secret. */
  fbtraceId: string | null;
};

/**
 * Staff-facing classification of a Graph failure, used to tell apart the
 * causes a settings admin can actually act on: an expired/invalid login
 * token, a missing permission/app-review gap, a deployment configuration
 * problem, or something else Meta reported.
 */
export type MetaGraphErrorKind = 'expired-token' | 'permission' | 'config' | 'other';

export function classifyMetaGraphError(error: MetaGraphError | null | undefined): MetaGraphErrorKind {
  if (!error) return 'other';
  // 190 = access token expired/invalid (subcodes 463/467 refine it); 102 =
  // session invalid; 103 = invalid access token parameter in this flow.
  if (error.code === 190 || error.code === 102 || error.subcode === 463 || error.subcode === 467) return 'expired-token';
  // 200/10/294 = permission denied / missing permission; 180xx family covers
  // further permission and business-restriction refusals.
  if (
    error.code === 200 ||
    error.code === 10 ||
    error.code === 294 ||
    (error.code !== null && error.code >= 18000 && error.code < 18100)
  ) {
    return 'permission';
  }
  // 100 (invalid parameter) with an app/redirect flavor and plain 500s are
  // configuration-shaped problems; everything else keeps Meta's own message.
  if (error.code === 100 && error.errorType === 'OAuthException') return 'config';
  return 'other';
}

export type MetaPageCandidate = {
  pageId: string;
  name: string;
  /** Page access token — server-side only, encrypted before persistence. */
  accessToken: string;
  /** Instagram Professional account linked to this Page, when present. */
  instagramAccountId: string | null;
  instagramUsername: string | null;
  /**
   * Meta Business Manager ID owning this Page, when Meta returns the
   * `business{id}` expansion (requires business_management + Page admin
   * access). Best-effort: null when Meta does not expose it — callers keep
   * any manually configured Business ID instead of overwriting with null.
   */
  businessId: string | null;
};

export type MetaPageCandidatesResult = {
  candidates: MetaPageCandidate[];
  /** True when the safety cap stopped pagination before Meta ran out of Pages. */
  truncated: boolean;
  /**
   * Pages Meta returned that had NO usable Page access token (the login did
   * not grant a token for them). Kept distinct from "no Pages at all" so the
   * settings UI never claims Meta returned nothing when Pages existed but
   * none were connectable. Optional for backwards-compatible mocks.
   */
  pagesWithoutToken?: number;
};

/** Details of one Page read with a Page access token (manual connection). */
export type MetaPageDetails = {
  /** The Page id Meta reports for the token — callers MUST compare it to the supplied id. */
  pageId: string | null;
  name: string | null;
  category: string | null;
  instagramAccountId: string | null;
  instagramUsername: string | null;
  /** Owning Meta Business Manager ID (`business{id}`), when Meta returns it. */
  businessId: string | null;
};

/**
 * A Messenger customer's public profile name parts, as returned by the User
 * Profile API (GET /{psid}?fields=first_name,last_name,name). Every part is
 * independently nullable — Meta returns only what the person has made public
 * and the app's Business Asset User Profile Access approval covers.
 */
export type MessengerUserProfile = {
  firstName: string | null;
  lastName: string | null;
  /** Full name when Meta returns the combined `name` field. */
  name: string | null;
};

/**
 * Structured outcome of Page Conversations thread resolution. `error` null
 * with `conversationId` null means Meta answered but listed no thread for the
 * participant; a non-null `error` distinguishes a permission/API refusal
 * (code/subcode/fbtrace preserved, token never included).
 *
 * `metaInboxSelectedItemId` is the Meta Business Suite inbox item ID
 * (`selected_item_id`), extracted from the entry's `link`
 * (`/PageName/inbox/{id}/`) when Meta returns one. It is a DIFFERENT
 * identifier from `conversationId` (the Graph conversation/thread ID,
 * `t_...`, used for Graph API calls) and is never derived from it. Null
 * whenever the response carries no valid inbox link — no item ID is ever
 * fabricated from the conversation ID, the PSID, or the Page ID.
 */
export type ResolvedConversationThread = {
  conversationId: string | null;
  metaInboxSelectedItemId: string | null;
  error: MetaGraphError | null;
};

/** Result of GET /debug_token for a candidate access token. */
export type MetaTokenDebugInfo = {
  isValid: boolean;
  /** The Meta app that issued the token — compared to the configured META_APP_ID. */
  appId: string | null;
  /** Token type as reported by Meta (e.g. "PAGE", "USER", "APP"). */
  type: string | null;
  /** Granted scopes/permissions on the token, when Meta reports them. */
  scopes: string[];
  /** Expiry epoch seconds, when Meta reports one. */
  expiresAt: number | null;
  /** User id the token belongs to (user tokens), when applicable. */
  userId: string | null;
};

/** One app installed on a Page and the webhook fields it subscribed to. */
export type PageAppSubscription = {
  appId: string;
  subscribedFields: string[];
};

export type WhatsAppPhoneNumberInfo = {
  id: string;
  displayPhoneNumber: string | null;
  verifiedName: string | null;
};

/**
 * The Page webhook fields this integration actually processes: inbound
 * messages, outbound echoes, delivery receipts and read receipts. Subscribing
 * to fewer fields than the pipeline handles silently loses receipts, so this
 * list is the single source of truth — the connect/retry flows subscribe with
 * it and verify it by read-back.
 */
export const PAGE_WEBHOOK_FIELDS = ['messages', 'message_echoes', 'message_deliveries', 'message_reads'] as const;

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
  /**
   * Lists ALL Pages (and their linked Instagram accounts) the user can
   * connect, following Graph pagination safely (constructed cursors only —
   * opaque `paging.next` URLs from the response are never fetched). A Graph
   * error on a later page throws instead of silently returning a partial list.
   */
  fetchPageCandidates(userAccessToken: string): Promise<MetaPageCandidatesResult>;
  /**
   * Reads one Page (id, name, category, linked Instagram Professional
   * account) using a Page access token. Used by the MANUAL connection flow:
   * the caller compares the returned Page id to the supplied one and never
   * trusts client input. A token that cannot act on the Page errors here.
   */
  fetchPageDetails(params: { pageId: string; pageAccessToken: string }): Promise<MetaPageDetails>;
  /**
   * Inspects a token with GET /debug_token using the app access token
   * (`{app-id}|{app-secret}`, built server-side by the caller). Reports
   * validity, issuing app, token type and granted scopes WITHOUT ever
   * echoing the token itself.
   */
  debugToken(params: { appAccessToken: string; inputToken: string }): Promise<MetaTokenDebugInfo>;
  /** Subscribes the app to the Page's messaging webhook fields (PAGE_WEBHOOK_FIELDS). */
  subscribePageWebhooks(params: { pageId: string; pageAccessToken: string }): Promise<void>;
  /**
   * Reads back which apps are installed on the Page and their subscribed
   * webhook fields (GET /{page-id}/subscribed_apps) so a subscription can be
   * VERIFIED, not merely attempted.
   */
  fetchPageAppSubscriptions(params: { pageId: string; pageAccessToken: string }): Promise<PageAppSubscription[]>;
  /**
   * Verifies a stored credential still works, using platform-appropriate
   * Graph fields per platform (Page: id,name — Instagram: id,username,name —
   * WhatsApp: display_phone_number,verified_name,quality_rating).
   */
  testConnection(params: { platform: 'MESSENGER' | 'INSTAGRAM' | 'WHATSAPP'; externalAccountId: string; accessToken: string }): Promise<{ name: string | null }>;
  /**
   * Fetches a Messenger customer's public profile name through the User
   * Profile API (GET /{psid}?fields=first_name,last_name,name) using the
   * connected Page's access token. Requires the app's Business Asset User
   * Profile Access approval; without it Meta refuses or returns no fields —
   * callers treat that as "unavailable", never as a failure of message
   * processing. A Graph refusal throws with `metaGraphError` attached
   * (code/subcode/fbtrace, never the token).
   */
  fetchMessengerUserProfile(params: { psid: string; pageAccessToken: string }): Promise<MessengerUserProfile>;
  /**
   * Resolves the conversation (UnifiedThread) ID between the Page and one
   * participant through the official Page Conversations API:
   * GET /{page-id}/conversations?user_id={participant-id}&platform=…
   * Structured outcome: an empty listing and an API refusal are told apart
   * (never guesses, never throws into callers).
   */
  resolveConversationId(params: { pageId: string; platform: 'MESSENGER' | 'INSTAGRAM'; participantId: string; pageAccessToken: string }): Promise<ResolvedConversationThread>;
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
   * Lists the phone numbers owned by a WABA (GET /{waba-id}/phone_numbers).
   * Connecting a number REQUIRES the supplied phone-number id to appear here,
   * which proves both WABA membership and that the token can access the WABA.
   */
  fetchWhatsAppPhoneNumbers(params: { wabaId: string; accessToken: string }): Promise<{ numbers: WhatsAppPhoneNumberInfo[]; truncated: boolean }>;
  /**
   * Subscribes this app to a WhatsApp Business Account's webhooks
   * (POST /{waba-id}/subscribed_apps). WABA webhook delivery still requires
   * the callback + verification to be configured on the app's WhatsApp
   * product — this call only creates the WABA-side subscription.
   */
  subscribeWabaWebhooks(params: { wabaId: string; accessToken: string }): Promise<void>;
  /**
   * Reads back the apps subscribed to a WABA's webhooks
   * (GET /{waba-id}/subscribed_apps) so the subscription can be verified.
   */
  fetchWabaAppSubscriptions(params: { wabaId: string; accessToken: string }): Promise<Array<{ appId: string }>>;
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
    err.metaGraphError = {
      message,
      code: typeof error.code === 'number' ? error.code : null,
      subcode: typeof error.error_subcode === 'number' ? error.error_subcode : null,
      errorType: typeof error.type === 'string' ? error.type : null,
      fbtraceId: typeof error.fbtrace_id === 'string' ? error.fbtrace_id : null,
    };
    throw err;
  }
  return record;
}

/** Upper bound on cursor pages followed for list endpoints (100/page). */
const MAX_CURSOR_PAGES = 10;

/**
 * Follows Graph cursor pagination SAFELY: subsequent requests are constructed
 * by this client from `paging.cursors.after` — opaque `paging.next` URLs from
 * a response are never fetched (a hostile or buggy upstream could otherwise
 * redirect credential-bearing requests). Guards: repeated cursors throw,
 * page counts are capped, and a Graph error on any page propagates (a partial
 * list is never silently presented as complete).
 */
async function collectCursorPages<T>(
  fetchPage: (afterCursor: string | null) => Promise<{ items: T[]; afterCursor: string | null }>,
): Promise<{ items: T[]; truncated: boolean }> {
  const items: T[] = [];
  const seenCursors = new Set<string>();
  let afterCursor: string | null = null;
  for (let page = 0; page < MAX_CURSOR_PAGES; page += 1) {
    const result = await fetchPage(afterCursor);
    items.push(...result.items);
    const next = result.afterCursor;
    if (!next) return { items, truncated: false };
    if (next.length > 4096) throw new Error('Meta returned a malformed pagination cursor.');
    if (seenCursors.has(next)) throw new Error('Meta pagination did not progress (repeated cursor).');
    seenCursors.add(next);
    afterCursor = next;
  }
  return { items, truncated: true };
}

function pagingAfterCursor(body: Record<string, unknown>): string | null {
  const paging = typeof body.paging === 'object' && body.paging !== null ? (body.paging as Record<string, unknown>) : null;
  const cursors = paging && typeof paging.cursors === 'object' && paging.cursors !== null ? (paging.cursors as Record<string, unknown>) : null;
  return cursors && typeof cursors.after === 'string' && cursors.after.length > 0 ? cursors.after : null;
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
      // Pages Meta returned without a usable Page access token are counted
      // (never silently dropped) so the UI can distinguish "no Pages" from
      // "Pages exist but none can be connected with this login".
      let pagesWithoutToken = 0;
      const { items, truncated } = await collectCursorPages<MetaPageCandidate>(async (afterCursor) => {
        const params = new URLSearchParams({
          // business{id,name}: the owning Business Manager (best-effort —
          // requires business_management + Page admin; absent otherwise).
          fields: 'id,name,access_token,instagram_business_account{id,username,name},business{id,name}',
          limit: '100',
          access_token: userAccessToken,
        });
        if (afterCursor) params.set('after', afterCursor);
        const body = await graphJson(fetchImpl, `${base}/me/accounts?${params.toString()}`);
        const data = Array.isArray(body.data) ? body.data : [];
        const candidates = data
          .map((raw): MetaPageCandidate | null => {
            const page = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : null;
            if (!page) return null;
            const pageId = typeof page.id === 'string' ? page.id : null;
            const name = typeof page.name === 'string' ? page.name : null;
            const accessToken =
              typeof page.access_token === 'string' && page.access_token.length > 0 ? page.access_token : null;
            if (!pageId) return null;
            if (!accessToken) {
              pagesWithoutToken += 1;
              return null;
            }
            const ig = typeof page.instagram_business_account === 'object' && page.instagram_business_account !== null
              ? (page.instagram_business_account as Record<string, unknown>)
              : null;
            const business = typeof page.business === 'object' && page.business !== null ? (page.business as Record<string, unknown>) : null;
            return {
              pageId,
              name: name ?? `Page ${pageId}`,
              accessToken,
              instagramAccountId: ig && typeof ig.id === 'string' ? ig.id : null,
              instagramUsername: ig && typeof ig.username === 'string' ? ig.username : null,
              businessId: business && (typeof business.id === 'string' || typeof business.id === 'number') ? String(business.id) : null,
            };
          })
          .filter((candidate): candidate is MetaPageCandidate => candidate !== null);
        return { items: candidates, afterCursor: pagingAfterCursor(body) };
      });
      // Defensive dedupe: a Page must never appear twice in the picker.
      const seen = new Set<string>();
      const candidates = items.filter((candidate) => {
        if (seen.has(candidate.pageId)) return false;
        seen.add(candidate.pageId);
        return true;
      });
      return { candidates, truncated, pagesWithoutToken };
    },

    async fetchPageDetails({ pageId, pageAccessToken }) {
      const params = new URLSearchParams({
        // business{id,name}: owning Business Manager, best-effort (requires
        // business_management + Page admin; simply absent when not granted).
        fields: 'id,name,category,instagram_business_account{id,username,name},business{id,name}',
        access_token: pageAccessToken,
      });
      const body = await graphJson(fetchImpl, `${base}/${encodeURIComponent(pageId)}?${params.toString()}`);
      const ig =
        typeof body.instagram_business_account === 'object' && body.instagram_business_account !== null
          ? (body.instagram_business_account as Record<string, unknown>)
          : null;
      const business = typeof body.business === 'object' && body.business !== null ? (body.business as Record<string, unknown>) : null;
      return {
        pageId: typeof body.id === 'string' ? body.id : typeof body.id === 'number' ? String(body.id) : null,
        name: typeof body.name === 'string' ? body.name : null,
        category: typeof body.category === 'string' ? body.category : null,
        instagramAccountId: ig && typeof ig.id === 'string' ? ig.id : null,
        instagramUsername: ig && typeof ig.username === 'string' ? ig.username : null,
        businessId: business && (typeof business.id === 'string' || typeof business.id === 'number') ? String(business.id) : null,
      };
    },

    async fetchMessengerUserProfile({ psid, pageAccessToken }) {
      /*
       * Messenger User Profile API: GET /{psid}?fields=first_name,last_name,name
       * with the connected Page's access token. Requires the app's Business
       * Asset User Profile Access approval (App Review). Without access Meta
       * either errors (e.g. code 2018218 for phone-number Messenger accounts,
       * or a permission refusal) or returns an empty object — both are parsed
       * here as "no name available", never fabricated. Bounded by a 10s abort
       * timeout so a slow Meta endpoint cannot stall webhook processing.
       * No username field exists on this API, so none is requested.
       */
      const params = new URLSearchParams({
        fields: 'first_name,last_name,name',
        access_token: pageAccessToken,
      });
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 10_000);
      try {
        const body = await graphJson(fetchImpl, `${base}/${encodeURIComponent(psid)}?${params.toString()}`, { signal: controller.signal });
        const text = (value: unknown): string | null => (typeof value === 'string' && value.trim().length > 0 ? value.trim() : null);
        return {
          firstName: text(body.first_name),
          lastName: text(body.last_name),
          name: text(body.name),
        };
      } finally {
        clearTimeout(timer);
      }
    },

    async debugToken({ appAccessToken, inputToken }) {
      const params = new URLSearchParams({ input_token: inputToken, access_token: appAccessToken });
      const body = await graphJson(fetchImpl, `${base}/debug_token?${params.toString()}`);
      const data =
        typeof body.data === 'object' && body.data !== null ? (body.data as Record<string, unknown>) : {};
      const scopes = Array.isArray(data.scopes)
        ? data.scopes.filter((scope): scope is string => typeof scope === 'string')
        : [];
      return {
        isValid: data.is_valid === true,
        appId: typeof data.app_id === 'string' ? data.app_id : typeof data.app_id === 'number' ? String(data.app_id) : null,
        type: typeof data.type === 'string' ? data.type : null,
        scopes,
        expiresAt: typeof data.expires_at === 'number' ? data.expires_at : null,
        userId: typeof data.user_id === 'string' ? data.user_id : typeof data.user_id === 'number' ? String(data.user_id) : null,
      };
    },

    async subscribePageWebhooks({ pageId, pageAccessToken }) {
      const params = new URLSearchParams({ subscribed_fields: PAGE_WEBHOOK_FIELDS.join(','), access_token: pageAccessToken });
      await graphJson(fetchImpl, `${base}/${encodeURIComponent(pageId)}/subscribed_apps`, { method: 'POST', body: params });
    },

    async fetchPageAppSubscriptions({ pageId, pageAccessToken }) {
      const params = new URLSearchParams({ access_token: pageAccessToken });
      const body = await graphJson(fetchImpl, `${base}/${encodeURIComponent(pageId)}/subscribed_apps?${params.toString()}`);
      const data = Array.isArray(body.data) ? body.data : [];
      return data
        .map((raw): PageAppSubscription | null => {
          const app = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : null;
          if (!app) return null;
          const appId = typeof app.id === 'string' ? app.id : null;
          if (!appId) return null;
          const fields = Array.isArray(app.subscribed_fields)
            ? app.subscribed_fields.filter((field): field is string => typeof field === 'string')
            : [];
          return { appId, subscribedFields: fields };
        })
        .filter((subscription): subscription is PageAppSubscription => subscription !== null);
    },

    async testConnection({ platform, externalAccountId, accessToken }) {
      // Platform-appropriate field sets — never one generic list for all three.
      const fields =
        platform === 'WHATSAPP'
          ? 'display_phone_number,verified_name,quality_rating'
          : platform === 'INSTAGRAM'
            ? 'id,username,name'
            : 'id,name';
      const params = new URLSearchParams({ fields, access_token: accessToken });
      const body = await graphJson(fetchImpl, `${base}/${encodeURIComponent(externalAccountId)}?${params.toString()}`);
      const name =
        platform === 'WHATSAPP'
          ? typeof body.verified_name === 'string'
            ? body.verified_name
            : typeof body.display_phone_number === 'string'
              ? body.display_phone_number
              : null
          : typeof body.name === 'string'
            ? body.name
            : typeof body.username === 'string'
              ? body.username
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

    async fetchWhatsAppPhoneNumbers({ wabaId, accessToken }) {
      const { items, truncated } = await collectCursorPages<WhatsAppPhoneNumberInfo>(async (afterCursor) => {
        const params = new URLSearchParams({ fields: 'id,display_phone_number,verified_name', access_token: accessToken });
        if (afterCursor) params.set('after', afterCursor);
        const body = await graphJson(fetchImpl, `${base}/${encodeURIComponent(wabaId)}/phone_numbers?${params.toString()}`);
        const data = Array.isArray(body.data) ? body.data : [];
        const numbers = data
          .map((raw): WhatsAppPhoneNumberInfo | null => {
            const number = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : null;
            if (!number || typeof number.id !== 'string') return null;
            return {
              id: number.id,
              displayPhoneNumber: typeof number.display_phone_number === 'string' ? number.display_phone_number : null,
              verifiedName: typeof number.verified_name === 'string' ? number.verified_name : null,
            };
          })
          .filter((number): number is WhatsAppPhoneNumberInfo => number !== null);
        return { items: numbers, afterCursor: pagingAfterCursor(body) };
      });
      return { numbers: items, truncated };
    },

    async fetchWabaAppSubscriptions({ wabaId, accessToken }) {
      const params = new URLSearchParams({ access_token: accessToken });
      const body = await graphJson(fetchImpl, `${base}/${encodeURIComponent(wabaId)}/subscribed_apps?${params.toString()}`);
      const data = Array.isArray(body.data) ? body.data : [];
      return data
        .map((raw): { appId: string } | null => {
          const entry = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : null;
          if (!entry) return null;
          // The documented shape nests the app under whatsapp_business_api_data
          // in some responses and exposes id directly in others — accept both.
          const nested = typeof entry.whatsapp_business_api_data === 'object' && entry.whatsapp_business_api_data !== null
            ? (entry.whatsapp_business_api_data as Record<string, unknown>)
            : null;
          const appId = typeof entry.id === 'string' ? entry.id : nested && typeof nested.id === 'string' ? nested.id : null;
          return appId ? { appId } : null;
        })
        .filter((entry): entry is { appId: string } => entry !== null);
    },

    async resolveConversationId({ pageId, platform, participantId, pageAccessToken }) {
      /*
       * The official Page Conversations API. `user_id` filters by the
       * customer-side participant and `platform` selects Messenger or
       * Instagram, exactly as documented on the Page Conversations reference.
       *
       * Two identifiers are read from the matched entry, kept strictly apart:
       *  - `id` is the Graph conversation/thread ID (`t_...`) used for Graph
       *    API calls (message history etc.). It is NOT a Business Suite
       *    inbox item ID and must never be used as `selected_item_id`.
       *  - `link`, when Meta returns it, looks like
       *    `/PageName/inbox/{numericId}/`; the numeric id is the Business
       *    Suite `selected_item_id` for direct inbox deep links. Meta does
       *    not always return `link` (shape varies by API version/account),
       *    so it is extracted with strict validation and left null
       *    otherwise — never guessed from the conversation id, PSID or Page
       *    id. Extraction is Messenger-only: Instagram links keep their own
       *    shape and never produce a Messenger item id.
       *
       * The outcome is structured so callers can tell "Meta listed no thread
       * for this participant" (empty) apart from "Meta refused" (permission
       * gap, expired token — code/subcode/fbtrace preserved). Entries are
       * validated before use: a usable thread id is a non-empty string that
       * is neither the participant's PSID nor the Page id — those identifiers
       * must never be passed off as a conversation/thread id.
       */
      const params = new URLSearchParams({
        user_id: participantId,
        platform: platform === 'INSTAGRAM' ? 'instagram' : 'messenger',
        access_token: pageAccessToken,
      });
      try {
        const body = await graphJson(fetchImpl, `${base}/${encodeURIComponent(pageId)}/conversations?${params.toString()}`);
        const data = Array.isArray(body.data) ? body.data : [];
        for (const raw of data) {
          const entry = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : null;
          const id = entry && typeof entry.id === 'string' ? entry.id.trim() : '';
          if (id && id !== participantId && id !== pageId) {
            return {
              conversationId: id,
              metaInboxSelectedItemId:
                platform === 'MESSENGER' ? extractMetaInboxSelectedItemId(entry?.link, [participantId, pageId]) : null,
              error: null,
            };
          }
        }
        return { conversationId: null, metaInboxSelectedItemId: null, error: null };
      } catch (error) {
        // Resolution is best-effort for callers (they fall back to the Page
        // inbox link), but the refusal is now REPORTED, not swallowed.
        const graphError = (error as { metaGraphError?: MetaGraphError })?.metaGraphError ?? null;
        return {
          conversationId: null,
          metaInboxSelectedItemId: null,
          error: graphError ?? {
            message: error instanceof Error ? error.message.slice(0, 300) : 'Conversation resolution failed.',
            code: null,
            subcode: null,
            errorType: null,
            fbtraceId: null,
          },
        };
      }
    },
  };
}
