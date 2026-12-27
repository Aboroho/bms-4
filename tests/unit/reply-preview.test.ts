import { describe, expect, it } from 'vitest';
import { replyPreviewText, replySenderLabel } from '@/features/communications/domain/reply-preview';

/*
 * Reply-quote snapshot derivation (pure domain logic). The snapshot is what
 * renders when a quoted original is deleted or was never stored, so it must
 * always produce a sensible, bounded, non-empty preview.
 */

describe('replyPreviewText', () => {
  it('uses the message text verbatim when present', () => {
    expect(replyPreviewText({ text: 'Where is my order?', messageType: 'text', attachments: [] })).toBe('Where is my order?');
  });

  it('truncates long text for storage (display truncation is separate)', () => {
    const long = 'x'.repeat(500);
    const preview = replyPreviewText({ text: long, messageType: 'text', attachments: [] });
    expect(preview).toHaveLength(200);
  });

  it('prefers text over attachment labels when both exist (captioned media)', () => {
    expect(replyPreviewText({ text: 'Here is the invoice', messageType: 'image', attachments: [{ type: 'image', filename: null }] })).toBe(
      'Here is the invoice',
    );
  });

  it('labels attachment-only messages by kind', () => {
    expect(replyPreviewText({ text: null, messageType: 'image', attachments: [{ type: 'image', filename: 'photo.png' }] })).toBe('Photo');
    expect(replyPreviewText({ text: null, messageType: 'video', attachments: [{ type: 'video', filename: null }] })).toBe('Video');
    expect(replyPreviewText({ text: '   ', messageType: 'audio', attachments: [{ type: 'audio', filename: null }] })).toBe('Audio');
    expect(replyPreviewText({ text: null, messageType: 'sticker', attachments: [{ type: 'sticker', filename: null }] })).toBe('Sticker');
  });

  it('includes the filename for document/file quotes', () => {
    expect(replyPreviewText({ text: null, messageType: 'document', attachments: [{ type: 'document', filename: 'invoice.pdf' }] })).toBe(
      'Document: invoice.pdf',
    );
    expect(replyPreviewText({ text: null, messageType: 'file', attachments: [{ type: 'file', filename: 'packing-list.csv' }] })).toBe(
      'File: packing-list.csv',
    );
  });

  it('falls back to a generic label when there is nothing to show', () => {
    expect(replyPreviewText({ text: null, messageType: 'text', attachments: [] })).toBe('Message');
    expect(replyPreviewText({ text: null, messageType: 'template', attachments: [] })).toBe('Template message');
    expect(replyPreviewText({ text: null, messageType: 'unknown-kind', attachments: [{ type: 'unknown-kind', filename: null }] })).toBe(
      'Attachment',
    );
  });
});

describe('replySenderLabel', () => {
  it('credits outbound quotes to the staff sender, else the Page', () => {
    expect(replySenderLabel({ direction: 'OUTBOUND', sentByName: 'Amina', customerDisplayName: null })).toBe('Amina');
    expect(replySenderLabel({ direction: 'OUTBOUND', sentByName: null, customerDisplayName: null })).toBe('Page');
    expect(replySenderLabel({ direction: 'OUTBOUND', sentByName: '  ', customerDisplayName: null })).toBe('Page');
  });

  it('credits inbound quotes to the customer display name, else Customer', () => {
    expect(replySenderLabel({ direction: 'INBOUND', sentByName: null, customerDisplayName: 'Rahim Uddin' })).toBe('Rahim Uddin');
    expect(replySenderLabel({ direction: 'INBOUND', sentByName: null, customerDisplayName: null })).toBe('Customer');
  });
});
