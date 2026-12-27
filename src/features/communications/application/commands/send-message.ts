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
import { evaluateSendPolicy, type SendPolicyDecision } from '../../domain/messaging-policy';
import { applyPendingStatusesForMessage } from '../workflows/process-meta-webhook';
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
 *  4. platform rules — the 24h Messenger/Instagram messaging windows and the
 *     WhatsApp customer-service window are enforced here, with an
 *     understandable reason for every blocked send (WhatsApp outside the
 *     window requires an approved template);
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
};

export type SentMessageView = {
  id: string;
  status: string;
  externalMessageId: string | null;
  failureMessage: string | null;
  failureCode: string | null;
};

export type SendMessageResult = { message: SentMessageView; duplicate: boolean };

export type RetryMessageResult = {
  message: SentMessageView;
  /** True when an existing message already represented the outcome (adopted echo / not failed). */
  duplicate: boolean;
  /** True when the attempt is ambiguous and no echo was found; staff must confirm resending explicitly. */
  needsConfirmation: boolean;
  detail: string | null;
};

const SENT_MESSAGE_SELECT = { id: true, status: true, externalMessageId: true, failureMessage: true, failureCode: true } as const;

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
      identity: { select: { externalUserId: true } },
    },
  });
}

/**
 * The conversation's send state for the composer UI — computed server-side,
 * never trusted from the client. Viewing staff without `communications.send`
 * get an explicit blocked reason instead of a hidden composer.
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
      templateRequired: false,
      windowExpiresAt: null,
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
      templateRequired: false,
      windowExpiresAt: null,
      platform,
      accountConnected: false,
    };
  }

  const policy: SendPolicyDecision = evaluateSendPolicy({ platform, lastInboundAt: conversation.lastInboundAt });
  if (!policy.allowed) {
    return {
      canSend: policy.templateRequired, // WhatsApp: templates remain possible outside the window
      blockedReason: policy.reason,
      templateRequired: policy.templateRequired,
      windowExpiresAt: policy.windowExpiresAt?.toISOString() ?? null,
      platform,
      accountConnected: true,
    };
  }
  return {
    canSend: true,
    blockedReason: null,
    templateRequired: false,
    windowExpiresAt: policy.windowExpiresAt?.toISOString() ?? null,
    platform,
    accountConnected: true,
  };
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

  return { message: await executeConfirmedSend(actor, conversation, { requestId, text: input.text ?? null, template: input.template ?? null, retriedFromMessageId: null }, options), duplicate: false };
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
  },
  options: { adapters?: MessagingAdapterSet } = {},
): Promise<SentMessageView> {
  const platform = conversation.account.platform as 'MESSENGER' | 'INSTAGRAM' | 'WHATSAPP';
  if (conversation.account.connectionStatus !== 'CONNECTED') {
    throw new ConflictError('The connected account for this conversation is not connected. Reconnect it on the Meta settings page first.');
  }
  const accessToken = decryptAccountToken(conversation.account.encryptedAccessToken);

  // Platform messaging rules.
  const text = attempt.text?.trim() || null;
  const template = attempt.template ? { name: attempt.template.name.trim(), language: attempt.template.language.trim() } : null;
  if (!text && !template) throw new ValidationError('Type a message before sending.');
  if (text && text.length > MAX_MESSAGE_LENGTH) {
    throw new ValidationError(`Messages are limited to ${MAX_MESSAGE_LENGTH} characters on this integration.`);
  }
  if (template && platform !== 'WHATSAPP') {
    throw new ValidationError('Template messages only exist on WhatsApp.');
  }
  if (template && (!template.name || !template.language)) {
    throw new ValidationError('A template name and language are required.');
  }
  const policy = evaluateSendPolicy({ platform, lastInboundAt: conversation.lastInboundAt });
  if (!policy.allowed) {
    if (policy.templateRequired && template) {
      // WhatsApp outside the 24h window with an approved template — allowed.
    } else {
      throw new ValidationError(policy.reason);
    }
  }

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
      messageType: template ? 'template' : 'text',
      text: text ?? `[template: ${template!.name}]`,
      templateName: template?.name ?? null,
      templateLanguageCode: template?.language ?? null,
      retriedFromMessageId: attempt.retriedFromMessageId,
      sentAt: new Date(),
      requestId: attempt.requestId,
      sentByUserId: actor.id,
      sentByName: actor.name?.slice(0, 150) ?? null,
    },
    select: { id: true },
  });
  const pendingMessageId = created.id;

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
    const result =
      template && adapter.sendTemplate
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
          select: { id: true },
        });
        if (echoMessage) {
          await prisma.$transaction(async (tx) => {
            await tx.communicationMessage.update({
              where: { id: echoMessage.id },
              data: { status: 'SENT', sentByUserId: actor.id, sentByName: actor.name?.slice(0, 150) ?? null, requestId: attempt.requestId },
            });
            await applyPendingStatusesForMessage(tx, {
              accountId: conversation.account.id,
              externalMessageId: result.externalMessageId,
              messageId: echoMessage.id,
            });
            await tx.communicationMessage.delete({ where: { id: pendingMessageId } });
          });
          return prisma.communicationMessage.findUniqueOrThrow({
            where: { id: echoMessage.id },
            select: SENT_MESSAGE_SELECT,
          });
        }
      }
      throw error;
    }

    // Refresh the conversation preview after our own outgoing activity.
    await prisma.communicationConversation.update({
      where: { id: conversation.id },
      data: { lastMessageAt: new Date(), lastMessagePreview: (text ?? `[template: ${template!.name}]`).slice(0, 300) },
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
  // attempt was a template, otherwise the original text.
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
  if (!template && !(text?.trim())) {
    throw new ValidationError('This failed message has no content left to retry.');
  }

  const conversation = await loadConversation(failed.conversationId);
  if (!conversation) throw new NotFoundError('Conversation');
  const message = await executeConfirmedSend(
    actor,
    conversation,
    { requestId: randomUUID(), text, template, retriedFromMessageId: failed.id },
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
}): Promise<{ id: string } | null> {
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
    select: { id: true },
  });
}

/** Legacy template rows (before structured columns) stored only `[template: name]`. */
function parseTemplatePlaceholderName(text: string | null): string | null {
  if (!text) return null;
  const match = /^\[template:\s*(.+)\]$/.exec(text.trim());
  return match?.[1]?.trim() || null;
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
