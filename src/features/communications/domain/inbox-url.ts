/**
 * Direct Meta Business Suite inbox URL strategy — pure and isolated.
 *
 * This is the ONE place that knows how a Meta inbox link is constructed. It is
 * deliberately a pure function so the exact URL shape can be unit-tested and
 * adjusted when Meta changes its UI, without touching any caller.
 *
 * IMPORTANT — best-effort deep link, not a documented API contract:
 * Meta does not document a public "open this exact conversation in Business
 * Suite" URL parameter set. The Business Suite web UI is known to accept
 * `business_id` (the Meta Business that owns the asset), `asset_id` (the
 * Page/Instagram asset) and `selected_item_id` (the conversation/thread id
 * returned by the Page Conversations API) on its inbox route. This builder
 * implements that observed pattern as a BEST-EFFORT deep link that may change
 * without notice — it is not presented as a guaranteed Meta API feature, and
 * callers must be able to fall back to the asset inbox or show an unavailable
 * state. A previously VERIFIED URL (stored on the conversation record) always
 * wins over anything built here.
 *
 * Nothing here ever concatenates a PSID into an undocumented URL: a direct
 * thread link is only built from a conversation/thread ID actually returned by
 * the Graph API.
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
  /** THREAD: aims at the exact conversation. ASSET_INBOX: the Page/asset inbox fallback. */
  kind: 'VERIFIED_THREAD' | 'THREAD' | 'ASSET_INBOX';
} | null;

const BUSINESS_SUITE_INBOX = 'https://business.facebook.com/latest/inbox/all';

/**
 * Builds the best inbox URL available, in strict order of confidence:
 *  1. a previously verified URL (stored on the conversation);
 *  2. a direct thread deep link — requires the Meta Business ID, the asset id
 *     AND a Graph-API conversation id (a direct conversation link is never
 *     constructed from partial identifiers);
 *  3. the asset's inbox — requires the asset id;
 *  4. null — the caller must show a clear unavailable state, never a broken link.
 *
 * WhatsApp is intentionally unsupported here: its inbox/deep-link mechanism
 * differs and must not reuse Messenger URL assumptions.
 */
export function buildInboxUrl(input: InboxUrlInput): InboxUrlResult {
  if (input.platform === 'WHATSAPP') return null;
  if (input.verifiedUrl) return { url: input.verifiedUrl, kind: 'VERIFIED_THREAD' };

  const assetId = input.assetId?.trim() || null;
  const businessId = input.metaBusinessId?.trim() || null;
  const threadId = input.threadId?.trim() || null;
  if (!assetId) return null;

  const params = new URLSearchParams();
  params.set('asset_id', assetId);
  if (businessId) params.set('business_id', businessId);
  // Business Suite distinguishes the two message channels by thread type.
  params.set('thread_type', input.platform === 'INSTAGRAM' ? 'IG_MESSAGE' : 'FB_MESSAGE');

  if (threadId && businessId) {
    params.set('selected_item_id', threadId);
    return { url: `${BUSINESS_SUITE_INBOX}?${params.toString()}`, kind: 'THREAD' };
  }
  // Without a stored Meta Business ID the link cannot reliably aim at one
  // conversation — fall back to the asset inbox instead of pretending.
  return { url: `${BUSINESS_SUITE_INBOX}?${params.toString()}`, kind: 'ASSET_INBOX' };
}
