import 'server-only';

import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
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
 *  3. idempotency — the client supplies a requestId; retrying the same
 *     request returns the already-created message instead of sending twice;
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
 *     where the echo already arrived first; on failure the row becomes FAILED
 *     with the platform's understandable reason, and staff can retry.
 */

export const MAX_MESSAGE_LENGTH = 2000;

export type SendMessageInput = {
  conversationId: string;
  /** Client-generated idempotency key (uuid) — one per send attempt. */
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
};

export type SendMessageResult = { message: SentMessageView; duplicate: boolean };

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
          : 'This conversation\'s account has a connection problem or no stored credentials. Check it on the Meta settings page.',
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

export async function sendConversationMessage(
  actor: SessionUser,
  input: SendMessageInput,
  options: { adapters?: MessagingAdapterSet } = {},
): Promise<SendMessageResult> {
  const requestId = input.requestId.trim();
  if (!requestId || requestId.length > 64) throw new ValidationError('A valid send request id is required.');

  const conversation = await prisma.communicationConversation.findUnique({
    where: { id: input.conversationId },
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
  if (!conversation) throw new NotFoundError('Conversation');

  // 1. Sending permission, in the account's store — separate from viewing.
  requireResourceStorePermission(actor, conversation.account.storeId, 'communications.send');

  // 2. Idempotency: the same requestId never sends twice.
  const existing = await prisma.communicationMessage.findUnique({
    where: { conversationId_requestId: { conversationId: conversation.id, requestId } },
    select: { id: true, status: true, externalMessageId: true, failureMessage: true },
  });
  if (existing) {
    return { message: existing, duplicate: true };
  }

  // 3. Account must be connected with stored credentials.
  const platform = conversation.account.platform as 'MESSENGER' | 'INSTAGRAM' | 'WHATSAPP';
  if (conversation.account.connectionStatus !== 'CONNECTED') {
    throw new ConflictError('The connected account for this conversation is not connected. Reconnect it on the Meta settings page first.');
  }
  const accessToken = decryptAccessToken(conversation.account.encryptedAccessToken);
  if (!accessToken) {
    throw new ConflictError('No stored credentials for this account. Reconnect it on the Meta settings page first.');
  }

  // 4. Platform messaging rules.
  const text = input.text?.trim() || null;
  const template = input.template ?? null;
  if (!text && !template) throw new ValidationError('Type a message before sending.');
  if (text && text.length > MAX_MESSAGE_LENGTH) {
    throw new ValidationError(`Messages are limited to ${MAX_MESSAGE_LENGTH} characters on this integration.`);
  }
  if (template && platform !== 'WHATSAPP') {
    throw new ValidationError('Template messages only exist on WhatsApp.');
  }
  const policy = evaluateSendPolicy({ platform, lastInboundAt: conversation.lastInboundAt });
  if (!policy.allowed) {
    if (policy.templateRequired && template) {
      // WhatsApp outside the 24h window with an approved template — allowed.
    } else {
      throw new ValidationError(policy.reason);
    }
  }
  if (template && (!template.name.trim() || !template.language.trim())) {
    throw new ValidationError('A template name and language are required.');
  }

  // 5. Persist BEFORE calling the platform (provisional id, SENDING).
  const provisionalId = `pending:${requestId}`;
  let pendingMessageId: string;
  try {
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
        sentAt: new Date(),
        requestId,
        sentByUserId: actor.id,
        sentByName: actor.name?.slice(0, 150) ?? null,
      },
      select: { id: true },
    });
    pendingMessageId = created.id;
  } catch (error) {
    // A concurrent retry of the same requestId won the unique constraint.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      const winner = await prisma.communicationMessage.findUnique({
        where: { conversationId_requestId: { conversationId: conversation.id, requestId } },
        select: { id: true, status: true, externalMessageId: true, failureMessage: true },
      });
      if (winner) return { message: winner, duplicate: true };
    }
    throw error;
  }

  // 6. The platform call through the isolated adapter.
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
    const failed = await prisma.communicationMessage.findUniqueOrThrow({
      where: { id: pendingMessageId },
      select: { id: true, status: true, externalMessageId: true, failureMessage: true },
    });
    return { message: failed, duplicate: false };
  }

  try {
    const result =
      template && adapter.sendTemplate
        ? await adapter.sendTemplate({
            accountExternalId,
            accessToken,
            recipientExternalId: conversation.identity.externalUserId,
            templateName: template.name.trim(),
            templateLanguage: template.language.trim(),
          })
        : await adapter.sendText({
            accountExternalId,
            accessToken,
            recipientExternalId: conversation.identity.externalUserId,
            text: text!,
          });

    // Success: store the platform's real message id and SENT status —
    // reconciling the race where the webhook echo already arrived first.
    try {
      await prisma.communicationMessage.update({
        where: { id: pendingMessageId },
        data: { externalMessageId: result.externalMessageId, status: 'SENT', sentAt: new Date() },
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        // The echo already created a message with this id: merge instead of duplicating.
        const echoMessage = await prisma.communicationMessage.findUnique({
          where: { conversationId_externalMessageId: { conversationId: conversation.id, externalMessageId: result.externalMessageId } },
          select: { id: true },
        });
        if (echoMessage) {
          await prisma.communicationMessage.update({
            where: { id: echoMessage.id },
            data: { status: 'SENT', sentByUserId: actor.id, sentByName: actor.name?.slice(0, 150) ?? null, requestId },
          });
          await prisma.communicationMessage.delete({ where: { id: pendingMessageId } }).catch(() => undefined);
          const merged = await prisma.communicationMessage.findUniqueOrThrow({
            where: { id: echoMessage.id },
            select: { id: true, status: true, externalMessageId: true, failureMessage: true },
          });
          return { message: merged, duplicate: false };
        }
      }
      throw error;
    }

    // Refresh the conversation preview after our own outgoing activity.
    await prisma.communicationConversation.update({
      where: { id: conversation.id },
      data: { lastMessageAt: new Date(), lastMessagePreview: (text ?? `[template: ${template!.name}]`).slice(0, 300) },
    });

    const sent = await prisma.communicationMessage.findUniqueOrThrow({
      where: { id: pendingMessageId },
      select: { id: true, status: true, externalMessageId: true, failureMessage: true },
    });
    return { message: sent, duplicate: false };
  } catch (error) {
    if (error instanceof MessagingSendError) {
      await failMessage(pendingMessageId, error.code, understandSendError(platform, error));
    } else {
      await failMessage(pendingMessageId, 'NETWORK', 'The message could not reach Meta right now. Check the connection and try again.');
    }
    const failed = await prisma.communicationMessage.findUniqueOrThrow({
      where: { id: pendingMessageId },
      select: { id: true, status: true, externalMessageId: true, failureMessage: true },
    });
    return { message: failed, duplicate: false };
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
