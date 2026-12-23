/**
 * Normalisation of Meta messaging webhook payloads into one internal shape.
 *
 * Meta delivers two different webhook objects here:
 *
 *  - `object: "page"` — Facebook Messenger for Pages. Entries carry either a
 *    `messaging` array (Messenger Platform events, subscribed via `messages`
 *    and `message_echoes`) or `changes` with `field: "messages"`.
 *  - `object: "instagram"` — Instagram messaging. Entries carry a `messaging`
 *    array with Instagram-scoped IDs. The structure is SIMILAR to Messenger's
 *    but is parsed by its own branch; nothing assumes the two are identical.
 *
 * The customer-side participant is resolved carefully: for an INBOUND message
 * the customer is the sender; for an OUTBOUND Page message (echo) the Page is
 * the sender and the customer is the RECIPIENT — `recipient.id` is the
 * customer's PSID/IGSID, never the Page ID.
 *
 * Unsupported or malformed events are ignored safely, never thrown.
 */

export type NormalizedAttachment = {
  externalAttachmentId: string | null;
  type: string;
  url: string | null;
  mimeType: string | null;
  filename: string | null;
  sizeBytes: number | null;
  metadata: Record<string, unknown> | null;
};

export type NormalizedMessageEvent = {
  /** Page ID (Messenger) or Instagram account ID — how the connected account is resolved. */
  accountExternalId: string;
  platform: 'MESSENGER' | 'INSTAGRAM';
  externalMessageId: string;
  direction: 'INBOUND' | 'OUTBOUND';
  senderExternalId: string;
  recipientExternalId: string;
  /** The customer-side participant: sender for inbound, recipient for echoes. */
  customerExternalId: string;
  text: string | null;
  messageType: string;
  sentAt: Date;
  attachments: NormalizedAttachment[];
};

export type NormalizationResult = {
  object: string;
  events: NormalizedMessageEvent[];
  /** Events that were present but unsupported/ignored. */
  ignored: number;
};

