import { describe, expect, it } from 'vitest';
import { buildInboxUrl } from '@/features/communications/domain/inbox-url';

/*
 * The single centralized inbox-URL strategy. For MESSENGER with a Business
 * ID the URL is the business-scoped Page inbox:
 *   ?asset_id={pageId}&business_id={businessId}&ir_qe_exposed=1
 *   &thread_type=FB_MESSAGE&mailbox_id={pageId}
 * plus selected_item_id ONLY when a real thread ID was resolved through the
 * Page Conversations API (never a PSID). Without a Business ID the link is an
 * honestly-flagged asset-only fallback (missingBusinessId) — never faked.
 * A previously verified URL always wins; WhatsApp never gets a Messenger URL;
 * Instagram keeps its own IG_MESSAGE shape.
 */

const MESSENGER_THREAD_URL =
  'https://business.facebook.com/latest/inbox/all?asset_id=111222333&business_id=1029384756&ir_qe_exposed=1&thread_type=FB_MESSAGE&mailbox_id=111222333&selected_item_id=t_987654321';
const MESSENGER_ASSET_URL =
  'https://business.facebook.com/latest/inbox/all?asset_id=111222333&business_id=1029384756&ir_qe_exposed=1&thread_type=FB_MESSAGE&mailbox_id=111222333';
const MESSENGER_FALLBACK_URL = 'https://business.facebook.com/latest/inbox/all?asset_id=111222333&thread_type=FB_MESSAGE';

describe('Meta inbox URL construction', () => {
  it('builds the EXACT business-scoped Messenger URL when a real thread id is resolved', () => {
    const messenger = buildInboxUrl({
      platform: 'MESSENGER',
      metaBusinessId: '1029384756',
      assetId: '111222333',
      threadId: 't_987654321',
    });
    expect(messenger).toEqual({ url: MESSENGER_THREAD_URL, kind: 'THREAD', missingBusinessId: false });
  });

  it('builds the business-scoped Page inbox (asset_id + mailbox_id) without a thread id', () => {
    const fallback = buildInboxUrl({ platform: 'MESSENGER', metaBusinessId: '1029384756', assetId: '111222333', threadId: null });
    expect(fallback).toEqual({ url: MESSENGER_ASSET_URL, kind: 'ASSET_INBOX', missingBusinessId: false });
    expect(fallback?.url).not.toContain('selected_item_id');
  });

  it('without a Business ID returns only the flagged asset fallback — no mailbox/ir params, no selected item, never fabricated', () => {
    for (const threadId of ['t_1', null]) {
      const result = buildInboxUrl({ platform: 'MESSENGER', metaBusinessId: null, assetId: '111222333', threadId });
      expect(result).toEqual({ url: MESSENGER_FALLBACK_URL, kind: 'ASSET_INBOX', missingBusinessId: true });
      expect(result?.url).not.toContain('business_id');
      expect(result?.url).not.toContain('mailbox_id');
      expect(result?.url).not.toContain('ir_qe_exposed');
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
    });
    expect(verified).toEqual({
      url: 'https://business.facebook.com/latest/inbox/all?asset_id=1&selected_item_id=REAL',
      kind: 'VERIFIED_THREAD',
      missingBusinessId: false,
    });
  });

  it('URL-encodes parameter values (asset/thread ids with reserved chars cannot break the query)', () => {
    const encoded = buildInboxUrl({ platform: 'MESSENGER', metaBusinessId: '1029 384756', assetId: '111 222&333', threadId: 't_1?x=1' });
    expect(encoded?.url).toContain('asset_id=111+222%26333');
    expect(encoded?.url).toContain('mailbox_id=111+222%26333');
    expect(encoded?.url).toContain('selected_item_id=t_1%3Fx%3D1');
  });

  it('keeps Instagram separate: IG_MESSAGE, no Messenger mailbox/ir params', () => {
    const instagram = buildInboxUrl({
      platform: 'INSTAGRAM',
      metaBusinessId: '1029384756',
      assetId: '17841400000000000',
      threadId: 't_555',
    });
    expect(instagram).toEqual({
      url: 'https://business.facebook.com/latest/inbox/all?asset_id=17841400000000000&business_id=1029384756&thread_type=IG_MESSAGE&selected_item_id=t_555',
      kind: 'THREAD',
      missingBusinessId: false,
    });
    expect(instagram?.url).not.toContain('FB_MESSAGE');
    expect(instagram?.url).not.toContain('mailbox_id');
    expect(instagram?.url).not.toContain('ir_qe_exposed');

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
