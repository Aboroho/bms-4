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
  /**
   * Native quoted-reply target: the ORIGINAL message's platform id (mid or
   * wamid), resolved server-side from the stored message. Messenger/Instagram
   * send it as top-level `reply_to: {mid}`; WhatsApp as top-level
   * `context: {message_id}`. Null/absent = ordinary send, no field emitted.
   */
  replyToExternalId?: string | null;
};

export type SendTemplateParams = {
  accountExternalId: string;
  accessToken: string;
  recipientExternalId: string;
  /** Approved template name + language (WhatsApp). */
  templateName: string;
  templateLanguage: string;
};

export type SendAttachmentParams = {
  accountExternalId: string;
  accessToken: string;
  recipientExternalId: string;
  /** The binary to upload (already validated/sniffed server-side). */
  bytes: Uint8Array;
  filename: string;
  mimeType: string;
  kind: 'image' | 'video' | 'audio' | 'document' | 'sticker';
  /** Caption — only carried where the platform supports it (WhatsApp image/video/document). */
  caption?: string | null;
  /** Native quoted-reply target platform id, as in SendTextParams. */
  replyToExternalId?: string | null;
};

export type SendResult = {
  /** The platform's message id for the accepted send (mid / wamid). */
  externalMessageId: string;
  /** Status right after the API accepted the send. */
  status: 'SENT';
  /** Platform-side uploaded-media/attachment id when the provider issues one (WhatsApp media id, Messenger attachment_id). */
  providerAttachmentId?: string | null;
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
  /**
   * Uploads the binary through the platform’s media API and sends it as one
   * message (provisional BMS rows are created one per attachment because
   * every provider message carries exactly one attachment).
   */
  sendAttachment?(params: SendAttachmentParams): Promise<SendResult>;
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

/** Multipart POST variant (media uploads) — same error semantics as postGraph; the token goes in the Authorization header. */
async function postGraphMultipart(fetchImpl: MetaFetch, url: string, token: string, form: FormData): Promise<Record<string, unknown>> {
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
    body: form,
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
    const message = typeof error.message === 'string' ? error.message : `Meta refused the upload (HTTP ${response.status}).`;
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

/** Copies bytes into a fresh ArrayBuffer-backed view for FormData/Blob assembly. */
function blobPartOf(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  return copy;
}

/** Page attachment type for the Send API payload (documents travel as "file"). */
function pageAttachmentType(kind: SendAttachmentParams['kind']): string {
  switch (kind) {
    case 'image':
      return 'image';
    case 'video':
      return 'video';
    case 'audio':
      return 'audio';
    default:
      return 'file';
  }
}

/**
 * Shared Page attachment flow for Messenger AND Instagram-through-linked-Page:
 * upload the binary via POST /{page-id}/message_attachments (reusable
 * attachment), then send it by attachment_id. Instagram deliberately uses
 * this same linked-Page API — the standalone Instagram Login API is not used.
 */
async function sendPageAttachment(
  fetchImpl: MetaFetch,
  version: string,
  params: SendAttachmentParams,
): Promise<SendResult> {
  const { accountExternalId, accessToken, recipientExternalId, bytes, mimeType, kind } = params;
  const type = pageAttachmentType(kind);
  const form = new FormData();
  form.append('message', JSON.stringify({ attachment: { type, payload: { is_reusable: true } } }));
  form.append('filedata', new Blob([blobPartOf(bytes)], { type: mimeType }), params.filename);
  const uploaded = await postGraphMultipart(
    fetchImpl,
    `${GRAPH_BASE}/${version}/${encodeURIComponent(accountExternalId)}/message_attachments`,
    accessToken,
    form,
  );
  const attachmentId = typeof uploaded.attachment_id === 'string' ? uploaded.attachment_id : null;
  if (!attachmentId) throw new MessagingSendError('NO_ATTACHMENT_ID', 'Meta accepted the upload but returned no attachment id.');
  const record = await postGraph(fetchImpl, `${GRAPH_BASE}/${version}/${encodeURIComponent(accountExternalId)}/messages`, accessToken, {
    recipient: { id: recipientExternalId },
    messaging_type: 'RESPONSE',
    message: { attachment: { type, payload: { attachment_id: attachmentId } } },
    // Instagram (linked-Page path) and Messenger both document the same
    // top-level reply_to for text AND media replies.
    ...(params.replyToExternalId ? { reply_to: { mid: params.replyToExternalId } } : {}),
  });
  return { externalMessageId: messengerMessageId(record), status: 'SENT', providerAttachmentId: attachmentId };
}

/** Messenger Platform Page Send API. */
export function createMessengerAdapter(version: string, fetchImpl: MetaFetch = fetch): MessagingAdapter {
  return {
    platform: 'MESSENGER',
    async sendText({ accountExternalId, accessToken, recipientExternalId, text, replyToExternalId }) {
      const record = await postGraph(fetchImpl, `${GRAPH_BASE}/${version}/${encodeURIComponent(accountExternalId)}/messages`, accessToken, {
        recipient: { id: recipientExternalId },
        messaging_type: 'RESPONSE',
        message: { text },
        // Official Send API: top-level reply_to quoting the original mid.
        ...(replyToExternalId ? { reply_to: { mid: replyToExternalId } } : {}),
      });
      return { externalMessageId: messengerMessageId(record), status: 'SENT' };
    },
    async sendAttachment(params) {
      return sendPageAttachment(fetchImpl, version, params);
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
    async sendText({ accountExternalId, accessToken, recipientExternalId, text, replyToExternalId }) {
      const record = await postGraph(fetchImpl, `${GRAPH_BASE}/${version}/${encodeURIComponent(accountExternalId)}/messages`, accessToken, {
        recipient: { id: recipientExternalId },
        messaging_type: 'RESPONSE',
        message: { text },
        // Instagram Messaging (linked-Page path) documents the same top-level
        // reply_to {mid} for replies to a specific message in the chat.
        ...(replyToExternalId ? { reply_to: { mid: replyToExternalId } } : {}),
      });
      return { externalMessageId: messengerMessageId(record), status: 'SENT' };
    },
    async sendAttachment(params) {
      // accountExternalId here is the LINKED PAGE id (resolved by the send
      // pipeline) — attachments upload/send through the Page API exactly
      // like Messenger; the Instagram Login API is never used.
      return sendPageAttachment(fetchImpl, version, params);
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
    async sendText({ accountExternalId, accessToken, recipientExternalId, text, replyToExternalId }) {
      const record = await postGraph(fetchImpl, messagesUrl(accountExternalId), accessToken, {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: recipientExternalId,
        type: 'text',
        text: { preview_url: false, body: text },
        // WhatsApp contextual replies: top-level context with the quoted
        // message's wamid (templates never carry it — Meta shows no quote
        // bubble for template replies).
        ...(replyToExternalId ? { context: { message_id: replyToExternalId } } : {}),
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
    async sendAttachment({ accountExternalId, accessToken, recipientExternalId, bytes, filename, mimeType, kind, caption, replyToExternalId }) {
      // 1) Upload the binary to the phone number’s media endpoint.
      const form = new FormData();
      form.append('messaging_product', 'whatsapp');
      form.append('type', mimeType);
      form.append('file', new Blob([blobPartOf(bytes)], { type: mimeType }), filename);
      const uploaded = await postGraphMultipart(fetchImpl, `${GRAPH_BASE}/${version}/${encodeURIComponent(accountExternalId)}/media`, accessToken, form);
      const mediaId = typeof uploaded.id === 'string' ? uploaded.id : null;
      if (!mediaId) throw new MessagingSendError('NO_MEDIA_ID', 'WhatsApp accepted the upload but returned no media id.');
      // 2) Send one media message referencing the uploaded media id.
      const mediaPayload: Record<string, unknown> = { id: mediaId };
      const supportsCaption = kind === 'image' || kind === 'video' || kind === 'document';
      if (supportsCaption && caption) mediaPayload.caption = caption;
      if (kind === 'document') mediaPayload.filename = filename;
      const record = await postGraph(fetchImpl, messagesUrl(accountExternalId), accessToken, {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: recipientExternalId,
        type: kind,
        [kind]: mediaPayload,
        // Contextual replies work for media sends too (context sits alongside
        // the message-type payload, not inside it).
        ...(replyToExternalId ? { context: { message_id: replyToExternalId } } : {}),
      });
      return { externalMessageId: whatsappMessageId(record), status: 'SENT', providerAttachmentId: mediaId };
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
