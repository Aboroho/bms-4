import { describe, expect, it } from 'vitest';
import { normalizeMetaWebhookPayload } from '@/features/communications/domain/webhook-normalize';

/*
 * Payload normalization: Messenger (object "page") and Instagram
 * (object "instagram") deliveries become one internal message shape. The
 * customer-side participant is resolved correctly for incoming messages AND
 * outgoing echoes (Page/Instagram account is the sender, the customer is the
 * recipient). Unsupported events are ignored safely.
 */

const PAGE_ID = '1111111111';
const IG_ACCOUNT_ID = '17841400000000000';
const PSID = 'psid-42';
const IGSID = 'igsid-42';

describe('Messenger incoming messages', () => {
  it('normalizes a customer message with text, ids and timestamps', () => {
    const result = normalizeMetaWebhookPayload({
      object: 'page',
      entry: [
        {
          id: PAGE_ID,
          time: 1734567890123,
          messaging: [
            {
              sender: { id: PSID },
              recipient: { id: PAGE_ID },
              timestamp: 1734567890000,
              message: { mid: 'm_1', text: 'Is my order shipped?' },
            },
          ],
        },
      ],
    });
    expect(result.object).toBe('page');
    expect(result.events).toHaveLength(1);
    const event = result.events[0]!;
    expect(event.platform).toBe('MESSENGER');
    expect(event.accountExternalId).toBe(PAGE_ID);
    expect(event.externalMessageId).toBe('m_1');
    expect(event.direction).toBe('INBOUND');
    expect(event.senderExternalId).toBe(PSID);
    expect(event.recipientExternalId).toBe(PAGE_ID);
    expect(event.customerExternalId).toBe(PSID);
    expect(event.text).toBe('Is my order shipped?');
    expect(event.sentAt.getTime()).toBe(1734567890000);
  });

  it('normalizes an outgoing Page echo — the customer is the RECIPIENT, never the Page', () => {
    const result = normalizeMetaWebhookPayload({
      object: 'page',
      entry: [
        {
          id: PAGE_ID,
          messaging: [
            {
              sender: { id: PAGE_ID },
              recipient: { id: PSID },
              timestamp: 1734567891000,
              message: { mid: 'm_2', is_echo: true, text: 'Yes, it ships today.' },
            },
          ],
        },
      ],
    });
    const event = result.events[0]!;
    expect(event.direction).toBe('OUTBOUND');
    expect(event.senderExternalId).toBe(PAGE_ID);
    expect(event.recipientExternalId).toBe(PSID);
    // The critical echo rule: recipient.id is the customer's PSID.
    expect(event.customerExternalId).toBe(PSID);
    expect(event.customerExternalId).not.toBe(PAGE_ID);
  });

  it('treats a message sent BY the Page as outbound even without the is_echo flag', () => {
    const result = normalizeMetaWebhookPayload({
      object: 'page',
      entry: [
        {
          id: PAGE_ID,
          messaging: [
            { sender: { id: PAGE_ID }, recipient: { id: PSID }, timestamp: 1734567892000, message: { mid: 'm_3', text: 'orderid:clxyz12345' } },
          ],
        },
      ],
    });
    expect(result.events[0]!.direction).toBe('OUTBOUND');
    expect(result.events[0]!.customerExternalId).toBe(PSID);
  });

  it('normalizes attachment metadata without downloading anything', () => {
    const result = normalizeMetaWebhookPayload({
      object: 'page',
      entry: [
        {
          id: PAGE_ID,
          messaging: [
            {
              sender: { id: PSID },
              recipient: { id: PAGE_ID },
              timestamp: 1734567893000,
              message: {
                mid: 'm_4',
                attachments: [{ id: 'att-1', type: 'image', payload: { url: 'https://cdn.example/img.jpg' } }],
              },
            },
          ],
        },
      ],
    });
    const event = result.events[0]!;
    expect(event.messageType).toBe('attachment');
    expect(event.attachments).toEqual([
      { externalAttachmentId: 'att-1', type: 'image', url: 'https://cdn.example/img.jpg', mimeType: null, filename: null, sizeBytes: null, metadata: null },
    ]);
  });

  it('handles the changes[].field="messages" shape and ignores other change fields', () => {
    const result = normalizeMetaWebhookPayload({
      object: 'page',
      entry: [
        {
          id: PAGE_ID,
          changes: [
            {
              field: 'messages',
              value: { sender: { id: PSID }, recipient: { id: PAGE_ID }, timestamp: 1734567894000, message: { mid: 'm_5', text: 'via changes' } },
            },
            { field: 'feed', value: { item: 'status' } },
          ],
        },
      ],
    });
    expect(result.events).toHaveLength(1);
    expect(result.events[0]!.externalMessageId).toBe('m_5');
    expect(result.ignored).toBe(1);
  });
});

