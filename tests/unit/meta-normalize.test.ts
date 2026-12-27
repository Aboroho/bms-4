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
            { sender: { id: PAGE_ID }, recipient: { id: PSID }, timestamp: 1734567892000, message: { mid: 'm_3', text: 'ordercode:ORD-000123' } },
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
            { sender: { id: IG_ACCOUNT_ID }, recipient: { id: IGSID }, timestamp: 1734567897000, message: { mid: 'ig_3', text: 'ordercode:ORD-000123' } },
          ],
        },
      ],
    });
    expect(unflagged.events[0]!.direction).toBe('OUTBOUND');
    expect(unflagged.events[0]!.customerExternalId).toBe(IGSID);
  });
});

describe('unsupported events are ignored safely', () => {
  it('ignores deletions and reactions, and turns deliveries/reads into status events', () => {
    const result = normalizeMetaWebhookPayload({
      object: 'page',
      entry: [
        {
          id: PAGE_ID,
          messaging: [
            { sender: { id: PSID }, recipient: { id: PAGE_ID }, delivery: { mids: ['m_1'], watermark: 1 } },
            { sender: { id: PSID }, recipient: { id: PAGE_ID }, read: { watermark: 1734567890000 } },
            { sender: { id: PSID }, recipient: { id: PAGE_ID }, message: { mid: 'm_x', is_deleted: true } },
            { sender: { id: PSID }, recipient: { id: PAGE_ID }, reaction: { mid: 'm_1', action: 'react' } },
          ],
        },
      ],
    });
    expect(result.events).toHaveLength(0);
    // Deletions and reactions are ignored; delivery and read are recognized as
    // status updates for outgoing messages.
    expect(result.ignored).toBe(2);
    expect(result.statusEvents).toHaveLength(2);
    expect(result.statusEvents[0]).toMatchObject({ kind: 'DELIVERY', externalMessageIds: ['m_1'] });
    expect(result.statusEvents[1]).toMatchObject({ kind: 'READ' });

    expect(normalizeMetaWebhookPayload({ object: 'whatsapp_business_account', entry: [] }).events).toHaveLength(0);
    expect(normalizeMetaWebhookPayload(null).events).toHaveLength(0);
    expect(normalizeMetaWebhookPayload('nonsense').ignored).toBe(1);
  });
});

describe('WhatsApp Cloud API payloads', () => {
  const PHONE_ID = '109876543210987';
  const WA_ID = '8801712345678';

  it('normalizes an inbound text message with the phone number id as the account and the wa_id as the customer', () => {
    const result = normalizeMetaWebhookPayload({
      object: 'whatsapp_business_account',
      entry: [
        {
          id: 'waba-1',
          changes: [
            {
              field: 'messages',
              value: {
                messaging_product: 'whatsapp',
                metadata: { display_phone_number: '8801700000000', phone_number_id: PHONE_ID },
                contacts: [{ wa_id: WA_ID, profile: { name: 'Karim Shopper' } }],
                messages: [{ from: WA_ID, id: 'wamid.in1', timestamp: 1734567890000, type: 'text', text: { body: 'Order kothay?' } }],
              },
            },
          ],
        },
      ],
    });
    expect(result.events).toHaveLength(1);
    const event = result.events[0]!;
    expect(event.platform).toBe('WHATSAPP');
    expect(event.accountExternalId).toBe(PHONE_ID);
    expect(event.customerExternalId).toBe(WA_ID);
    expect(event.customerDisplayName).toBe('Karim Shopper');
    expect(event.direction).toBe('INBOUND');
    expect(event.text).toBe('Order kothay?');
    expect(event.externalMessageId).toBe('wamid.in1');
  });

  it('normalizes media as metadata-only attachments (no URLs — Cloud API media needs authenticated download)', () => {
    const result = normalizeMetaWebhookPayload({
      object: 'whatsapp_business_account',
      entry: [
        {
          id: 'waba-1',
          changes: [
            {
              field: 'messages',
              value: {
                metadata: { phone_number_id: PHONE_ID },
                messages: [
                  {
                    from: WA_ID,
                    id: 'wamid.in2',
                    timestamp: 1734567891000,
                    type: 'image',
                    image: { id: 'media-1', mime_type: 'image/jpeg', caption: 'Screenshot' },
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    const event = result.events[0]!;
    expect(event.text).toBe('Screenshot');
    expect(event.attachments).toEqual([
      { externalAttachmentId: 'media-1', type: 'image', url: null, mimeType: 'image/jpeg', filename: null, sizeBytes: null, metadata: null },
    ]);
    expect(event.messageType).toBe('text_with_attachments');
  });

  it('turns statuses into SENT/DELIVERY/READ/FAILED updates for our outgoing messages', () => {
    const result = normalizeMetaWebhookPayload({
      object: 'whatsapp_business_account',
      entry: [
        {
          id: 'waba-1',
          changes: [
            {
              field: 'messages',
              value: {
                metadata: { phone_number_id: PHONE_ID },
                statuses: [
                  { id: 'wamid.s1', status: 'sent', timestamp: 1 },
                  { id: 'wamid.s1', status: 'delivered', timestamp: 2 },
                  { id: 'wamid.s1', status: 'read', timestamp: 3 },
                  {
                    id: 'wamid.s2',
                    status: 'failed',
                    timestamp: 4,
                    errors: [{ code: 131047, title: 'Re-engagement message', error_data: { details: 'More than 24 hours have passed' } }],
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    expect(result.events).toHaveLength(0);
    expect(result.statusEvents).toHaveLength(4);
    expect(result.statusEvents[0]).toMatchObject({ kind: 'SENT', externalMessageIds: ['wamid.s1'], accountExternalId: PHONE_ID });
    expect(result.statusEvents[1]).toMatchObject({ kind: 'DELIVERY' });
    expect(result.statusEvents[2]).toMatchObject({ kind: 'READ' });
    expect(result.statusEvents[3]).toMatchObject({ kind: 'FAILED', failureCode: '131047' });
    expect(result.statusEvents[3]!.failureMessage).toContain('Re-engagement message');
  });
});

describe('delivery and read receipts on Messenger/Instagram', () => {
  it('extracts Messenger delivery mids and the read watermark as status events', () => {
    const result = normalizeMetaWebhookPayload({
      object: 'page',
      entry: [
        {
          id: PAGE_ID,
          messaging: [
            { sender: { id: PSID }, recipient: { id: PAGE_ID }, delivery: { mids: ['m_a', 'm_b'], watermark: 1734567890000 } },
            { sender: { id: PSID }, recipient: { id: PAGE_ID }, read: { watermark: 1734567895000 } },
          ],
        },
      ],
    });
    expect(result.statusEvents).toHaveLength(2);
    expect(result.statusEvents[0]).toMatchObject({ kind: 'DELIVERY', externalMessageIds: ['m_a', 'm_b'] });
    expect(result.statusEvents[1]!.kind).toBe('READ');
    expect(result.statusEvents[1]!.watermark?.getTime()).toBe(1734567895000);
  });

  it('extracts Instagram read receipts the same way without assuming identical payloads', () => {
    const result = normalizeMetaWebhookPayload({
      object: 'instagram',
      entry: [
        {
          id: IG_ACCOUNT_ID,
          messaging: [{ sender: { id: IGSID }, recipient: { id: IG_ACCOUNT_ID }, read: { mid: 'ig_1' } }],
        },
      ],
    });
    expect(result.statusEvents).toHaveLength(1);
    expect(result.statusEvents[0]).toMatchObject({ kind: 'READ', platform: 'INSTAGRAM', externalMessageIds: ['ig_1'] });
  });
});
