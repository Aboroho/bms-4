/**
 * Normalisation of Meta messaging webhook payloads into one internal shape.
 *
 * Meta delivers three different webhook objects here:
 *
 *  - `object: "page"` — Facebook Messenger for Pages. Entries carry either a
 *    `messaging` array (Messenger Platform events, subscribed via `messages`
 *    and `message_echoes`) or `changes` with `field: "messages"`. Delivery
 *    and read receipts arrive as `delivery` / `read` events.
 *  - `object: "instagram"` — Instagram messaging. Entries carry a `messaging`
 *    array with Instagram-scoped IDs. The structure is SIMILAR to Messenger's
 *    but is parsed by its own branch; nothing assumes the two are identical.
 *  - `object: "whatsapp_business_account"` — WhatsApp Cloud API. Entries carry
 *    `changes` with `field: "messages"` whose value holds `metadata` (the
 *    receiving phone number id), `contacts`, `messages` (inbound only) and
 *    `statuses` (sent/delivered/read/failed for messages WE sent).
 *
 * The customer-side participant is resolved carefully: for an INBOUND message
 * the customer is the sender; for an OUTBOUND Page message (echo) the Page is
 * the sender and the customer is the RECIPIENT — `recipient.id` is the
 * customer's PSID/IGSID, never the Page ID. WhatsApp never echoes messages we
 * send through the Cloud API — their lifecycle arrives as `statuses`.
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

export type NormalizedPlatform = 'MESSENGER' | 'INSTAGRAM' | 'WHATSAPP';

export type NormalizedMessageEvent = {
  /** Page ID (Messenger), Instagram account ID, or WhatsApp phone number ID —
   *  how the connected account is resolved. */
  accountExternalId: string;
  platform: NormalizedPlatform;
  externalMessageId: string;
  direction: 'INBOUND' | 'OUTBOUND';
  senderExternalId: string;
  recipientExternalId: string;
  /** The customer-side participant: sender for inbound, recipient for echoes. */
  customerExternalId: string;
  /** Profile name when the platform supplies one (WhatsApp contacts[]). Never
   *  used to match customers — display data only. */
  customerDisplayName: string | null;
  text: string | null;
  messageType: string;
  sentAt: Date;
  attachments: NormalizedAttachment[];
  /** Native reply reference when the platform supplied one (Messenger/Instagram
   *  `message.reply_to.mid`; WhatsApp `context.id`) — the external id of the
   *  message this event replies to, else null. Display/quote data only. */
  replyToExternalMessageId: string | null;
};

/**
 * A delivery/read/failed status update for a message WE sent. Messenger and
 * Instagram report per-message delivery mids and a read WATERMARK (everything
 * sent before it was read); WhatsApp reports a status per external message id.
 */
export type NormalizedStatusEvent = {
  accountExternalId: string;
  platform: NormalizedPlatform;
  /** DELIVERY: specific message ids were delivered. READ: watermark (Messenger/
   *  Instagram) or one message id (WhatsApp). FAILED: one message id. SENT:
   *  WhatsApp "sent" confirmation. */
  kind: 'SENT' | 'DELIVERY' | 'READ' | 'FAILED';
  /** External message ids this status applies to (when the platform reports ids). */
  externalMessageIds: string[];
  /** Messenger/Instagram read watermark: outbound messages sent at or before
   *  this moment were read by the customer. */
  watermark: Date | null;
  /** Platform failure details for FAILED (WhatsApp). */
  failureCode: string | null;
  failureMessage: string | null;
};

export type NormalizationResult = {
  object: string;
  events: NormalizedMessageEvent[];
  /** Delivery/read/failed updates for outgoing messages. */
  statusEvents: NormalizedStatusEvent[];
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
  // Native quoted reply (Messenger/Instagram): message.reply_to.mid.
  const replyTo = asRecord(message.reply_to);
  const replyToExternalMessageId = replyTo ? asId(replyTo.mid) : null;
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
    customerDisplayName: null,
    text,
    messageType: attachments.length > 0 ? (text ? 'text_with_attachments' : 'attachment') : 'text',
    sentAt: timestampOf(event.timestamp),
    attachments,
    replyToExternalMessageId: replyToExternalMessageId ? replyToExternalMessageId.slice(0, 128) : null,
  };
}

/** Extracts delivery/read receipts from one `messaging` element, when present. */
function normalizeReceiptEvent(
  raw: unknown,
  accountExternalId: string,
  platform: 'MESSENGER' | 'INSTAGRAM',
): NormalizedStatusEvent | null {
  const event = asRecord(raw);
  if (!event) return null;
  const delivery = asRecord(event.delivery);
  if (delivery) {
    const mids = asArray(delivery.mids).map(asId).filter((id): id is string => id !== null);
    if (mids.length === 0) return null; // watermarks alone carry no per-message facts here
    return { accountExternalId, platform, kind: 'DELIVERY', externalMessageIds: mids, watermark: null, failureCode: null, failureMessage: null };
  }
  const read = asRecord(event.read);
  if (read) {
    const watermark = read.watermark !== undefined ? timestampOf(read.watermark) : null;
    const mid = asId(read.mid) ?? asId(read.message_id);
    if (!watermark && !mid) return null;
    return {
      accountExternalId,
      platform,
      kind: 'READ',
      externalMessageIds: mid ? [mid] : [],
      watermark,
      failureCode: null,
      failureMessage: null,
    };
  }
  return null;
}

