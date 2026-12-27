import { describe, expect, it, vi } from 'vitest';
import {
  createInstagramAdapter,
  createMessengerAdapter,
  createMessagingAdapters,
  createWhatsAppAdapter,
  MessagingSendError,
} from '@/features/communications/infrastructure/messaging/adapters';

/*
 * Send adapters against MOCKED Meta responses. Each platform has its own
 * endpoint, token and identifier rules — these tests pin exactly that, so a
 * future refactor cannot silently mix Messenger/Instagram/WhatsApp semantics.
 */

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

describe('Messenger send adapter (Page Send API)', () => {
  it('POSTs /{page-id}/messages with the PSID recipient, RESPONSE type and the Page token', async () => {
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      expect(String(url)).toBe('https://graph.facebook.com/v27.0/111222333/messages');
      expect(init?.method).toBe('POST');
      expect((init?.headers as Record<string, string>).authorization).toBe('Bearer page-token');
      const body = JSON.parse(String(init?.body));
      expect(body).toEqual({ recipient: { id: 'psid-9' }, messaging_type: 'RESPONSE', message: { text: 'Hello there' } });
      return jsonResponse({ recipient_id: 'psid-9', message_id: 'm_sent_1' });
    });
    const adapter = createMessengerAdapter('v27.0', fetchImpl);
    const result = await adapter.sendText({ accountExternalId: '111222333', accessToken: 'page-token', recipientExternalId: 'psid-9', text: 'Hello there' });
    expect(result).toEqual({ externalMessageId: 'm_sent_1', status: 'SENT' });
  });

  it('surfaces platform refusals as MessagingSendError with the code, never the token', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ error: { message: '(#10) This message is sent outside of allowed window.', code: 10 } }, 400));
    const adapter = createMessengerAdapter('v27.0', fetchImpl);
    const error = await adapter
      .sendText({ accountExternalId: '111222333', accessToken: 'secret-token', recipientExternalId: 'psid-9', text: 'hi' })
      .then(() => null)
      .catch((caught: unknown) => caught as MessagingSendError);
    expect(error).toBeInstanceOf(MessagingSendError);
    expect(error?.code).toBe('10');
    expect(error?.userMessage).toContain('outside of allowed window');
    expect(error?.userMessage).not.toContain('secret-token');
  });
});

describe('Instagram send adapter (linked-Page messaging API — NOT Instagram Login)', () => {
  it('POSTs the LINKED PAGE /messages endpoint with the IGSID recipient and Page token', async () => {
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      // The Facebook-Login path: graph.facebook.com/{page-id}/messages — never
      // graph.instagram.com and never the IG account id as the endpoint.
      expect(String(url)).toBe('https://graph.facebook.com/v27.0/999888777/messages');
      expect(String(url)).not.toContain('graph.instagram.com');
      const body = JSON.parse(String(init?.body));
      expect(body.recipient).toEqual({ id: 'igsid-5' });
      expect((init?.headers as Record<string, string>).authorization).toBe('Bearer linked-page-token');
      return jsonResponse({ recipient_id: 'igsid-5', message_id: 'ig_sent_1' });
    });
    const adapter = createInstagramAdapter('v27.0', fetchImpl);
    const result = await adapter.sendText({ accountExternalId: '999888777', accessToken: 'linked-page-token', recipientExternalId: 'igsid-5', text: 'Hi from IG' });
    expect(result.externalMessageId).toBe('ig_sent_1');
  });
});

describe('WhatsApp Cloud API adapter', () => {
  it('POSTs /{phone-number-id}/messages with messaging_product whatsapp and the wa_id recipient', async () => {
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      expect(String(url)).toBe('https://graph.facebook.com/v27.0/109876543210987/messages');
      const body = JSON.parse(String(init?.body));
      expect(body).toEqual({
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: '8801712345678',
        type: 'text',
        text: { preview_url: false, body: 'Your order shipped' },
      });
      return jsonResponse({ messaging_product: 'whatsapp', messages: [{ id: 'wamid.123' }] });
    });
    const adapter = createWhatsAppAdapter('v27.0', fetchImpl);
    const result = await adapter.sendText({ accountExternalId: '109876543210987', accessToken: 'wa-token', recipientExternalId: '8801712345678', text: 'Your order shipped' });
    expect(result).toEqual({ externalMessageId: 'wamid.123', status: 'SENT' });
  });

  it('sends an approved template with name and language code', async () => {
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      expect(body.type).toBe('template');
      expect(body.template).toEqual({ name: 'order_update', language: { code: 'en_US' } });
      return jsonResponse({ messages: [{ id: 'wamid.tpl1' }] });
    });
    const adapter = createWhatsAppAdapter('v27.0', fetchImpl);
    const result = await adapter.sendTemplate!({
      accountExternalId: '109876543210987',
      accessToken: 'wa-token',
      recipientExternalId: '8801712345678',
      templateName: 'order_update',
      templateLanguage: 'en_US',
    });
    expect(result.externalMessageId).toBe('wamid.tpl1');
  });

  it('treats HTTP success WITHOUT a message id as a refusal, never as an accepted send', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ messaging_product: 'whatsapp' }));
    const adapter = createWhatsAppAdapter('v27.0', fetchImpl);
    const error = await adapter
      .sendTemplate!({
        accountExternalId: '109876543210987',
        accessToken: 'wa-token',
        recipientExternalId: '8801712345678',
        templateName: 'order_update',
        templateLanguage: 'en',
      })
      .then(() => null)
      .catch((caught: unknown) => caught as MessagingSendError);
    expect(error).toBeInstanceOf(MessagingSendError);
    expect(error?.code).toBe('NO_MESSAGE_ID');
  });

  it('surfaces template refusals (unapproved template) with Meta’s code and message', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({ error: { message: '(#132000) Template not found', code: 132000 } }, 400),
    );
    const adapter = createWhatsAppAdapter('v27.0', fetchImpl);
    const error = await adapter
      .sendTemplate!({
        accountExternalId: '109876543210987',
        accessToken: 'wa-token-secret',
        recipientExternalId: '8801712345678',
        templateName: 'not_approved',
        templateLanguage: 'en',
      })
      .then(() => null)
      .catch((caught: unknown) => caught as MessagingSendError);
    expect(error?.code).toBe('132000');
    expect(error?.userMessage).toContain('Template not found');
    expect(error?.userMessage).not.toContain('wa-token-secret');
  });
});

describe('adapter set', () => {
  it('provides one adapter per platform, each bound to its own rules', () => {
    const set = createMessagingAdapters('v27.0', (async () => jsonResponse({})) as never);
    expect(set.MESSENGER.platform).toBe('MESSENGER');
    expect(set.INSTAGRAM.platform).toBe('INSTAGRAM');
    expect(set.WHATSAPP.platform).toBe('WHATSAPP');
    expect(set.MESSENGER.sendTemplate).toBeUndefined();
    expect(set.WHATSAPP.sendTemplate).toBeDefined();
  });
});
