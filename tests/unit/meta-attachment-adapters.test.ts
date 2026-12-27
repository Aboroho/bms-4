import { describe, expect, it, vi } from 'vitest';
import {
  createInstagramAdapter,
  createMessengerAdapter,
  createWhatsAppAdapter,
  MessagingSendError,
} from '@/features/communications/infrastructure/messaging/adapters';

/*
 * Attachment sending against MOCKED Meta responses. Pins the per-platform
 * upload→send sequences:
 *  - Messenger/Instagram: multipart upload to /{page-id}/message_attachments
 *    (Instagram via its LINKED PAGE — never graph.instagram.com), then a
 *    /messages send referencing the reusable attachment_id; captions are
 *    NOT sent here (the pipeline sends them as their own text message).
 *  - WhatsApp: multipart upload to /{phone-number-id}/media, then a
 *    /messages media send carrying id + caption/filename where supported.
 * Tokens must never leak into errors.
 */

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

describe('Messenger attachment adapter', () => {
  it('uploads via message_attachments then sends by attachment_id', async () => {
    const calls: Array<{ url: string; auth?: string; bodyText?: string }> = [];
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      if (String(url).endsWith('/message_attachments')) {
        const form = init?.body as FormData;
        calls.push({ url: String(url), auth: headers.authorization, bodyText: String(form.get('message')) });
        expect(form.get('filedata')).toBeInstanceOf(Blob);
        return jsonResponse({ attachment_id: 'att_123' });
      }
      calls.push({ url: String(url), auth: headers.authorization, bodyText: String(init?.body) });
      return jsonResponse({ recipient_id: 'psid-9', message_id: 'm_att_1' });
    });
    const adapter = createMessengerAdapter('v27.0', fetchImpl);
    const result = await adapter.sendAttachment!({
      accountExternalId: '111222333',
      accessToken: 'page-token',
      recipientExternalId: 'psid-9',
      bytes: PNG_BYTES,
      filename: 'photo.png',
      mimeType: 'image/png',
      kind: 'image',
      caption: 'ignored by messenger adapter',
    });
    expect(result).toEqual({ externalMessageId: 'm_att_1', status: 'SENT', providerAttachmentId: 'att_123' });
    expect(calls[0]?.url).toBe('https://graph.facebook.com/v27.0/111222333/message_attachments');
    expect(calls[0]?.auth).toBe('Bearer page-token');
    expect(JSON.parse(calls[0]!.bodyText!)).toEqual({ attachment: { type: 'image', payload: { is_reusable: true } } });
    expect(calls[1]?.url).toBe('https://graph.facebook.com/v27.0/111222333/messages');
    expect(JSON.parse(calls[1]!.bodyText!)).toEqual({
      recipient: { id: 'psid-9' },
      messaging_type: 'RESPONSE',
      message: { attachment: { type: 'image', payload: { attachment_id: 'att_123' } } },
    });
  });

  it('maps document kind to the "file" attachment type', async () => {
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).endsWith('/message_attachments')) {
        const form = init?.body as FormData;
        expect(JSON.parse(String(form.get('message')))).toEqual({ attachment: { type: 'file', payload: { is_reusable: true } } });
        return jsonResponse({ attachment_id: 'att_doc' });
      }
      return jsonResponse({ message_id: 'm_doc' });
    });
    const adapter = createMessengerAdapter('v27.0', fetchImpl);
    const result = await adapter.sendAttachment!({
      accountExternalId: '111',
      accessToken: 't',
      recipientExternalId: 'psid-1',
      bytes: new Uint8Array([0x25, 0x50, 0x44, 0x46]),
      filename: 'invoice.pdf',
      mimeType: 'application/pdf',
      kind: 'document',
    });
    expect(result.providerAttachmentId).toBe('att_doc');
  });

  it('upload refusal surfaces as MessagingSendError without the token', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ error: { message: '(#100) Invalid file', code: 100 } }, 400));
    const adapter = createMessengerAdapter('v27.0', fetchImpl);
    const error = await adapter
      .sendAttachment!({
        accountExternalId: '111',
        accessToken: 'secret-token',
        recipientExternalId: 'psid-1',
        bytes: PNG_BYTES,
        filename: 'x.png',
        mimeType: 'image/png',
        kind: 'image',
      })
      .catch((caught: unknown) => caught as MessagingSendError);
    expect(error).toBeInstanceOf(MessagingSendError);
    expect((error as MessagingSendError).code).toBe('100');
    expect((error as MessagingSendError).userMessage).not.toContain('secret-token');
  });
});