type EntryResult = { events: NormalizedMessageEvent[]; statusEvents: NormalizedStatusEvent[]; ignored: number };

/** Normalizes a `object: "page"` entry (Messenger). */
function normalizePageEntry(entry: Record<string, unknown>): EntryResult {
  const events: NormalizedMessageEvent[] = [];
  const statusEvents: NormalizedStatusEvent[] = [];
  let ignored = 0;
  const accountExternalId = asId(entry.id);
  if (!accountExternalId) return { events, statusEvents, ignored: 1 };

  for (const raw of asArray(entry.messaging)) {
    const receipt = normalizeReceiptEvent(raw, accountExternalId, 'MESSENGER');
    if (receipt) {
      statusEvents.push(receipt);
      continue;
    }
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
    const receipt = normalizeReceiptEvent(change.value, accountExternalId, 'MESSENGER');
    if (receipt) {
      statusEvents.push(receipt);
      continue;
    }
    const normalized = normalizeMessagingEvent(change.value, accountExternalId, 'MESSENGER');
    if (normalized) events.push(normalized);
    else ignored += 1;
  }
  return { events, statusEvents, ignored };
}

/** Normalizes an `object: "instagram"` entry (Instagram messaging). */
function normalizeInstagramEntry(entry: Record<string, unknown>): EntryResult {
  const events: NormalizedMessageEvent[] = [];
  const statusEvents: NormalizedStatusEvent[] = [];
  let ignored = 0;
  const accountExternalId = asId(entry.id);
  if (!accountExternalId) return { events, statusEvents, ignored: 1 };
  for (const raw of asArray(entry.messaging)) {
    const receipt = normalizeReceiptEvent(raw, accountExternalId, 'INSTAGRAM');
    if (receipt) {
      statusEvents.push(receipt);
      continue;
    }
    const normalized = normalizeMessagingEvent(raw, accountExternalId, 'INSTAGRAM');
    if (normalized) events.push(normalized);
    else ignored += 1;
  }
  return { events, statusEvents, ignored };
}

/** WhatsApp Cloud API message types that carry media (id references, no URLs). */
const WHATSAPP_MEDIA_TYPES = new Set(['image', 'audio', 'video', 'document', 'sticker']);

/**
 * Normalizes an `object: "whatsapp_business_account"` entry (WhatsApp Cloud
 * API). The receiving business phone number id in `metadata.phone_number_id`
 * resolves the connected account; the customer is the `from` wa_id. Inbound
 * messages and outgoing-message statuses (sent/delivered/read/failed) are
 * produced separately — WhatsApp has no message echoes for Cloud API sends.
 */
