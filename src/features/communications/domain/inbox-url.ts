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
 *     &business_id={businessId}&ir_qe_exposed=1&thread_type=FB_MESSAGE
 *     &mailbox_id={pageId}
 *
 * `asset_id` and `mailbox_id` are the connected Facebook Page ID;
 * `business_id` is the Meta Business Manager ID that owns the Page. When a
 * real conversation/thread ID has been resolved through the Page
 * Conversations API, `selected_item_id` is added to aim at the exact
 * conversation. A PSID is NEVER used as `selected_item_id`.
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
 * Instagram keeps its own IG_MESSAGE shape, separate from Messenger.
 */

export type InboxUrlInput = {
  platform: 'MESSENGER' | 'INSTAGRAM' | 'WHATSAPP';
  /** Cached, previously verified URL — always wins when present. */
  verifiedUrl?: string | null;
  /** Meta Business ID stored on the connected account. */
  metaBusinessId?: string | null;
  /** Page ID (Messenger) or Instagram account ID (Instagram). */
  assetId?: string | null;
  /** Conversation/thread ID resolved through the Page Conversations API. */
  threadId?: string | null;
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

/**
 * Builds the best inbox URL available, in strict order of confidence:
 *  1. a previously verified URL (stored on the conversation);
 *  2. MESSENGER with a Business ID: the business-scoped Page inbox
 *     (asset_id + business_id + ir_qe_exposed + thread_type + mailbox_id),
 *     plus selected_item_id when a real thread ID has been resolved;
 *  3. INSTAGRAM with a Business ID and a thread ID: the IG thread link;
 *  4. the asset inbox fallback (no Business ID → flagged missingBusinessId);
 *  5. null — the caller must show a clear unavailable state, never a broken link.
 */
export function buildInboxUrl(input: InboxUrlInput): InboxUrlResult {
  if (input.platform === 'WHATSAPP') return null;
  if (input.verifiedUrl) return { url: input.verifiedUrl, kind: 'VERIFIED_THREAD', missingBusinessId: false };

  const assetId = input.assetId?.trim() || null;
  const businessId = input.metaBusinessId?.trim() || null;
  const threadId = input.threadId?.trim() || null;
  if (!assetId) return null;

  const params = new URLSearchParams();
  params.set('asset_id', assetId);

  if (input.platform === 'MESSENGER') {
    if (!businessId) {
      // No Business ID: do NOT fake the business-scoped shape. The fallback
      // carries only the asset identity + channel, and is flagged so staff
      // can see (and fix) the missing configuration.
      params.set('thread_type', 'FB_MESSAGE');
      return { url: `${BUSINESS_SUITE_INBOX}?${params.toString()}`, kind: 'ASSET_INBOX', missingBusinessId: true };
    }
    params.set('business_id', businessId);
    params.set('ir_qe_exposed', '1');
    params.set('thread_type', 'FB_MESSAGE');
    params.set('mailbox_id', assetId);
    if (threadId) {
      params.set('selected_item_id', threadId);
      return { url: `${BUSINESS_SUITE_INBOX}?${params.toString()}`, kind: 'THREAD', missingBusinessId: false };
    }
    return { url: `${BUSINESS_SUITE_INBOX}?${params.toString()}`, kind: 'ASSET_INBOX', missingBusinessId: false };
  }

  // Instagram (separate channel handling — never FB_MESSAGE/mailbox params).
  if (businessId) params.set('business_id', businessId);
  params.set('thread_type', 'IG_MESSAGE');
  if (threadId && businessId) {
    params.set('selected_item_id', threadId);
    return { url: `${BUSINESS_SUITE_INBOX}?${params.toString()}`, kind: 'THREAD', missingBusinessId: false };
  }
  return { url: `${BUSINESS_SUITE_INBOX}?${params.toString()}`, kind: 'ASSET_INBOX', missingBusinessId: !businessId };
}
