import 'server-only';

import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { recordActivity } from '@/lib/activity';
import { ConflictError, NotFoundError, ValidationError } from '@/lib/errors';
import type { SessionUser } from '@/lib/auth/session';
import { requireResourceStorePermission } from '@/lib/auth/authorize';
import { decryptAccessToken } from '../../infrastructure/credential-store';
import { metaGraphApiVersion } from '../../infrastructure/meta-config';
import {
  createMessagingAdapters,
  MessagingSendError,
  type MessagingAdapterSet,
} from '../../infrastructure/messaging/adapters';
import { replyPreviewText, replySenderLabel } from '../../domain/reply-preview';
import {
  attachmentKindOf,
  extensionForMime,
  MAX_ATTACHMENTS_PER_SEND,
  platformSupportsMediaCaption,
  sniffAttachment,
  validateAttachmentForPlatform,
  type AttachmentKind,
} from '../../domain/attachment-policy';
import { loadStagedUpload, promoteStagedUpload, readStorageFile } from '../../infrastructure/media-storage';
import { parseOrderReference, type ParsedOrderReference } from '../../domain/order-reference';
import { applyOrderReference, applyPendingStatusesForMessage } from '../workflows/process-meta-webhook';
import type { ChatSendState } from '../../shared';

/**
 * Sending a message from the in-app composer.
 *
 * The full server-side lifecycle, in order:
 *
 *  1. authorization — `communications.send` in the store that owns the
 *     conversation's connected account (checked separately from viewing);
 *  2. validation — the conversation, account connection and identity are
 *     loaded and validated server-side; nothing the client claims is trusted;
 *  3. idempotency — the client supplies a requestId; submitting the SAME
 *     attempt again returns the already-created message instead of sending
 *     twice;
 *  4. platform authority — BMS does NOT pre-judge the 24-hour messaging
 *     windows: every composed send is attempted against the platform API and
 *     Meta's own acceptance/refusal decides the outcome (a refusal is stored
 *     as FAILED with Meta's understandable reason). Only authorization,
 *     account-connection and payload validation gate a send here;
 *  5. persistence first — the message is stored with status SENDING and a
 *     provisional external id ("pending:<requestId>") BEFORE the platform
 *     call, so a webhook echo that arrives during the call can reconcile
 *     against it instead of creating a duplicate;
 *  6. the platform send through the isolated adapter; on success the row gets
 *     the platform's real message id and status SENT — reconciling the case
 *     where the echo already arrived first, and applying any delivery/read
 *     statuses that arrived before the real id was known. On failure the row
 *     becomes FAILED with an understandable reason.
 *
 * Failure taxonomy (drives safe retries):
 *  - DEFINITIVE — Meta answered with an error object; the message was NOT
 *    accepted. Retrying creates a NEW attempt (new request id) linked to the
 *    failed one, resending the same text/template.
 *  - AMBIGUOUS (`failureCode = OUTCOME_UNKNOWN`) — the request may have
 *    reached Meta but no confirmation came back (transport failure, no
 *    message id in the response). Blindly resending could duplicate the
 *    customer's message, so a retry first reconciles: it looks for the real
 *    echo of the possibly-delivered message and adopts it; only an explicit
 *    staff confirmation after that check allows a fresh attempt.
 */

export const MAX_MESSAGE_LENGTH = 2000;

/** failureCode marking an ambiguous send outcome (see module doc). */
export const OUTCOME_UNKNOWN_CODE = 'OUTCOME_UNKNOWN';

export type SendMessageInput = {
  conversationId: string;
  /** Client-generated idempotency key (uuid) — one per send ATTEMPT. */
  requestId: string;
  text?: string | null;
  /** WhatsApp only: send an approved template instead of free text. */
  template?: { name: string; language: string } | null;
  /**
   * Staged uploads from the communications upload endpoint (opaque upload
   * ids). Each attachment becomes its own platform message (providers send
   * exactly one attachment per message) under a derived unit request id
   * (`<requestId>#<index>`), so resubmitting the same attempt never
   * duplicates a unit that already went out.
   */
  attachments?: Array<{ uploadId: string }> | null;
  /**
   * Optional reply target: the BMS id of the message being replied to. The
   * client supplies ONLY this id — the target is re-resolved and validated
   * server-side (same conversation, real provider id) and its snapshot is
   * derived from the stored row, never from the client.
   */
  replyToMessageId?: string | null;
};

/** A server-resolved attachment ready for one send unit (fresh staged upload or a retry’s stored file). */
type ResolvedAttachment = {
  /** Present for fresh sends: promote this staged upload at persist time. */
  stagedUploadId?: string;
  /** Present for retries: the durable storageKey of the original file. */
  storageKey?: string;
  filename: string;
  mimeType: string;
  kind: AttachmentKind;
  sizeBytes: number;
};

export type SentMessageView = {
  id: string;
  status: string;
  externalMessageId: string | null;
  failureMessage: string | null;
  failureCode: string | null;
};

export type SendMessageResult = {
  message: SentMessageView;
  duplicate: boolean;
  /** Every unit row when the send carried attachments (text unit first when present). */
  messages?: SentMessageView[];
};

export type RetryMessageResult = {
  message: SentMessageView;
  /** True when an existing message already represented the outcome (adopted echo / not failed). */
  duplicate: boolean;
  /** True when the attempt is ambiguous and no echo was found; staff must confirm resending explicitly. */
  needsConfirmation: boolean;
  detail: string | null;
};

