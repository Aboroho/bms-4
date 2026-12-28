import { describe, expect, it } from 'vitest';
import { buildInboxUrl, extractMetaInboxSelectedItemId } from '@/features/communications/domain/inbox-url';

/*
 * The single centralized inbox-URL strategy. For MESSENGER with a Business
 * ID the URL is the business-scoped Page inbox:
 *   ?asset_id={pageId}&business_id={businessId}&ir_qe_exposed=1
 *   &nav_ref=manage_page_ap_plus_inbox_message_button&mailbox_id={pageId}
 *   &thread_type=FB_MESSAGE
 * plus selected_item_id ONLY when the separate Business Suite inbox item ID
 * (`metaInboxSelectedItemId`, extracted from the Page Conversations API
 * link) is known. The Graph conversation ID (`t_...`, passed here as
 * threadId for Instagram) is NEVER used as the Messenger selected_item_id.
 * Without a Business ID the link is an honestly-flagged asset-only fallback
 * (missingBusinessId) — never faked. A previously verified URL always wins;
 * WhatsApp never gets a Messenger URL; Instagram keeps its own IG_MESSAGE
 * shape.
 */

const ITEM_ID = '61595951237043';
const MESSENGER_THREAD_URL =
  'https://business.facebook.com/latest/inbox/all?asset_id=111222333&business_id=1029384756&ir_qe_exposed=1&nav_ref=manage_page_ap_plus_inbox_message_button&mailbox_id=111222333&selected_item_id=61595951237043&thread_type=FB_MESSAGE';
const MESSENGER_ASSET_URL =
  'https://business.facebook.com/latest/inbox/all?asset_id=111222333&business_id=1029384756&ir_qe_exposed=1&nav_ref=manage_page_ap_plus_inbox_message_button&mailbox_id=111222333&thread_type=FB_MESSAGE';
const MESSENGER_FALLBACK_URL = 'https://business.facebook.com/latest/inbox/all?asset_id=111222333&thread_type=FB_MESSAGE';

