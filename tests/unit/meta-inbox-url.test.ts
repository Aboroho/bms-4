import { describe, expect, it } from 'vitest';
import { buildInboxUrl } from '@/features/communications/domain/inbox-url';

/*
 * The single centralized inbox-URL strategy. A direct thread deep link is only
 * ever built from a REAL conversation/thread ID plus the stored Meta Business
 * ID; otherwise the link falls back to the asset inbox, and with nothing
 * resolvable the result is null — the UI then shows a clear unavailable state
 * instead of a broken link. WhatsApp must never reuse these Messenger
 * assumptions.
 */

describe('Meta inbox URL construction', () => {
  it('builds a direct Business Suite thread link from business id, asset id and a real thread id', () => {
    const messenger = buildInboxUrl({
      platform: 'MESSENGER',
      metaBusinessId: '1029384756',
      assetId: '111222333',
      threadId: 't_987654321',
    });
    expect(messenger).toEqual({
      url: 'https://business.facebook.com/latest/inbox/all?asset_id=111222333&business_id=1029384756&thread_type=FB_MESSAGE&selected_item_id=t_987654321',
      kind: 'THREAD',
    });

    const instagram = buildInboxUrl({
      platform: 'INSTAGRAM',
      metaBusinessId: '1029384756',
      assetId: '17841400000000000',
      threadId: 't_555',
    });
    expect(instagram?.url).toContain('thread_type=IG_MESSAGE');
    expect(instagram?.url).toContain('selected_item_id=t_555');
  });

  it('prefers a verified URL cached on the conversation over any constructed URL', () => {
    const verified = buildInboxUrl({
      platform: 'MESSENGER',
      verifiedUrl: 'https://business.facebook.com/latest/inbox/all?asset_id=1&selected_item_id=REAL',
      metaBusinessId: '1029384756',
      assetId: '111222333',
      threadId: 't_1',
    });
    expect(verified).toEqual({ url: 'https://business.facebook.com/latest/inbox/all?asset_id=1&selected_item_id=REAL', kind: 'VERIFIED_THREAD' });
  });

  it('falls back to the asset inbox without a thread id — and does NOT pretend it is a conversation link', () => {
    const fallback = buildInboxUrl({ platform: 'MESSENGER', metaBusinessId: '1029384756', assetId: '111222333', threadId: null });
    expect(fallback).toEqual({
      url: 'https://business.facebook.com/latest/inbox/all?asset_id=111222333&business_id=1029384756&thread_type=FB_MESSAGE',
      kind: 'ASSET_INBOX',
    });
  });

  it('never invents a PSID-based URL: a thread id without the business id yields only the asset fallback', () => {
    const noBusiness = buildInboxUrl({ platform: 'MESSENGER', metaBusinessId: null, assetId: '111222333', threadId: 't_1' });
    expect(noBusiness?.kind).toBe('ASSET_INBOX');
    expect(noBusiness?.url).not.toContain('selected_item_id');
  });

  it('returns null when nothing resolvable is stored, and for WHATSAPP', () => {
    expect(buildInboxUrl({ platform: 'MESSENGER', metaBusinessId: null, assetId: null, threadId: null })).toBeNull();
    expect(buildInboxUrl({ platform: 'WHATSAPP', metaBusinessId: '123', assetId: '456', threadId: 't_1' })).toBeNull();
  });
});