const SENT_MESSAGE_SELECT = { id: true, status: true, externalMessageId: true, failureMessage: true, failureCode: true } as const;

/**
 * A server-resolved reply target: the relational link plus the display
 * snapshot derived from the stored original message. `externalId` is the
 * platform id used for native reply payloads (null when the snapshot came
 * from a retired row whose provider id is no longer usable).
 */
export type ResolvedReply = {
  messageId: string | null;
  externalId: string | null;
  senderName: string;
  previewText: string;
  messageType: string;
};

/**
 * Resolves and validates a client-supplied reply target against the database.
 * The target must belong to THIS conversation and carry a real provider
 * message id — provisional rows ("pending:<requestId>", still sending, or
 * failed before Meta answered) and foreign-conversation ids are rejected.
 * Nothing about the target is trusted from the client beyond its id.
 */
async function resolveReplyTarget(conversation: LoadedConversation, replyToMessageId: string): Promise<ResolvedReply> {
  const target = await prisma.communicationMessage.findUnique({
    where: { id: replyToMessageId },
    select: {
      id: true,
      conversationId: true,
      externalMessageId: true,
      status: true,
      direction: true,
      sentByName: true,
      text: true,
      messageType: true,
      attachments: { select: { type: true, filename: true }, take: 1 },
    },
  });
  const invalid = () =>
    new ValidationError('That message can no longer be replied to. Pick another message, or send without a reply.');
  if (!target || target.conversationId !== conversation.id) throw invalid();
  if (
    !target.externalMessageId ||
    target.externalMessageId.startsWith('pending:') ||
    target.status === 'PENDING' ||
    target.status === 'SENDING'
  ) {
    throw invalid();
  }
  return {
    messageId: target.id,
    externalId: target.externalMessageId,
    senderName: replySenderLabel({
      direction: target.direction,
      sentByName: target.sentByName,
      customerDisplayName: target.direction === 'INBOUND' ? conversation.identity.displayName : null,
    }),
    previewText: replyPreviewText(target),
    messageType: target.messageType.slice(0, 30),
  };
}

type LoadedConversation = NonNullable<Awaited<ReturnType<typeof loadConversation>>>;

async function loadConversation(conversationId: string) {
  return prisma.communicationConversation.findUnique({
    where: { id: conversationId },
    include: {
      account: {
        select: {
          id: true,
          storeId: true,
          platform: true,
          externalAccountId: true,
          facebookPageId: true,
          phoneNumberId: true,
          connectionStatus: true,
          encryptedAccessToken: true,
        },
      },
      identity: { select: { id: true, externalUserId: true, customerId: true, displayName: true } },
    },
  });
}

/**
 * The conversation's send state for the composer UI — computed server-side,
 * never trusted from the client. Viewing staff without `communications.send`
 * get an explicit blocked reason instead of a hidden composer. The 24-hour
 * messaging windows are deliberately NOT represented here: BMS always lets
 * staff attempt the send and surfaces Meta's own refusal on the failed
 * message instead of pre-blocking the composer.
 */
export async function conversationSendState(
  user: SessionUser,
  conversationId: string,
): Promise<ChatSendState> {
  const conversation = await prisma.communicationConversation.findUnique({
    where: { id: conversationId },
    include: { account: { select: { storeId: true, platform: true, connectionStatus: true, encryptedAccessToken: true } } },
  });
  if (!conversation) throw new NotFoundError('Conversation');
  const platform = conversation.account.platform as 'MESSENGER' | 'INSTAGRAM' | 'WHATSAPP';
  try {
    requireResourceStorePermission(user, conversation.account.storeId, 'communications.send');
  } catch {
    return {
      canSend: false,
      blockedReason: 'You can read this conversation but do not have permission to reply. Ask an administrator for the "Send conversation messages" permission in this store.',
      platform,
      accountConnected: conversation.account.connectionStatus === 'CONNECTED' && Boolean(conversation.account.encryptedAccessToken),
    };
  }
  const accountConnected =
    conversation.account.connectionStatus === 'CONNECTED' && Boolean(conversation.account.encryptedAccessToken);
  if (!accountConnected) {
    return {
      canSend: false,
      blockedReason:
        conversation.account.connectionStatus === 'DISCONNECTED'
          ? 'The connected account for this conversation has been disconnected. Reconnect it on the Meta settings page to reply here.'
          : 'This conversation\'s account has a credential problem or no stored credentials. Check it on the Meta settings page.',
      platform,
      accountConnected: false,
    };
  }

  return { canSend: true, blockedReason: null, platform, accountConnected: true };
}

/** Decrypts the account token, failing with an actionable conflict (never a raw key error). */
function decryptAccountToken(encryptedAccessToken: string | null): string {
  let token: string | null;
  try {
    token = decryptAccessToken(encryptedAccessToken);
  } catch {
    throw new ConflictError(
      'The stored credentials for this account could not be decrypted — the credential encryption key is missing or no longer matches. Restore the server configuration (COURIER_CREDENTIALS_ENCRYPTION_KEY) before sending.',
    );
  }
  if (!token) throw new ConflictError('No stored credentials for this account. Reconnect it on the Meta settings page first.');
  return token;
}