describe('Meta inbox URL construction', () => {
  it('builds the EXACT business-scoped Messenger URL when the Business Suite item id is known', () => {
    const messenger = buildInboxUrl({
      platform: 'MESSENGER',
      metaBusinessId: '1029384756',
      assetId: '111222333',
      metaInboxSelectedItemId: ITEM_ID,
    });
    expect(messenger).toEqual({ url: MESSENGER_THREAD_URL, kind: 'THREAD', missingBusinessId: false });
  });

  it('never uses the Graph conversation id (t_...) as selected_item_id for Messenger', () => {
    const messenger = buildInboxUrl({
      platform: 'MESSENGER',
      metaBusinessId: '1029384756',
      assetId: '111222333',
      // The Graph API conversation ID — for API calls only, never an inbox item.
      threadId: 't_1653201599299320',
    });
    expect(messenger).toEqual({ url: MESSENGER_ASSET_URL, kind: 'ASSET_INBOX', missingBusinessId: false });
    expect(messenger?.url).not.toContain('selected_item_id');
    expect(messenger?.url).not.toContain('1653201599299320');
  });

  it('treats invalid item-id values as absent instead of emitting them (t_ ids, PSIDs, short numbers)', () => {
    for (const metaInboxSelectedItemId of ['t_61595951237043', 'psid-123456789', '123', 'not-an-id', '', '   ']) {
      const result = buildInboxUrl({ platform: 'MESSENGER', metaBusinessId: '1029384756', assetId: '111222333', metaInboxSelectedItemId });
      expect(result?.kind).toBe('ASSET_INBOX');
      expect(result?.url).not.toContain('selected_item_id');
    }
    // Surrounding whitespace is trimmed before validation/use.
    const padded = buildInboxUrl({
      platform: 'MESSENGER',
      metaBusinessId: '1029384756',
      assetId: '111222333',
      metaInboxSelectedItemId: `  ${ITEM_ID}  `,
    });
    expect(padded).toEqual({ url: MESSENGER_THREAD_URL, kind: 'THREAD', missingBusinessId: false });
  });

  it('without a Business ID returns only the flagged asset fallback — no mailbox/ir/nav params, no selected item, never fabricated', () => {
    for (const extra of [
      { threadId: 't_1' },
      { metaInboxSelectedItemId: ITEM_ID },
      { threadId: 't_1', metaInboxSelectedItemId: ITEM_ID },
      {},
    ]) {
      const result = buildInboxUrl({ platform: 'MESSENGER', metaBusinessId: null, assetId: '111222333', ...extra });
      expect(result).toEqual({ url: MESSENGER_FALLBACK_URL, kind: 'ASSET_INBOX', missingBusinessId: true });
      expect(result?.url).not.toContain('business_id');
      expect(result?.url).not.toContain('mailbox_id');
      expect(result?.url).not.toContain('ir_qe_exposed');
      expect(result?.url).not.toContain('nav_ref');
      expect(result?.url).not.toContain('selected_item_id');
      // The Page ID is never passed off as the Business ID.
      expect(result?.url).not.toContain('business_id=111222333');
    }
    // Untouched/blank Business ID behaves the same (never an empty business_id param).
    expect(buildInboxUrl({ platform: 'MESSENGER', metaBusinessId: '  ', assetId: '111222333', threadId: 't_1' })?.missingBusinessId).toBe(true);
  });

  it('prefers a verified URL cached on the conversation over any constructed URL', () => {
    const verified = buildInboxUrl({
      platform: 'MESSENGER',
      verifiedUrl: 'https://business.facebook.com/latest/inbox/all?asset_id=1&selected_item_id=REAL',
      metaBusinessId: '1029384756',
      assetId: '111222333',
      threadId: 't_1',
      metaInboxSelectedItemId: ITEM_ID,
    });
    expect(verified).toEqual({
      url: 'https://business.facebook.com/latest/inbox/all?asset_id=1&selected_item_id=REAL',
      kind: 'VERIFIED_THREAD',
      missingBusinessId: false,
    });
  });

  it('URL-encodes parameter values (asset ids with reserved chars cannot break the query; the Graph id never appears)', () => {
    const encoded = buildInboxUrl({
      platform: 'MESSENGER',
      metaBusinessId: '1029 384756',
      assetId: '111 222&333',
      threadId: 't_1?x=1',
      metaInboxSelectedItemId: ITEM_ID,
    });
    expect(encoded?.url).toContain('asset_id=111+222%26333');
    expect(encoded?.url).toContain('mailbox_id=111+222%26333');
    expect(encoded?.url).toContain(`selected_item_id=${ITEM_ID}`);
    expect(encoded?.url).not.toContain('t_1');
  });

  it('keeps Instagram separate: IG_MESSAGE, no Messenger mailbox/ir/nav params, thread id still its selected item', () => {
    const instagram = buildInboxUrl({
      platform: 'INSTAGRAM',
      metaBusinessId: '1029384756',
      assetId: '17841400000000000',
      threadId: 't_555',
      // A Messenger item ID must not leak into the Instagram shape either.
      metaInboxSelectedItemId: ITEM_ID,
    });
    expect(instagram).toEqual({
      url: 'https://business.facebook.com/latest/inbox/all?asset_id=17841400000000000&business_id=1029384756&thread_type=IG_MESSAGE&selected_item_id=t_555',
      kind: 'THREAD',
      missingBusinessId: false,
    });
    expect(instagram?.url).not.toContain('FB_MESSAGE');
    expect(instagram?.url).not.toContain('mailbox_id');
    expect(instagram?.url).not.toContain('ir_qe_exposed');
    expect(instagram?.url).not.toContain('nav_ref');
    expect(instagram?.url).not.toContain(ITEM_ID);

    // Instagram without a Business ID: asset fallback flagged missing, no thread deep link.
    const igNoBusiness = buildInboxUrl({ platform: 'INSTAGRAM', metaBusinessId: null, assetId: '17841400000000000', threadId: 't_555' });
    expect(igNoBusiness?.kind).toBe('ASSET_INBOX');
    expect(igNoBusiness?.missingBusinessId).toBe(true);
    expect(igNoBusiness?.url).toContain('thread_type=IG_MESSAGE');
    expect(igNoBusiness?.url).not.toContain('selected_item_id');
  });

  it('returns null when nothing resolvable is stored, and for WHATSAPP (never a Messenger URL)', () => {
    expect(buildInboxUrl({ platform: 'MESSENGER', metaBusinessId: null, assetId: null, threadId: null })).toBeNull();
    expect(buildInboxUrl({ platform: 'MESSENGER', metaBusinessId: '1029384756', assetId: '', threadId: 't_1' })).toBeNull();
    expect(buildInboxUrl({ platform: 'WHATSAPP', metaBusinessId: '123', assetId: '456', threadId: 't_1' })).toBeNull();
    expect(buildInboxUrl({ platform: 'WHATSAPP', verifiedUrl: 'https://example.com/x', assetId: '456' })).toBeNull();
  });
});