describe('Instagram messaging', () => {
  it('normalizes an incoming Instagram message with Instagram-scoped ids', () => {
    const result = normalizeMetaWebhookPayload({
      object: 'instagram',
      entry: [
        {
          id: IG_ACCOUNT_ID,
          time: 1734567895000,
          messaging: [
            { sender: { id: IGSID }, recipient: { id: IG_ACCOUNT_ID }, timestamp: 1734567895000, message: { mid: 'ig_1', text: 'Price please?' } },
          ],
        },
      ],
    });
    const event = result.events[0]!;
    expect(event.platform).toBe('INSTAGRAM');
    expect(event.accountExternalId).toBe(IG_ACCOUNT_ID);
    expect(event.direction).toBe('INBOUND');
    expect(event.customerExternalId).toBe(IGSID);
    expect(event.text).toBe('Price please?');
  });

  it('identifies Instagram outgoing echoes via is_echo or the account being the sender', () => {
    const flagged = normalizeMetaWebhookPayload({
      object: 'instagram',
      entry: [
        {
          id: IG_ACCOUNT_ID,
          messaging: [
            { sender: { id: IG_ACCOUNT_ID }, recipient: { id: IGSID }, timestamp: 1734567896000, message: { mid: 'ig_2', is_echo: true, text: 'Sent from the IG inbox' } },
          ],
        },
      ],
    });
    expect(flagged.events[0]!.direction).toBe('OUTBOUND');
    expect(flagged.events[0]!.customerExternalId).toBe(IGSID);

    const unflagged = normalizeMetaWebhookPayload({
      object: 'instagram',
      entry: [
        {
          id: IG_ACCOUNT_ID,
          messaging: [
            { sender: { id: IG_ACCOUNT_ID }, recipient: { id: IGSID }, timestamp: 1734567897000, message: { mid: 'ig_3', text: 'orderid:abc123' } },
          ],
        },
      ],
    });
    expect(unflagged.events[0]!.direction).toBe('OUTBOUND');
    expect(unflagged.events[0]!.customerExternalId).toBe(IGSID);
  });
});

describe('unsupported events are ignored safely', () => {
  it('ignores deliveries, reads, deletions, non-message events and unknown objects', () => {
    const result = normalizeMetaWebhookPayload({
      object: 'page',
      entry: [
        {
          id: PAGE_ID,
          messaging: [
            { sender: { id: PSID }, recipient: { id: PAGE_ID }, delivery: { mids: ['m_1'], watermark: 1 } },
            { sender: { id: PSID }, recipient: { id: PAGE_ID }, read: { watermark: 1 } },
            { sender: { id: PSID }, recipient: { id: PAGE_ID }, message: { mid: 'm_x', is_deleted: true } },
            { sender: { id: PSID }, recipient: { id: PAGE_ID }, reaction: { mid: 'm_1', action: 'react' } },
          ],
        },
      ],
    });
    expect(result.events).toHaveLength(0);
    expect(result.ignored).toBe(4);

    expect(normalizeMetaWebhookPayload({ object: 'whatsapp_business_account', entry: [] }).events).toHaveLength(0);
    expect(normalizeMetaWebhookPayload(null).events).toHaveLength(0);
    expect(normalizeMetaWebhookPayload('nonsense').ignored).toBe(1);
  });
});