const MAX_TEXT_LENGTH = 4000;

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function asId(value: unknown): string | null {
  if (typeof value === 'string' && value.length > 0) return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function timestampOf(value: unknown): Date {
  const ms = typeof value === 'number' && Number.isFinite(value) ? value : Number(value);
  // Meta sends epoch milliseconds; accept epoch seconds defensively.
  if (Number.isFinite(ms) && ms > 0) return new Date(ms < 10_000_000_000 ? ms * 1000 : ms);
  return new Date();
}

function normalizeAttachments(message: Record<string, unknown>): NormalizedAttachment[] {
  return asArray(message.attachments)
    .map((raw): NormalizedAttachment | null => {
      const attachment = asRecord(raw);
      if (!attachment) return null;
      const payload = asRecord(attachment.payload);
      const url = payload && typeof payload.url === 'string' ? payload.url : null;
      const type = typeof attachment.type === 'string' && attachment.type ? attachment.type.slice(0, 40) : 'file';
      return {
        externalAttachmentId: asId(attachment.id),
        type,
        url,
        mimeType: typeof attachment.mime_type === 'string' ? attachment.mime_type.slice(0, 120) : null,
        filename: typeof attachment.name === 'string' ? attachment.name.slice(0, 255) : null,
        sizeBytes: typeof attachment.size === 'number' && Number.isFinite(attachment.size) ? Math.trunc(attachment.size) : null,
        metadata: payload && !url ? (payload as Record<string, unknown>) : null,
      };
    })
    .filter((attachment): attachment is NormalizedAttachment => attachment !== null);
}

/**
 * One messaging event → the internal message shape, or null when the event is
 * not a user message (deliveries, reads, reactions, deletions, …).
 */
function normalizeMessagingEvent(
  raw: unknown,
  accountExternalId: string,
  platform: 'MESSENGER' | 'INSTAGRAM',
): NormalizedMessageEvent | null {
  const event = asRecord(raw);
  if (!event) return null;
  const message = asRecord(event.message);
  if (!message) return null; // delivery/read/reaction/postback events are ignored
  if (message.is_deleted === true) return null;

  const senderExternalId = asId(asRecord(event.sender)?.id);
  const recipientExternalId = asId(asRecord(event.recipient)?.id);
  const externalMessageId = asId(message.mid) ?? asId(message.id);
  if (!senderExternalId || !recipientExternalId || !externalMessageId) return null;

  const text = typeof message.text === 'string' && message.text.length > 0 ? message.text.slice(0, MAX_TEXT_LENGTH) : null;
  const attachments = normalizeAttachments(message);
  if (!text && attachments.length === 0) return null; // nothing storable (e.g. an unsupported share)

  /*
   * Direction. An echo is flagged with `is_echo` (Messenger Platform and the
   * Instagram messaging webhooks). Additionally, on BOTH platforms a message
   * whose sender IS the connected account itself is outbound — this catches
   * echoes that arrive without the flag (Instagram does not always set one).
   * For an outbound message the customer is the RECIPIENT, never the Page.
   */
  const isEcho = message.is_echo === true || senderExternalId === accountExternalId;
  const direction: 'INBOUND' | 'OUTBOUND' = isEcho ? 'OUTBOUND' : 'INBOUND';
  const customerExternalId = direction === 'OUTBOUND' ? recipientExternalId : senderExternalId;
  if (customerExternalId === accountExternalId) return null; // never store the account as its own customer

  return {
    accountExternalId,
    platform,
    externalMessageId: externalMessageId.slice(0, 128),
    direction,
    senderExternalId: senderExternalId.slice(0, 64),
    recipientExternalId: recipientExternalId.slice(0, 64),
    customerExternalId: customerExternalId.slice(0, 64),
    text,
    messageType: attachments.length > 0 ? (text ? 'text_with_attachments' : 'attachment') : 'text',
    sentAt: timestampOf(event.timestamp),
    attachments,
  };
}

/** Normalizes a `object: "page"` entry (Messenger). */
function normalizePageEntry(entry: Record<string, unknown>): { events: NormalizedMessageEvent[]; ignored: number } {
  const events: NormalizedMessageEvent[] = [];
  let ignored = 0;
  const accountExternalId = asId(entry.id);
  if (!accountExternalId) return { events, ignored: 1 };

  for (const raw of asArray(entry.messaging)) {
    const normalized = normalizeMessagingEvent(raw, accountExternalId, 'MESSENGER');
    if (normalized) events.push(normalized);
    else ignored += 1;
  }
  for (const raw of asArray(entry.changes)) {
    const change = asRecord(raw);
    if (!change || change.field !== 'messages') {
      ignored += 1;
      continue;
    }
    const normalized = normalizeMessagingEvent(change.value, accountExternalId, 'MESSENGER');
    if (normalized) events.push(normalized);
    else ignored += 1;
  }
  return { events, ignored };
}

/** Normalizes an `object: "instagram"` entry (Instagram messaging). */
function normalizeInstagramEntry(entry: Record<string, unknown>): { events: NormalizedMessageEvent[]; ignored: number } {
  const events: NormalizedMessageEvent[] = [];
  let ignored = 0;
  const accountExternalId = asId(entry.id);
  if (!accountExternalId) return { events, ignored: 1 };
  for (const raw of asArray(entry.messaging)) {
    const normalized = normalizeMessagingEvent(raw, accountExternalId, 'INSTAGRAM');
    if (normalized) events.push(normalized);
    else ignored += 1;
  }
  return { events, ignored };
}

/** Normalizes a whole webhook body. Unknown objects/events are ignored safely. */
export function normalizeMetaWebhookPayload(payload: unknown): NormalizationResult {
  const body = asRecord(payload);
  const object = body && typeof body.object === 'string' ? body.object : '';
  const events: NormalizedMessageEvent[] = [];
  let ignored = 0;

  if (!body) return { object, events, ignored: 1 };
  if (object !== 'page' && object !== 'instagram') return { object, events, ignored: 1 };

  for (const raw of asArray(body.entry)) {
    const entry = asRecord(raw);
    if (!entry) {
      ignored += 1;
      continue;
    }
    const result = object === 'page' ? normalizePageEntry(entry) : normalizeInstagramEntry(entry);
    events.push(...result.events);
    ignored += result.ignored;
  }
  return { object, events, ignored };
}