describe('extractMetaInboxSelectedItemId', () => {
  it('extracts the item id from relative and absolute inbox links', () => {
    expect(extractMetaInboxSelectedItemId(`/DurponiaBD/inbox/${ITEM_ID}/`)).toBe(ITEM_ID);
    expect(extractMetaInboxSelectedItemId(`/DurponiaBD/inbox/${ITEM_ID}`)).toBe(ITEM_ID);
    expect(extractMetaInboxSelectedItemId(`https://www.facebook.com/DurponiaBD/inbox/${ITEM_ID}/`)).toBe(ITEM_ID);
    expect(extractMetaInboxSelectedItemId(`https://facebook.com/DurponiaBD/inbox/${ITEM_ID}/`)).toBe(ITEM_ID);
    expect(extractMetaInboxSelectedItemId(`https://business.facebook.com/DurponiaBD/inbox/${ITEM_ID}/?ref=share`)).toBe(ITEM_ID);
    expect(extractMetaInboxSelectedItemId(`  /DurponiaBD/inbox/${ITEM_ID}/  `)).toBe(ITEM_ID);
  });

  it('rejects unrelated, malformed, or non-string links instead of guessing an id', () => {
    for (const bad of [
      `https://example.com/DurponiaBD/inbox/${ITEM_ID}/`, // foreign host — never mined for numbers
      `https://www.facebook.com/DurponiaBD/messages/${ITEM_ID}/`, // not the inbox segment
      '/DurponiaBD/inbox/abc-def/', // non-numeric segment
      '/DurponiaBD/inbox/123/', // implausibly short for an item id
      `/DurponiaBD/inbox/${ITEM_ID}/extra/`, // extra path segments
      `/inbox/${ITEM_ID}/`, // no Page segment
      `DurponiaBD/inbox/${ITEM_ID}/`, // relative without a leading slash
      `//www.facebook.com/DurponiaBD/inbox/${ITEM_ID}/`, // protocol-relative authority
      '',
      '   ',
    ]) {
      expect(extractMetaInboxSelectedItemId(bad)).toBeNull();
    }
    expect(extractMetaInboxSelectedItemId(undefined)).toBeNull();
    expect(extractMetaInboxSelectedItemId(null)).toBeNull();
    expect(extractMetaInboxSelectedItemId(61595951237043)).toBeNull();
    expect(extractMetaInboxSelectedItemId({ link: ITEM_ID })).toBeNull();
  });

  it('never returns the participant PSID or the Page ID as the item id', () => {
    const pageId = '111222333';
    expect(extractMetaInboxSelectedItemId(`/SomePage/inbox/${pageId}/`, [pageId, 'psid-42'])).toBeNull();
    expect(extractMetaInboxSelectedItemId(`/SomePage/inbox/${ITEM_ID}/`, [pageId, 'psid-42'])).toBe(ITEM_ID);
  });
});