export async function sendConversationMessage(
  actor: SessionUser,
  input: SendMessageInput,
  options: { adapters?: MessagingAdapterSet } = {},
): Promise<SendMessageResult> {
  const requestId = input.requestId.trim();
  if (!requestId || requestId.length > 64) throw new ValidationError('A valid send request id is required.');

  const conversation = await loadConversation(input.conversationId);
  if (!conversation) throw new NotFoundError('Conversation');

  // 1. Sending permission, in the account's store — separate from viewing.
  requireResourceStorePermission(actor, conversation.account.storeId, 'communications.send');

  // Reply target (optional): resolved and validated server-side BEFORE any
  // idempotent return, so an invalid target is refused outright instead of
  // silently sending an unquoted message. Only the target's id comes from
  // the client; the snapshot is derived from the stored row.
  const reply = input.replyToMessageId ? await resolveReplyTarget(conversation, input.replyToMessageId) : null;

  // Attachment sends fan out into one lifecycle unit per attachment (plus a
  // text unit when the caption cannot ride on a media message).
  if (input.attachments && input.attachments.length > 0) {
    if (input.template) throw new ValidationError('A template message cannot carry attachments. Send the template on its own, or attach files without a template.');
    return sendMessageWithAttachments(actor, conversation, { requestId, text: input.text ?? null, attachments: input.attachments, reply }, options);
  }

  // 2. Idempotency: resubmitting the SAME attempt (double-click, client
  //    retry of the HTTP call) returns the existing row and never resends.
  //    Deliberately retrying a FAILED attempt is a different operation —
  //    see retryFailedMessage, which creates a new attempt.
  const existing = await prisma.communicationMessage.findUnique({
    where: { conversationId_requestId: { conversationId: conversation.id, requestId } },
    select: SENT_MESSAGE_SELECT,
  });
  if (existing) {
    return { message: existing, duplicate: true };
  }

  return { message: await executeConfirmedSend(actor, conversation, { requestId, text: input.text ?? null, template: input.template ?? null, retriedFromMessageId: null, reply }, options), duplicate: false };
}

/**
 * Validates staged uploads server-side and resolves them into send units.
 * The manifest written by the upload endpoint binds each file to the
 * uploading user/conversation/store; anything else (unknown id, another
 * user’s upload, a file staged for a different conversation) is refused.
 * Content is re-sniffed and re-validated against the platform rules — the
 * client’s claims are never trusted.
 */
async function resolveStagedAttachments(
  actor: SessionUser,
  conversation: LoadedConversation,
  refs: Array<{ uploadId: string }>,
): Promise<ResolvedAttachment[]> {
  if (refs.length > MAX_ATTACHMENTS_PER_SEND) {
    throw new ValidationError(`You can attach at most ${MAX_ATTACHMENTS_PER_SEND} files to one message.`);
  }
  const platform = conversation.account.platform as 'MESSENGER' | 'INSTAGRAM' | 'WHATSAPP';
  const seen = new Set<string>();
  const resolved: ResolvedAttachment[] = [];
  for (const ref of refs) {
    const uploadId = ref.uploadId.trim();
    if (!uploadId || seen.has(uploadId)) throw new ValidationError('Each file can only be attached once per message.');
    seen.add(uploadId);
    const staged = await loadStagedUpload(uploadId);
    if (!staged) {
      throw new ValidationError('One of the selected files is no longer available. Please attach it again.');
    }
    if (staged.userId !== actor.id || staged.conversationId !== conversation.id || staged.storeId !== conversation.account.storeId) {
      throw new ValidationError('A selected file does not belong to this conversation. Remove it and attach it again.');
    }
    const sniffed = sniffAttachment(staged.bytes, staged.filename);
    if (!sniffed || sniffed.mimeType !== staged.mimeType) {
      throw new ValidationError(`The file "${staged.filename}" could not be verified. Please attach it again.`);
    }
    const validation = validateAttachmentForPlatform(platform, sniffed, staged.bytes.length);
    if (!validation.ok) throw new ValidationError(validation.reason);
    resolved.push({
      stagedUploadId: uploadId,
      filename: staged.filename,
      mimeType: validation.mimeType,
      kind: validation.kind,
      sizeBytes: staged.bytes.length,
    });
  }
  return resolved;
}

/**
 * Attachment send orchestration. Providers attach exactly one file per
 * message, so each attachment is its own lifecycle unit (provisional row →
 * platform upload/send → SENT/FAILED) with a derived request id
 * (`<base>#<index>`). Resubmitting the same attempt returns the units that
 * already exist and sends only the missing ones — a retry after a partial
 * failure can never duplicate a unit that already went out.
 *
 * Caption placement: WhatsApp captions ride on the first caption-capable
 * media (image/video/document); everywhere else the caption is sent as its
 * own text message first. Like free text, attachment units are always
 * attempted — the platform's own acceptance/refusal decides the outcome.
 */
