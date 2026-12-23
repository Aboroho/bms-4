import 'server-only';

/**
 * Platform messaging adapters — the ONE place that knows how a message is
 * actually sent on each platform. Token types, account identifiers and
 * endpoints never mix:
 *
 * - Messenger: Page Send API — POST /{page-id}/messages with the PAGE access
 *   token and the customer's PSID as recipient.
 * - Instagram: the linked-Page messaging API (Facebook Login path) —
 *   POST /{linked-page-id}/messages with the Page token and the customer's
 *   IGSID as recipient. The separate Instagram Login API
 *   (graph.instagram.com) is deliberately NOT used — connected accounts in
 *   this integration always come through their linked Facebook Page.
 * - WhatsApp: Cloud API — POST /{phone-number-id}/messages with the WhatsApp
 *   access token (system user token) and the customer's wa_id.
 *
 * Every adapter takes an injectable fetch so tests run against mocked Meta
 * responses with no real credentials. Access tokens never appear in errors.
 */

export type MessagingPlatformKey = 'MESSENGER' | 'INSTAGRAM' | 'WHATSAPP';

export type SendTextParams = {
  /** The account-side identifier: Page id (Messenger/IG linked Page) or phone number id (WhatsApp). */
  accountExternalId: string;
  accessToken: string;
  /** The customer-side identifier: PSID, IGSID or wa_id. */
  recipientExternalId: string;
  text: string;
};

export type SendTemplateParams = {
  accountExternalId: string;
  accessToken: string;
  recipientExternalId: string;
  /** Approved template name + language (WhatsApp). */
  templateName: string;
  templateLanguage: string;
};

export type SendResult = {
  /** The platform's message id for the accepted send (mid / wamid). */
  externalMessageId: string;
  /** Status right after the API accepted the send. */
  status: 'SENT';
};

/** A send the platform refused — carries a staff-understandable reason. */
export class MessagingSendError extends Error {
  readonly code: string;
  readonly userMessage: string;
  constructor(code: string, userMessage: string) {
    super(userMessage);
    this.name = 'MessagingSendError';
    this.code = code;
    this.userMessage = userMessage;
  }
}

export type MessagingAdapter = {
  platform: MessagingPlatformKey;
  /** Plain text — supported on all three platforms. */
  sendText(params: SendTextParams): Promise<SendResult>;
  /** Approved template message — WhatsApp only. */
  sendTemplate?(params: SendTemplateParams): Promise<SendResult>;
};

export type MetaFetch = (input: string, init?: RequestInit) => Promise<Response>;

const GRAPH_BASE = 'https://graph.facebook.com';

async function postGraph(fetchImpl: MetaFetch, url: string, token: string, body: unknown): Promise<Record<string, unknown>> {
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  let parsed: unknown = null;
  try {
    parsed = await response.json();
  } catch {
    parsed = null;
  }
  const record = typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {};
  if (!response.ok || record.error) {
    const error = typeof record.error === 'object' && record.error !== null ? (record.error as Record<string, unknown>) : {};
    const code = error.code !== undefined ? String(error.code) : `HTTP_${response.status}`;
    const message = typeof error.message === 'string' ? error.message : `Meta refused the message (HTTP ${response.status}).`;
    throw new MessagingSendError(code, message.slice(0, 400));
  }
  return record;
}

/** Extracts the platform message id from a Messenger/IG send response. */
function messengerMessageId(record: Record<string, unknown>): string {
  const id = typeof record.message_id === 'string' ? record.message_id : null;
  if (!id) throw new MessagingSendError('NO_MESSAGE_ID', 'Meta accepted the request but returned no message id.');
  return id;
}

/** Messenger Platform Page Send API. */
export function createMessengerAdapter(version: string, fetchImpl: MetaFetch = fetch): MessagingAdapter {
  return {
    platform: 'MESSENGER',
    async sendText({ accountExternalId, accessToken, recipientExternalId, text }) {
      const record = await postGraph(fetchImpl, `${GRAPH_BASE}/${version}/${encodeURIComponent(accountExternalId)}/messages`, accessToken, {
        recipient: { id: recipientExternalId },
        messaging_type: 'RESPONSE',
        message: { text },
      });
      return { externalMessageId: messengerMessageId(record), status: 'SENT' };
    },
  };
}

/**
 * Instagram messaging through the linked Facebook Page (Facebook Login path).
 * The endpoint is the LINKED PAGE's /messages with the Page access token and
 * the customer's IGSID — not the Instagram Login API.
 */
export function createInstagramAdapter(version: string, fetchImpl: MetaFetch = fetch): MessagingAdapter {
  return {
    platform: 'INSTAGRAM',
    async sendText({ accountExternalId, accessToken, recipientExternalId, text }) {
      const record = await postGraph(fetchImpl, `${GRAPH_BASE}/${version}/${encodeURIComponent(accountExternalId)}/messages`, accessToken, {
        recipient: { id: recipientExternalId },
        messaging_type: 'RESPONSE',
        message: { text },
      });
      return { externalMessageId: messengerMessageId(record), status: 'SENT' };
    },
  };
}

/** WhatsApp Cloud API messages endpoint. */
export function createWhatsAppAdapter(version: string, fetchImpl: MetaFetch = fetch): MessagingAdapter {
  const messagesUrl = (phoneNumberId: string) => `${GRAPH_BASE}/${version}/${encodeURIComponent(phoneNumberId)}/messages`;
  const whatsappMessageId = (record: Record<string, unknown>): string => {
    const messages = Array.isArray(record.messages) ? record.messages : [];
    const first = typeof messages[0] === 'object' && messages[0] !== null ? (messages[0] as Record<string, unknown>) : {};
    const id = typeof first.id === 'string' ? first.id : null;
    if (!id) throw new MessagingSendError('NO_MESSAGE_ID', 'WhatsApp accepted the request but returned no message id.');
    return id;
  };
  return {
    platform: 'WHATSAPP',
    async sendText({ accountExternalId, accessToken, recipientExternalId, text }) {
      const record = await postGraph(fetchImpl, messagesUrl(accountExternalId), accessToken, {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: recipientExternalId,
        type: 'text',
        text: { preview_url: false, body: text },
      });
      return { externalMessageId: whatsappMessageId(record), status: 'SENT' };
    },
    async sendTemplate({ accountExternalId, accessToken, recipientExternalId, templateName, templateLanguage }) {
      const record = await postGraph(fetchImpl, messagesUrl(accountExternalId), accessToken, {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: recipientExternalId,
        type: 'template',
        template: { name: templateName, language: { code: templateLanguage } },
      });
      return { externalMessageId: whatsappMessageId(record), status: 'SENT' };
    },
  };
}

export type MessagingAdapterSet = Record<MessagingPlatformKey, MessagingAdapter>;

/** The adapter set for one Graph API version — injectable for tests. */
export function createMessagingAdapters(version: string, fetchImpl: MetaFetch = fetch): MessagingAdapterSet {
  return {
    MESSENGER: createMessengerAdapter(version, fetchImpl),
    INSTAGRAM: createInstagramAdapter(version, fetchImpl),
    WHATSAPP: createWhatsAppAdapter(version, fetchImpl),
  };
}
