/**
 * Direct Meta Business Suite inbox URL strategy — pure and isolated.
 *
 * This is the ONE place that knows how a Meta inbox link is constructed. It is
 * deliberately a pure function so the exact URL shape can be unit-tested and
 * adjusted when Meta changes its UI, without touching any caller.
 *
 * For MESSENGER the standard business-scoped Page inbox URL is built:
 *
 *   https://business.facebook.com/latest/inbox/all?asset_id={pageId}
 *     &business_id={businessId}&ir_qe_exposed=1
 *     &nav_ref=manage_page_ap_plus_inbox_message_button&mailbox_id={pageId}
 *     &selected_item_id={metaInboxSelectedItemId}&thread_type=FB_MESSAGE
 *
 * `asset_id` and `mailbox_id` are the connected Facebook Page ID;
 * `business_id` is the Meta Business Manager ID that owns the Page.
 *
 * TWO DIFFERENT IDENTIFIERS — never conflated:
 *  - the Graph API conversation ID (`t_...`, stored as
 *    `externalConversationId`) is used for Graph API operations only. It is
 *    NOT a Business Suite inbox item ID and must NEVER be passed as
 *    `selected_item_id` (Meta ignores/rejects it there, opening the wrong
 *    inbox view). The Messenger branch below therefore does not read
 *    `threadId` at all.
 *  - the Business Suite inbox item ID (`metaInboxSelectedItemId`, a long
 *    numeric ID) is the only value ever used as `selected_item_id`. It is
 *    extracted from the Page Conversations API `link` property
 *    (`/PageName/inbox/{id}/`) when Meta actually returns one — see
 *    `extractMetaInboxSelectedItemId`. When no valid item ID is known, the
 *    general Page inbox URL is generated WITHOUT `selected_item_id` rather
 *    than fabricating one. A PSID is likewise never used.
 *
 * Without a Business ID the business-scoped shape cannot be built honestly:
 * the result is a clearly identifiable ASSET-only fallback (asset_id +
 * thread_type only, no mailbox/ir params, no selected item) flagged with
 * `missingBusinessId` so the UI can tell staff and point them at the account
 * configuration. A Business ID is never fabricated from a Page ID, store ID
 * or app ID.
 *
 * A previously VERIFIED URL (stored on the conversation record) always wins
 * over anything built here. WhatsApp is intentionally unsupported: its
 * inbox/deep-link mechanism differs and must not reuse Messenger assumptions.
 * Instagram keeps its own IG_MESSAGE shape (with its Graph thread ID as
 * selected_item_id), separate from Messenger.
 */

export type InboxUrlInput = {
  platform: 'MESSENGER' | 'INSTAGRAM' | 'WHATSAPP';
  /** Cached, previously verified URL — always wins when present. */
  verifiedUrl?: string | null;
  /** Meta Business ID stored on the connected account. */
  metaBusinessId?: string | null;
  /** Page ID (Messenger) or Instagram account ID (Instagram). */
  assetId?: string | null;
  /**
   * Instagram Graph thread/conversation ID, used as IG `selected_item_id`.
   * IGNORED for Messenger: the Graph conversation ID (`t_...`) is not a
   * Business Suite inbox item ID and must never be used as one.
   */
  threadId?: string | null;
  /**
   * Meta Business Suite inbox item ID for Messenger `selected_item_id`,
   * extracted from the Page Conversations API link (`/PageName/inbox/{id}/`)
   * and persisted separately from the Graph conversation ID. Only a valid
   * numeric item ID is used; anything else is treated as absent.
   */
  metaInboxSelectedItemId?: string | null;
};

export type InboxUrlResult = {
  url: string;
  /** THREAD: aims at the exact conversation. ASSET_INBOX: the Page/asset inbox. */
  kind: 'VERIFIED_THREAD' | 'THREAD' | 'ASSET_INBOX';
  /**
   * True when no Meta Business ID is configured for the account, so the URL is
   * only the asset-inbox FALLBACK (it may not open the right business inbox).
   * Callers surface this to staff instead of silently presenting the link.
   */
  missingBusinessId: boolean;
} | null;

const BUSINESS_SUITE_INBOX = 'https://business.facebook.com/latest/inbox/all';
const MESSENGER_NAV_REF = 'manage_page_ap_plus_inbox_message_button';

/**
 * A usable Business Suite inbox item ID is a long numeric ID (the
 * `selected_item_id` values Meta issues are FBIDs). Anything else — a Graph
 * conversation ID (`t_...`), a PSID with separators, a short number, free
 * text — is not an item ID and must never reach the URL.
 */
const META_INBOX_SELECTED_ITEM_ID_PATTERN = /^\d{5,}$/;

export function isValidMetaInboxSelectedItemId(value: string | null | undefined): boolean {
  return typeof value === 'string' && META_INBOX_SELECTED_ITEM_ID_PATTERN.test(value.trim());
}