async function sendMessageWithAttachments(
  actor: SessionUser,
  conversation: LoadedConversation,
  input: { requestId: string; text: string | null; attachments: Array<{ uploadId: string }>; reply: ResolvedReply | null },
  options: { adapters?: MessagingAdapterSet },
): Promise<SendMessageResult> {
  const platform = conversation.account.platform as 'MESSENGER' | 'INSTAGRAM' | 'WHATSAPP';
  const caption = input.text?.trim() || null;
  if (caption && caption.length > MAX_MESSAGE_LENGTH) {
    throw new ValidationError(`Messages are limited to ${MAX_MESSAGE_LENGTH} characters on this integration.`);
  }
  const resolved = await resolveStagedAttachments(actor, conversation, input.attachments);

  // Build the unit plan: each unit is either the caption text or one attachment.
  type Unit = { text: string | null; attachment: ResolvedAttachment | null };
  const units: Unit[] = [];
  let captionPlaced = false;
  if (platform === 'WHATSAPP' && caption) {
    const captionIndex = resolved.findIndex((a) => platformSupportsMediaCaption(platform, a.kind));
    resolved.forEach((attachment, index) => {
      if (index === captionIndex) {
        units.push({ text: caption, attachment });
        captionPlaced = true;
      } else {
        units.push({ text: null, attachment });
      }
    });
    if (!captionPlaced) units.unshift({ text: caption, attachment: null });
  } else {
    if (caption) units.push({ text: caption, attachment: null });
    for (const attachment of resolved) units.push({ text: null, attachment });
  }

  const unitRequestId = (index: number) => `${input.requestId}#${index}`.slice(0, 64);
  const existingRows = await prisma.communicationMessage.findMany({
    where: { conversationId: conversation.id, requestId: { in: units.map((_, i) => unitRequestId(i)) } },
    select: { ...SENT_MESSAGE_SELECT, requestId: true },
  });
  const existingByUnit = new Map<string, SentMessageView>();
  for (const row of existingRows) {
    if (row.requestId) existingByUnit.set(row.requestId, row);
  }

  const views: SentMessageView[] = [];
  let sentAnyNew = false;
  for (let i = 0; i < units.length; i += 1) {
    const unit = units[i]!;
    const rid = unitRequestId(i);
    const already = existingByUnit.get(rid);
    if (already) {
      views.push(already);
      continue;
    }
    const view = await executeConfirmedSend(
      actor,
      conversation,
      {
        requestId: rid,
        text: unit.text,
        template: null,
        retriedFromMessageId: null,
        attachment: unit.attachment,
        // The quoted reply rides on the FIRST unit (the caption, or the
        // first attachment when there is none) — quoting it on every file
        // in a multi-attachment send would spam the customer's thread.
        reply: i === 0 ? input.reply : null,
      },
      options,
    );
    views.push(view);
    sentAnyNew = true;
  }
  return { message: views[0]!, messages: views, duplicate: !sentAnyNew };
}

/**
 * The shared send pipeline for fresh sends AND retries. The caller has already
 * authorized the actor and (for fresh sends) checked request-id idempotency.
 * Persists the provisional row first (structured template data retained),
 * performs exactly one platform call, then settles the row:
 * success → real id + SENT (+ parked statuses applied); refusal → FAILED
 * definitive; transport ambiguity → FAILED with OUTCOME_UNKNOWN.
 */