describe('Instagram attachment adapter (linked Page, NOT Instagram Login API)', () => {
  it('uploads and sends through the linked page endpoint with the IGSID recipient', async () => {
    const urls: string[] = [];
    const fetchImpl = vi.fn(async (url: string) => {
      urls.push(String(url));
      if (String(url).endsWith('/message_attachments')) return jsonResponse({ attachment_id: 'att_ig' });
      return jsonResponse({ recipient_id: 'igsid-5', message_id: 'ig_att_1' });
    });
    const adapter = createInstagramAdapter('v27.0', fetchImpl);
    const result = await adapter.sendAttachment!({
      accountExternalId: 'linked-page-777',
      accessToken: 'linked-page-token',
      recipientExternalId: 'igsid-5',
      bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0]),
      filename: 'shot.jpg',
      mimeType: 'image/jpeg',
      kind: 'image',
    });
    expect(result.externalMessageId).toBe('ig_att_1');
    expect(urls).toEqual([
      'https://graph.facebook.com/v27.0/linked-page-777/message_attachments',
      'https://graph.facebook.com/v27.0/linked-page-777/messages',
    ]);
    for (const url of urls) expect(url).not.toContain('graph.instagram.com');
  });
});

describe('WhatsApp attachment adapter', () => {
  it('uploads to /media then sends an image message with caption', async () => {
    const bodies: unknown[] = [];
    const urls: string[] = [];
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      urls.push(String(url));
      if (String(url).endsWith('/media')) {
        const form = init?.body as FormData;
        expect(form.get('messaging_product')).toBe('whatsapp');
        expect(form.get('type')).toBe('image/png');
        expect(form.get('file')).toBeInstanceOf(Blob);
        return jsonResponse({ id: 'media-42' });
      }
      bodies.push(JSON.parse(String(init?.body)));
      return jsonResponse({ messaging_product: 'whatsapp', messages: [{ id: 'wamid.att1' }] });
    });
    const adapter = createWhatsAppAdapter('v27.0', fetchImpl);
    const result = await adapter.sendAttachment!({
      accountExternalId: '109876543210987',
      accessToken: 'wa-token',
      recipientExternalId: '8801712345678',
      bytes: PNG_BYTES,
      filename: 'photo.png',
      mimeType: 'image/png',
      kind: 'image',
      caption: 'Here is the product',
    });
    expect(result).toEqual({ externalMessageId: 'wamid.att1', status: 'SENT', providerAttachmentId: 'media-42' });
    expect(urls[0]).toBe('https://graph.facebook.com/v27.0/109876543210987/media');
    expect(bodies[0]).toEqual({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: '8801712345678',
      type: 'image',
      image: { id: 'media-42', caption: 'Here is the product' },
    });
  });

  it('documents carry the filename; stickers and audio carry no caption', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).endsWith('/media')) return jsonResponse({ id: 'media-x' });
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return jsonResponse({ messages: [{ id: `wamid.${bodies.length}` }] });
    });
    const adapter = createWhatsAppAdapter('v27.0', fetchImpl);
    await adapter.sendAttachment!({
      accountExternalId: '109',
      accessToken: 't',
      recipientExternalId: '8801',
      bytes: new Uint8Array([0x25, 0x50, 0x44, 0x46]),
      filename: 'invoice.pdf',
      mimeType: 'application/pdf',
      kind: 'document',
      caption: 'Your invoice',
    });
    expect(bodies[0]).toMatchObject({ type: 'document', document: { id: 'media-x', caption: 'Your invoice', filename: 'invoice.pdf' } });

    await adapter.sendAttachment!({
      accountExternalId: '109',
      accessToken: 't',
      recipientExternalId: '8801',
      bytes: new Uint8Array([1, 2, 3]),
      filename: 'voice.ogg',
      mimeType: 'audio/ogg',
      kind: 'audio',
      caption: 'must be dropped',
    });
    expect(bodies[1]).toMatchObject({ type: 'audio', audio: { id: 'media-x' } });
    expect(JSON.stringify(bodies[1])).not.toContain('must be dropped');
  });

  it('a media-upload refusal never reaches the messages endpoint', async () => {
    let messagesCalled = false;
    const fetchImpl = vi.fn(async (url: string) => {
      if (String(url).endsWith('/media')) return jsonResponse({ error: { message: '(#132000) Unsupported media', code: 132000 } }, 400);
      messagesCalled = true;
      return jsonResponse({ messages: [{ id: 'wamid.nope' }] });
    });
    const adapter = createWhatsAppAdapter('v27.0', fetchImpl);
    const error = await adapter
      .sendAttachment!({
        accountExternalId: '109',
        accessToken: 'wa-secret',
        recipientExternalId: '8801',
        bytes: PNG_BYTES,
        filename: 'x.png',
        mimeType: 'image/png',
        kind: 'image',
      })
      .catch((caught: unknown) => caught as MessagingSendError);
    expect(error).toBeInstanceOf(MessagingSendError);
    expect((error as MessagingSendError).code).toBe('132000');
    expect(messagesCalled).toBe(false);
  });
});