/**
 * Extracts the Business Suite inbox item ID from a Page Conversations API
 * `link` value such as `/PageName/inbox/61595951237043/` (relative) or
 * `https://www.facebook.com/PageName/inbox/61595951237043/` (absolute).
 *
 * Deliberately strict — a link that does not match the exact historical
 * shape yields null and NO item ID is ever fabricated:
 *  - absolute URLs must be on facebook.com (or a subdomain such as
 *    www/business/m);
 *  - the path must be exactly `/<page-segments>/inbox/<numeric-id>` with an
 *    optional trailing slash — no extra segments, no other resource names;
 *  - the ID must be a long numeric ID (see the pattern above) and must not
 *    be one of `rejectIds` (callers pass the participant PSID and Page ID so
 *    those can never be mistaken for the item ID).
 *
 * Meta does not always return `link`, and shapes vary across API versions
 * and accounts — every non-conforming value is simply treated as absent.
 */
export function extractMetaInboxSelectedItemId(link: unknown, rejectIds: readonly string[] = []): string | null {
  if (typeof link !== 'string') return null;
  const raw = link.trim();
  if (!raw) return null;

  let pathname: string;
  if (/^https?:\/\//i.test(raw)) {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      return null;
    }
    const host = url.hostname.toLowerCase();
    if (host !== 'facebook.com' && !host.endsWith('.facebook.com')) return null;
    pathname = url.pathname;
  } else {
    // Relative path only. Protocol-relative values (//host/...) are rejected
    // outright: their authority would be attacker/API-controlled text, not a
    // path we can trust to be an inbox link.
    if (raw.startsWith('//')) return null;
    pathname = raw.split(/[?#]/)[0] ?? '';
    if (!pathname.startsWith('/')) return null;
  }

  const match = /^\/[^/]+\/inbox\/(\d{5,})\/?$/.exec(pathname);
  if (!match) return null;
  const id = match[1];
  if (!id || rejectIds.includes(id)) return null;
  return id;
}

/**
 * Builds the best inbox URL available, in strict order of confidence:
 *  1. a previously verified URL (stored on the conversation);
 *  2. MESSENGER with a Business ID: the business-scoped Page inbox
 *     (asset_id + business_id + ir_qe_exposed + nav_ref + thread_type +
 *     mailbox_id), plus selected_item_id ONLY when a valid Business Suite
 *     inbox item ID is known (never the Graph conversation ID);
 *  3. INSTAGRAM with a Business ID and a thread ID: the IG thread link;
 *  4. the asset inbox fallback (no Business ID → flagged missingBusinessId);
 *  5. null — the caller must show a clear unavailable state, never a broken link.
 */
export function buildInboxUrl(input: InboxUrlInput): InboxUrlResult {
  if (input.platform === 'WHATSAPP') return null;
  if (input.verifiedUrl) return { url: input.verifiedUrl, kind: 'VERIFIED_THREAD', missingBusinessId: false };

  const assetId = input.assetId?.trim() || null;
  const businessId = input.metaBusinessId?.trim() || null;
  if (!assetId) return null;

  const url = new URL(BUSINESS_SUITE_INBOX);
  url.searchParams.set('asset_id', assetId);

  if (input.platform === 'MESSENGER') {
    if (!businessId) {
      // No Business ID: do NOT fake the business-scoped shape. The fallback
      // carries only the asset identity + channel, and is flagged so staff
      // can see (and fix) the missing configuration.
      url.searchParams.set('thread_type', 'FB_MESSAGE');
      return { url: url.toString(), kind: 'ASSET_INBOX', missingBusinessId: true };
    }
    url.searchParams.set('business_id', businessId);
    url.searchParams.set('ir_qe_exposed', '1');
    url.searchParams.set('nav_ref', MESSENGER_NAV_REF);
    url.searchParams.set('mailbox_id', assetId);
    // Only the dedicated Business Suite item ID may be selected_item_id. The
    // Graph conversation ID (input.threadId) is deliberately NOT consulted
    // here — when no valid item ID is known this stays the general Page
    // inbox URL instead of a misleading conversation link.
    const selectedItemId = isValidMetaInboxSelectedItemId(input.metaInboxSelectedItemId)
      ? (input.metaInboxSelectedItemId as string).trim()
      : null;
    if (selectedItemId) {
      url.searchParams.set('selected_item_id', selectedItemId);
      url.searchParams.set('thread_type', 'FB_MESSAGE');
      return { url: url.toString(), kind: 'THREAD', missingBusinessId: false };
    }
    url.searchParams.set('thread_type', 'FB_MESSAGE');
    return { url: url.toString(), kind: 'ASSET_INBOX', missingBusinessId: false };
  }

  // Instagram (separate channel handling — never FB_MESSAGE/mailbox/nav_ref
  // params, and its Graph thread ID remains the IG selected_item_id).
  if (businessId) url.searchParams.set('business_id', businessId);
  url.searchParams.set('thread_type', 'IG_MESSAGE');
  const threadId = input.threadId?.trim() || null;
  if (threadId && businessId) {
    url.searchParams.set('selected_item_id', threadId);
    return { url: url.toString(), kind: 'THREAD', missingBusinessId: false };
  }
  return { url: url.toString(), kind: 'ASSET_INBOX', missingBusinessId: !businessId };
}