async function executeConfirmedSend(
  actor: SessionUser,
  conversation: LoadedConversation,
  attempt: {
    requestId: string;
    text: string | null;
    template: { name: string; language: string } | null;
    retriedFromMessageId: string | null;
    attachment?: ResolvedAttachment | null;
    /** Server-resolved reply quote for this attempt (null = ordinary send). */
    reply: ResolvedReply | null;
  },
  options: { adapters?: MessagingAdapterSet } = {},
): Promise<SentMessageView> {
  const platform = conversation.account.platform as 'MESSENGER' | 'INSTAGRAM' | 'WHATSAPP';
  if (conversation.account.connectionStatus !== 'CONNECTED') {
    throw new ConflictError('The connected account for this conversation is not connected. Reconnect it on the Meta settings page first.');
  }
  const accessToken = decryptAccountToken(conversation.account.encryptedAccessToken);

  // Payload validation only. The 24-hour messaging windows are NOT policed
  // here: the platform API is the authority, so free text and attachments
  // are always attempted and Meta's refusal (when it happens) is stored as
  // the failed message's reason. WhatsApp templates remain an explicit
  // composer choice, sendable at any time.
  const text = attempt.text?.trim() || null;
  const template = attempt.template ? { name: attempt.template.name.trim(), language: attempt.template.language.trim() } : null;
  const attachment = attempt.attachment ?? null;
  if (!attachment && !text && !template) throw new ValidationError('Type a message before sending.');
  if (text && text.length > MAX_MESSAGE_LENGTH) {
    throw new ValidationError(`Messages are limited to ${MAX_MESSAGE_LENGTH} characters on this integration.`);
  }
  if (attachment && template) throw new ValidationError('A template message cannot carry attachments.');
  if (template && platform !== 'WHATSAPP') {
    throw new ValidationError('Template messages only exist on WhatsApp.');
  }
  if (template && (!template.name || !template.language)) {
    throw new ValidationError('A template name and language are required.');
  }
  if (attachment) {
    const validation = validateAttachmentForPlatform(platform, { mimeType: attachment.mimeType, kind: attachment.kind }, attachment.sizeBytes);
    if (!validation.ok) throw new ValidationError(validation.reason);
    // A retry re-reads the stored original file — if it is gone, fail BEFORE
    // creating a provisional row that could never be sent.
    if (!attachment.stagedUploadId) {
      const existing = attachment.storageKey ? await readStorageFile(attachment.storageKey) : null;
      if (!existing) {
        throw new ValidationError('The stored file for this attachment is no longer available, so it cannot be resent. Attach the file again instead.');
      }
    }
  }

  // "ordercode:<ORDER_CODE>" references on Messenger/Instagram TEXT sends
  // (WhatsApp has no outgoing-echo flow and keeps its current behavior) are
  // flagged exactly like webhook-stored references so they stay hidden from
  // normal chat. Flagging happens now; the order is LINKED only after the
  // platform confirms the send, below — never on a failed attempt.
  const orderReference: ParsedOrderReference | null =
    !attachment && !template && (platform === 'MESSENGER' || platform === 'INSTAGRAM') ? parseOrderReference(text) : null;

  // Persist BEFORE calling the platform (provisional id, SENDING).
  const provisionalId = `pending:${attempt.requestId}`;
  const created = await prisma.communicationMessage.create({
    data: {
      conversationId: conversation.id,
      externalMessageId: provisionalId,
      direction: 'OUTBOUND',
      status: 'SENDING',
      senderExternalId: conversation.account.externalAccountId,
      recipientExternalId: conversation.identity.externalUserId,
      messageType: attachment ? attachment.kind : template ? 'template' : 'text',
      text: attachment ? text : (text ?? `[template: ${template!.name}]`),
      orderReference: orderReference?.orderCode ?? null,
      isSystemReference: orderReference !== null,
      templateName: template?.name ?? null,
      templateLanguageCode: template?.language ?? null,
      retriedFromMessageId: attempt.retriedFromMessageId,
      // Reply quote snapshot (server-resolved) — persisted on the provisional
      // row so every path (success, echo merge, failure, retry) keeps it.
      ...(attempt.reply
        ? {
            replyToMessageId: attempt.reply.messageId,
            replyToExternalId: attempt.reply.externalId,
            replyToSenderName: attempt.reply.senderName,
            replyToPreviewText: attempt.reply.previewText,
            replyToMessageType: attempt.reply.messageType,
          }
        : {}),
      sentAt: new Date(),
      requestId: attempt.requestId,
      sentByUserId: actor.id,
      sentByName: actor.name?.slice(0, 150) ?? null,
    },
    select: { id: true },
  });
  const pendingMessageId = created.id;

  // Attachment units persist their attachment row NOW (before the platform
  // call) so a definitive failure keeps the stored file for a safe retry,
  // and an ambiguous failure keeps exactly what may have been sent.
  let attachmentRowId: string | null = null;
  let attachmentBytes: Buffer | null = null;
  if (attachment) {
    try {
      let storageKey = attachment.storageKey;
      if (attachment.stagedUploadId && !storageKey) {
        storageKey = await promoteStagedUpload(attachment.stagedUploadId, pendingMessageId, extensionForMime(attachment.mimeType));
      }
      if (!storageKey) throw new Error('attachment storage unavailable');
      attachmentBytes = await readStorageFile(storageKey);
      if (!attachmentBytes) throw new Error('attachment file missing after promotion');
      const row = await prisma.communicationAttachment.create({
        data: {
          messageId: pendingMessageId,
          storageKey,
          type: attachment.kind,
          mimeType: attachment.mimeType,
          filename: attachment.filename,
          sizeBytes: attachmentBytes.length,
        },
        select: { id: true },
      });
      attachmentRowId = row.id;
    } catch {
      await failMessage(
        pendingMessageId,
        'ATTACHMENT_UNAVAILABLE',
        'The selected file could not be stored for sending. Attach it again and retry.',
      );
      return prisma.communicationMessage.findUniqueOrThrow({ where: { id: pendingMessageId }, select: SENT_MESSAGE_SELECT });
    }
  }

  const adapters = options.adapters ?? createMessagingAdapters(metaGraphApiVersion());
  const adapter = adapters[platform];
  // Messenger sends through the Page id; Instagram through its LINKED PAGE id;
  // WhatsApp through the phone number id — identifiers never mix.
  const accountExternalId =
    platform === 'INSTAGRAM'
      ? (conversation.account.facebookPageId ?? null)
      : platform === 'WHATSAPP'
        ? (conversation.account.phoneNumberId ?? conversation.account.externalAccountId)
        : conversation.account.externalAccountId;
  if (!accountExternalId) {
    await failMessage(pendingMessageId, 'ACCOUNT_MISCONFIGURED', 'The Instagram account has no linked Facebook Page configured, so messages cannot be sent from it. Reconnect the account on the Meta settings page.');
    return prisma.communicationMessage.findUniqueOrThrow({ where: { id: pendingMessageId }, select: SENT_MESSAGE_SELECT });
  }

  try {
    if (attachment && !adapter.sendAttachment) {
      throw new MessagingSendError('ATTACHMENT_UNSUPPORTED', 'Sending attachments is not supported for this platform in this integration.');
    }
    // Native reply context rides on text/attachment sends only. WhatsApp
    // templates never carry it (Meta shows no quote bubble for template
    // replies); the BMS reply relation is still stored above either way.
    const replyToExternalId = !template ? (attempt.reply?.externalId ?? null) : null;
    const result = attachment
      ? await adapter.sendAttachment!({
          accountExternalId,
          accessToken,
          recipientExternalId: conversation.identity.externalUserId,
          bytes: attachmentBytes!,
          filename: attachment.filename,
          mimeType: attachment.mimeType,
          kind: attachment.kind,
          caption: text,
          replyToExternalId,
        })
      : template && adapter.sendTemplate
        ? await adapter.sendTemplate({
            accountExternalId,
            accessToken,
            recipientExternalId: conversation.identity.externalUserId,
            templateName: template.name,
            templateLanguage: template.language,
          })
        : await adapter.sendText({
            accountExternalId,
            accessToken,
            recipientExternalId: conversation.identity.externalUserId,
            text: text!,
            replyToExternalId,
          });

    // Success: store the platform's real message id and SENT status —
    // reconciling the race where the webhook echo already arrived first, and
    // applying any statuses that arrived before the real id was known.
    try {
      await prisma.$transaction(async (tx) => {
        await tx.communicationMessage.update({
          where: { id: pendingMessageId },
          data: { externalMessageId: result.externalMessageId, status: 'SENT', sentAt: new Date() },
        });
        if (attachmentRowId && result.providerAttachmentId) {
          await tx.communicationAttachment.update({
            where: { id: attachmentRowId },
            data: { externalAttachmentId: result.providerAttachmentId },
          });
        }
        await applyPendingStatusesForMessage(tx, {
          accountId: conversation.account.id,
          externalMessageId: result.externalMessageId,
          messageId: pendingMessageId,
        });
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        // The echo already created a message with this id: merge instead of duplicating.
        const echoMessage = await prisma.communicationMessage.findUnique({
          where: { conversationId_externalMessageId: { conversationId: conversation.id, externalMessageId: result.externalMessageId } },
          select: { id: true, replyToExternalId: true },
        });
        if (echoMessage) {
          await prisma.$transaction(async (tx) => {
            await tx.communicationMessage.update({
              where: { id: echoMessage.id },
              data: {
                status: 'SENT',
                sentByUserId: actor.id,
                sentByName: actor.name?.slice(0, 150) ?? null,
                requestId: attempt.requestId,
                // The echo webhook normally captured the same quote itself;
                // copy the provisional row's snapshot only when it has none,
                // so reconciliation never LOSES reply metadata.
                ...(attempt.reply && !echoMessage.replyToExternalId
                  ? {
                      replyToMessageId: attempt.reply.messageId,
                      replyToExternalId: attempt.reply.externalId,
                      replyToSenderName: attempt.reply.senderName,
                      replyToPreviewText: attempt.reply.previewText,
                      replyToMessageType: attempt.reply.messageType,
                    }
                  : {}),
              },
            });
            await applyPendingStatusesForMessage(tx, {
              accountId: conversation.account.id,
              externalMessageId: result.externalMessageId,
              messageId: echoMessage.id,
            });
            await tx.communicationMessage.delete({ where: { id: pendingMessageId } });
          });
          // The echo row normally already matched; applying again is a no-op
          // (idempotent) and covers any path where it has not run yet.
          if (orderReference) {
            await applyComposerOrderReference({ conversation, messageId: echoMessage.id, orderCode: orderReference.orderCode });
          }
          return prisma.communicationMessage.findUniqueOrThrow({
            where: { id: echoMessage.id },
            select: SENT_MESSAGE_SELECT,
          });
        }
      }
      throw error;
    }

    // Confirmed send: link an "ordercode:" reference now, through the same
    // shared workflow the webhook echo uses (idempotent either way, so
    // matching also works when no echo ever arrives).
    if (orderReference) {
      await applyComposerOrderReference({ conversation, messageId: pendingMessageId, orderCode: orderReference.orderCode });
    }

    // Refresh the conversation preview after our own outgoing activity.
    const previewText = attachment ? (text ?? attachment.filename) : (text ?? `[template: ${template!.name}]`);
    await prisma.communicationConversation.update({
      where: { id: conversation.id },
      data: { lastMessageAt: new Date(), lastMessagePreview: previewText.slice(0, 300) },
    });

    return prisma.communicationMessage.findUniqueOrThrow({ where: { id: pendingMessageId }, select: SENT_MESSAGE_SELECT });
  } catch (error) {
    if (error instanceof MessagingSendError && error.code !== 'NO_MESSAGE_ID') {
      // Meta answered and refused: definitely not delivered — safe to retry anew.
      await failMessage(pendingMessageId, error.code, understandSendError(platform, error));
    } else {
      // Transport failure or a response without a message id: Meta MIGHT have
      // accepted the message. Mark ambiguous so retries reconcile first.
      await failMessage(
        pendingMessageId,
        OUTCOME_UNKNOWN_CODE,
        'Meta did not confirm whether this message was accepted (the request may have arrived but the confirmation was lost). Retrying first checks for the delivered message instead of sending a duplicate.',
      );
    }
    return prisma.communicationMessage.findUniqueOrThrow({ where: { id: pendingMessageId }, select: SENT_MESSAGE_SELECT });
  }
}

/**
 * Retries a FAILED send. Semantics by failure class:
 *
 *  - Definitive failure → a NEW attempt (new request id, `retriedFromMessageId`
 *    linking back to the failed attempt) resending the original text or the
 *    structured WhatsApp template. The failed row stays as the audit trail;
 *    the same idempotency key is never reused for a second send.
 *  - Ambiguous failure (`OUTCOME_UNKNOWN`) → first reconciles by looking for
 *    the echo of a possibly-delivered message and adopts it if found. Only
 *    when no echo exists AND staff explicitly confirm (`confirmAmbiguous`)
 *    is a new attempt created — never blindly.
 *
 * A message that is not FAILED is returned unchanged (duplicate-safe).
 */
export async function retryFailedMessage(
  actor: SessionUser,
  messageId: string,
  options: { adapters?: MessagingAdapterSet; confirmAmbiguous?: boolean } = {},
): Promise<RetryMessageResult> {
  const failed = await prisma.communicationMessage.findUnique({
    where: { id: messageId },
    include: { conversation: { include: { account: true, identity: true } } },
  });
  if (!failed) throw new NotFoundError('Message');
  const account = failed.conversation.account;
  requireResourceStorePermission(actor, account.storeId, 'communications.send');

  if (failed.status !== 'FAILED') {
    return { message: failed, duplicate: true, needsConfirmation: false, detail: 'This message is not in a failed state, so nothing was resent.' };
  }

  const ambiguous = failed.failureCode === OUTCOME_UNKNOWN_CODE;
  if (ambiguous) {
    const adopted = await reconcileAmbiguousEcho(failed);
    if (adopted) {
      await prisma.$transaction(async (tx) => {
        // Delete the ambiguous row FIRST: the (conversationId, requestId)
        // unique constraint would reject stamping the request id onto the
        // echo while the failed attempt still carries it.
        await tx.communicationMessage.delete({ where: { id: failed.id } });
        await tx.communicationMessage.update({
          where: { id: adopted.id },
          data: {
            sentByUserId: failed.sentByUserId ?? actor.id,
            sentByName: failed.sentByName,
            requestId: failed.requestId,
            // The adopted echo already carries the same native quote; only
            // fill it from the failed attempt when the echo somehow lacks
            // one, so reconciliation never loses reply metadata.
            ...(failed.replyToExternalId && !adopted.replyToExternalId
              ? {
                  replyToMessageId: failed.replyToMessageId,
                  replyToExternalId: failed.replyToExternalId,
                  replyToSenderName: failed.replyToSenderName ?? 'Page',
                  replyToPreviewText: failed.replyToPreviewText ?? 'Message',
                  replyToMessageType: failed.replyToMessageType ?? 'text',
                }
              : {}),
          },
        });
      });
      await recordActivity(prisma, actor, {
        module: 'communications',
        action: 'MESSAGE_RETRY_RECONCILED',
        entityType: 'CommunicationMessage',
        entityId: adopted.id,
        entityRef: 'An ambiguous send was reconciled with the delivered echo instead of being resent',
        storeId: account.storeId,
      });
      const adoptedView = await prisma.communicationMessage.findUniqueOrThrow({ where: { id: adopted.id }, select: SENT_MESSAGE_SELECT });
      return {
        message: adoptedView,
        duplicate: true,
        needsConfirmation: false,
        detail: 'The message had actually been delivered — it was found and linked instead of being sent again.',
      };
    }
    if (!options.confirmAmbiguous) {
      return {
        message: failed,
        duplicate: false,
        needsConfirmation: true,
        detail:
          'Meta never confirmed whether this message was delivered, and no matching delivered message was found in this conversation. Check Meta Business Suite / WhatsApp on the customer’s side first; if it never arrived, confirm to send it again.',
      };
    }
  }

  // Rebuild the exact original payload: structured template when the failed
  // attempt was a template, otherwise the original text. Attachment units
  // are rebuilt from the STORED files of the failed attempt — never from a
  // new client upload — so a retry sends exactly what was attempted.
  let text: string | null = failed.text;
  let template: { name: string; language: string } | null = null;
  if (failed.messageType === 'template') {
    const name = failed.templateName ?? parseTemplatePlaceholderName(failed.text);
    const language = failed.templateLanguageCode;
    if (!name || !language) {
      throw new ValidationError(
        'This failed template message does not retain its template name/language, so it cannot be resent automatically. Compose a new template message instead.',
      );
    }
    template = { name, language };
    text = null;
  }

  const storedAttachments = await prisma.communicationAttachment.findMany({
    where: { messageId: failed.id },
    orderBy: { createdAt: 'asc' },
  });

  // A retry re-quotes the same original: the failed attempt's stored
  // snapshot is authoritative (the original may be gone by now), with the
  // current relational link nulled while the snapshot still renders.
  const retryReply: ResolvedReply | null = failed.replyToExternalId
    ? {
        messageId: failed.replyToMessageId,
        externalId: failed.replyToExternalId,
        senderName: failed.replyToSenderName ?? 'Page',
        previewText: failed.replyToPreviewText ?? 'Message',
        messageType: failed.replyToMessageType ?? 'text',
      }
    : null;

  if (storedAttachments.length === 0) {
    if (!template && !(text?.trim())) {
      throw new ValidationError('This failed message has no content left to retry.');
    }
    const conversation = await loadConversation(failed.conversationId);
    if (!conversation) throw new NotFoundError('Conversation');
    const message = await executeConfirmedSend(
      actor,
      conversation,
      { requestId: randomUUID(), text, template, retriedFromMessageId: failed.id, reply: retryReply },
      options,
    );
    await recordActivity(prisma, actor, {
      module: 'communications',
      action: 'MESSAGE_RETRIED',
      entityType: 'CommunicationMessage',
      entityId: message.id,
      entityRef: `Failed ${failed.messageType === 'template' ? 'template' : 'message'} retried as a new attempt${ambiguous ? ' after staff confirmed the ambiguous outcome' : ''}`,
      storeId: account.storeId,
      afterData: { retriedFromMessageId: failed.id, newStatus: message.status, ambiguous },
    });
    return { message, duplicate: false, needsConfirmation: false, detail: null };
  }

  // Attachment retry: every failed unit carries at most one attachment row
  // (units are per-attachment). The stored file must still exist — a
  // metadata-only row cannot be resent safely.
  const stored = storedAttachments[0]!;
  if (!stored.storageKey) {
    throw new ValidationError('The original file for this attachment is no longer stored, so it cannot be resent safely. Attach the file again instead.');
  }
  const conversation = await loadConversation(failed.conversationId);
  if (!conversation) throw new NotFoundError('Conversation');
  const caption = text?.trim() || null;
  const resolvedAttachment: ResolvedAttachment = {
    storageKey: stored.storageKey,
    filename: stored.filename ?? `file.${extensionForMime(stored.mimeType ?? '')}`,
    mimeType: stored.mimeType ?? 'application/octet-stream',
    kind: attachmentKindOf(stored.mimeType, stored.type) as AttachmentKind,
    sizeBytes: stored.sizeBytes ?? 0,
  };
  const sendsCaption =
    caption !== null && platformSupportsMediaCaption(account.platform as 'MESSENGER' | 'INSTAGRAM' | 'WHATSAPP', resolvedAttachment.kind);
  const view = await executeConfirmedSend(
    actor,
    conversation,
    {
      requestId: randomUUID(),
      text: sendsCaption ? caption : null,
      template: null,
      retriedFromMessageId: failed.id,
      attachment: resolvedAttachment,
      reply: retryReply,
    },
    options,
  );
  await recordActivity(prisma, actor, {
    module: 'communications',
    action: 'MESSAGE_RETRIED',
    entityType: 'CommunicationMessage',
    entityId: view.id,
    entityRef: `Failed attachment retried as a new attempt${ambiguous ? ' after staff confirmed the ambiguous outcome' : ''}`,
    storeId: account.storeId,
    afterData: { retriedFromMessageId: failed.id, newStatus: view.status, ambiguous },
  });
  return { message: view, duplicate: false, needsConfirmation: false, detail: null };
}

/**
 * Looks for the echo of an ambiguously-sent message: a real-id outbound row in
 * the same conversation with the same text, sent shortly after the attempt,
 * not already tied to another send attempt. Oldest match wins (FIFO).
 */
async function reconcileAmbiguousEcho(failed: {
  id: string;
  conversationId: string;
  text: string | null;
  sentAt: Date;
}): Promise<{ id: string; replyToExternalId: string | null } | null> {
  if (!failed.text || failed.text.startsWith('[template:')) return null; // template sends have no text echo to match
  return prisma.communicationMessage.findFirst({
    where: {
      conversationId: failed.conversationId,
      direction: 'OUTBOUND',
      text: failed.text,
      requestId: null,
      externalMessageId: { not: { startsWith: 'pending:' } },
      status: { in: ['SENT', 'DELIVERED', 'READ'] },
      sentAt: { gte: new Date(failed.sentAt.getTime() - 2 * 60 * 1000) },
      id: { not: failed.id },
    },
    orderBy: { sentAt: 'asc' },
    select: { id: true, replyToExternalId: true },
  });
}

/** Legacy template rows (before structured columns) stored only `[template: name]`. */
function parseTemplatePlaceholderName(text: string | null): string | null {
  if (!text) return null;
  const match = /^\[template:\s*(.+)\]$/.exec(text.trim());
  return match?.[1]?.trim() || null;
}

/**
 * Links a successfully-sent "ordercode:" composer message to its order via
 * the SAME shared workflow the webhook echo uses — so a reference sent from
 * the in-app composer matches even when the platform never delivers a
 * separate echo. Runs only after the platform confirmed the send, in its
 * own transaction: a matching failure must never turn a delivered message
 * into a failure (the echo / duplicate-repair paths re-apply the match).
 */
async function applyComposerOrderReference(params: {
  conversation: LoadedConversation;
  messageId: string;
  orderCode: string;
}): Promise<void> {
  try {
    await prisma.$transaction(
      async (tx) => {
        // Re-read the identity's CURRENT customer link inside the
        // transaction: an echo may have linked it (or recorded a conflict)
        // while the platform call was in flight — never act on the possibly
        // stale value loaded before the send.
        const identity = await tx.communicationIdentity.findUnique({
          where: { id: params.conversation.identity.id },
          select: { customerId: true },
        });
        await applyOrderReference(tx, {
          orderCode: params.orderCode,
          accountStoreId: params.conversation.account.storeId,
          identityId: params.conversation.identity.id,
          identityCustomerId: identity?.customerId ?? null,
          conversationId: params.conversation.id,
          messageId: params.messageId,
        });
      },
      { timeout: 15_000 },
    );
  } catch {
    // Best-effort (see above): the send itself already succeeded.
  }
}

async function failMessage(messageId: string, code: string, message: string): Promise<void> {
  await prisma.communicationMessage.update({
    where: { id: messageId },
    data: { status: 'FAILED', failureCode: code.slice(0, 60), failureMessage: message.slice(0, 500) },
  });
}

/** Maps raw platform errors to understandable staff-facing reasons. */
function understandSendError(platform: string, error: MessagingSendError): string {
  if (error.code === '10' || error.code === '10/2018278' || /outside.*allowed window|24.?hour/i.test(error.userMessage)) {
    return platform === 'WHATSAPP'
      ? 'WhatsApp refused the message: the 24-hour customer service window has closed. Send an approved template instead.'
      : 'Meta refused the message: it is outside the allowed 24-hour reply window for this conversation.';
  }
  if (error.code === '190') {
    return 'The stored access token is no longer valid. Reconnect this account on the Meta settings page.';
  }
  if (error.code === '200' || error.code === '10') {
    return 'The app is missing a messaging permission for this account. Check the connection on the Meta settings page — Meta App Review may be required.';
  }
  return `The platform refused the message: ${error.userMessage}`;
}