function normalizeWhatsAppEntry(entry: Record<string, unknown>): EntryResult {
  const events: NormalizedMessageEvent[] = [];
  const statusEvents: NormalizedStatusEvent[] = [];
  let ignored = 0;

  for (const rawChange of asArray(entry.changes)) {
    const change = asRecord(rawChange);
    if (!change || change.field !== 'messages') {
      ignored += 1;
      continue;
    }
    const value = asRecord(change.value);
    if (!value) {
      ignored += 1;
      continue;
    }
    const metadata = asRecord(value.metadata);
    const phoneNumberId = metadata ? asId(metadata.phone_number_id) : null;
    if (!phoneNumberId) {
      ignored += 1;
      continue;
    }

    // Profile names arrive in contacts[]; map wa_id -> profile name.
    const contactNames = new Map<string, string>();
    for (const rawContact of asArray(value.contacts)) {
      const contact = asRecord(rawContact);
      const waId = contact ? asId(contact.wa_id) : null;
      const profile = contact ? asRecord(contact.profile) : null;
      const name = profile && typeof profile.name === 'string' ? profile.name : null;
      if (waId && name) contactNames.set(waId, name);
    }

    for (const rawMessage of asArray(value.messages)) {
      const message = asRecord(rawMessage);
      if (!message) {
        ignored += 1;
        continue;
      }
      const from = asId(message.from);
      const messageId = asId(message.id);
      if (!from || !messageId) {
        ignored += 1;
        continue;
      }
      const type = typeof message.type === 'string' ? message.type : 'text';
      let text: string | null = null;
      const attachments: NormalizedAttachment[] = [];
      if (type === 'text') {
        const textBody = asRecord(message.text);
        text = textBody && typeof textBody.body === 'string' ? textBody.body.slice(0, MAX_TEXT_LENGTH) : null;
      } else if (WHATSAPP_MEDIA_TYPES.has(type)) {
        // Cloud API media arrives as an id + metadata; the binary needs an
        // authenticated download, so only metadata is stored (URLs stay null).
        const media = asRecord(message[type]);
        const caption = media && typeof media.caption === 'string' ? media.caption.slice(0, MAX_TEXT_LENGTH) : null;
        text = caption;
        attachments.push({
          externalAttachmentId: media ? asId(media.id) : null,
          type,
          url: null,
          mimeType: media && typeof media.mime_type === 'string' ? media.mime_type.slice(0, 120) : null,
          filename: media && typeof media.filename === 'string' ? media.filename.slice(0, 255) : null,
          sizeBytes: null,
          metadata: null,
        });
      } else if (type === 'button') {
        const button = asRecord(message.button);
        text = button && typeof button.text === 'string' ? button.text.slice(0, MAX_TEXT_LENGTH) : null;
      } else if (type === 'interactive') {
        // Interactive replies carry the chosen title/id; store a readable summary.
        const interactive = asRecord(message.interactive);
        const reply = interactive ? (asRecord(interactive.button_reply) ?? asRecord(interactive.list_reply)) : null;
        text = reply && typeof reply.title === 'string' ? reply.title.slice(0, MAX_TEXT_LENGTH) : null;
      } else {
        ignored += 1;
        continue; // reactions, system messages, unsupported types
      }
      if (!text && attachments.length === 0) {
        ignored += 1;
        continue;
      }
      // Native quoted reply (WhatsApp): messages[].context.id is the wamid of
      // the message this one replies to.
      const waContext = asRecord(message.context);
      const replyToExternalMessageId = waContext ? asId(waContext.id) : null;
      events.push({
        accountExternalId: phoneNumberId,
        platform: 'WHATSAPP',
        externalMessageId: messageId.slice(0, 128),
        direction: 'INBOUND',
        senderExternalId: from.slice(0, 64),
        recipientExternalId: phoneNumberId.slice(0, 64),
        customerExternalId: from.slice(0, 64),
        customerDisplayName: contactNames.get(from) ?? null,
        text,
        messageType: attachments.length > 0 ? (text ? 'text_with_attachments' : 'attachment') : 'text',
        sentAt: timestampOf(message.timestamp),
        attachments,
        replyToExternalMessageId: replyToExternalMessageId ? replyToExternalMessageId.slice(0, 128) : null,
      });
    }

    for (const rawStatus of asArray(value.statuses)) {
      const status = asRecord(rawStatus);
      if (!status) {
        ignored += 1;
        continue;
      }
      const messageId = asId(status.id);
      const statusName = typeof status.status === 'string' ? status.status : '';
      if (!messageId || !['sent', 'delivered', 'read', 'failed'].includes(statusName)) {
        ignored += 1;
        continue;
      }
      const errors = asArray(status.errors);
      const firstError = asRecord(errors[0]);
      statusEvents.push({
        accountExternalId: phoneNumberId,
        platform: 'WHATSAPP',
        kind: statusName === 'sent' ? 'SENT' : statusName === 'delivered' ? 'DELIVERY' : statusName === 'read' ? 'READ' : 'FAILED',
        externalMessageIds: [messageId],
        watermark: null,
        failureCode: firstError ? (asId(firstError.code) ?? null) : null,
        failureMessage: firstError && typeof firstError.title === 'string'
          ? `${firstError.title}${typeof firstError.error_data === 'object' && firstError.error_data !== null && typeof (firstError.error_data as Record<string, unknown>).details === 'string' ? `: ${(firstError.error_data as Record<string, unknown>).details}` : ''}`.slice(0, 500)
          : null,
      });
    }
  }
  return { events, statusEvents, ignored };
}

/** Normalizes a whole webhook body. Unknown objects/events are ignored safely. */
export function normalizeMetaWebhookPayload(payload: unknown): NormalizationResult {
  const body = asRecord(payload);
  const object = body && typeof body.object === 'string' ? body.object : '';
  const events: NormalizedMessageEvent[] = [];
  const statusEvents: NormalizedStatusEvent[] = [];
  let ignored = 0;

  if (!body) return { object, events, statusEvents, ignored: 1 };
  if (object !== 'page' && object !== 'instagram' && object !== 'whatsapp_business_account') {
    return { object, events, statusEvents, ignored: 1 };
  }

  for (const raw of asArray(body.entry)) {
    const entry = asRecord(raw);
    if (!entry) {
      ignored += 1;
      continue;
    }
    const result =
      object === 'page' ? normalizePageEntry(entry) : object === 'instagram' ? normalizeInstagramEntry(entry) : normalizeWhatsAppEntry(entry);
    events.push(...result.events);
    statusEvents.push(...result.statusEvents);
    ignored += result.ignored;
  }
  return { object, events, statusEvents, ignored };
}
