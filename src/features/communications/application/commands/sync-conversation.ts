import 'server-only';

import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { NotFoundError } from '@/lib/errors';
import type { SessionUser } from '@/lib/auth/session';
import { communicationStoreIdsFor } from '../queries/meta-settings';
import { decryptAccessToken } from '../../infrastructure/credential-store';
import { createMetaGraphClient, type MetaGraphClient } from '../../infrastructure/meta-graph';
import { metaGraphApiVersion } from '../../infrastructure/meta-config';
import { parseOrderReference } from '../../domain/order-reference';

/**
 * Historical message synchronization for one conversation — where the Meta
 * APIs actually permit it.
 *
 * - Messenger/Instagram: the Conversation messages API
 *   (GET /{conversation-id}/messages) exposes the Page conversation history;
 *   each call fetches one page (25 messages) and stores what is missing,
 *   deduplicating on the platform message id. "Load older messages" continues
 *   with the stored paging cursor. Meta may still return an INCOMPLETE history
 *   (retention limits, permissions) — the result says so honestly.
 * - WhatsApp: the Cloud API has NO message-history endpoint. Only messages
 *   received by the webhook since the number was connected exist here — the
 *   sync reports that limitation instead of pretending.
 *
 * Sync is deliberately conservative: imported outgoing messages that begin
 * with "ordercode:" (or the legacy "orderid:" alias) are flagged as reference
 * messages (hidden from chat, kept in storage) but no order matching /
 * identity linking side effects run during a historical sync.
 */

const SYNC_PAGE_LIMIT = 25;

export type SyncConversationResult = {
  supported: boolean;
  imported: number;
  skipped: number;
  /** More history is available from the platform beyond this page. */
  hasOlder: boolean;
  /** Staff-facing note about limitations or outcome. */
  note: string;
};

export async function syncConversationHistory(
  user: SessionUser,
  conversationId: string,
  options: { older?: boolean; graphClient?: MetaGraphClient } = {},
): Promise<SyncConversationResult> {
  const conversation = await prisma.communicationConversation.findUnique({
    where: { id: conversationId },
    include: {
      account: {
        select: {
          id: true,
          storeId: true,
          platform: true,
          externalAccountId: true,
          facebookPageId: true,
          connectionStatus: true,
          encryptedAccessToken: true,
        },
      },
      identity: { select: { externalUserId: true } },
    },
  });
  if (!conversation) throw new NotFoundError('Conversation');
  const storeIds = await communicationStoreIdsFor(user, 'communications.history.view');
  if (!storeIds.includes(conversation.account.storeId)) throw new NotFoundError('Conversation');

  const platform = conversation.account.platform as 'MESSENGER' | 'INSTAGRAM' | 'WHATSAPP';
  if (platform === 'WHATSAPP') {
    return {
      supported: false,
      imported: 0,
      skipped: 0,
      hasOlder: false,
      note: 'The WhatsApp Cloud API does not provide chat history. Only messages received since this number was connected are available here.',
    };
  }
  if (conversation.account.connectionStatus !== 'CONNECTED') {
    return { supported: false, imported: 0, skipped: 0, hasOlder: false, note: 'The connected account is disconnected — reconnect it to synchronize history.' };
  }
  const accessToken = decryptAccessToken(conversation.account.encryptedAccessToken);
  if (!accessToken) {
    return { supported: false, imported: 0, skipped: 0, hasOlder: false, note: 'No stored credentials for this account — reconnect it to synchronize history.' };
  }
  if (options.older && !conversation.syncCursor) {
    return { supported: true, imported: 0, skipped: 0, hasOlder: false, note: 'No older history is available from Meta for this conversation.' };
  }

  const graph = options.graphClient ?? createMetaGraphClient(metaGraphApiVersion());

  // The conversation/thread id must be known — resolve it once, best-effort.
  let threadId = conversation.externalConversationId;
  if (!threadId) {
    const resolved = await graph.resolveConversationId({
      pageId: conversation.account.facebookPageId ?? conversation.account.externalAccountId,
      platform,
      participantId: conversation.identity.externalUserId,
      pageAccessToken: accessToken,
    });
    threadId = resolved.conversationId;
    if (!threadId) {
      return {
        supported: false,
        imported: 0,
        skipped: 0,
        hasOlder: false,
        note: 'Meta could not resolve a conversation thread for this customer (this can happen when the Pages messaging permission is missing). New messages still arrive through the webhook.',
      };
    }
    // Persist the Business Suite item ID alongside the Graph conversation ID
    // when Meta's response carried a valid inbox link — the two identifiers
    // are independent (the t_... id is never a selected_item_id).
    await prisma.communicationConversation.update({
      where: { id: conversation.id },
      data: {
        externalConversationId: threadId,
        ...(resolved.metaInboxSelectedItemId ? { metaInboxSelectedItemId: resolved.metaInboxSelectedItemId } : {}),
      },
    });
  }

  let page;
  try {
    page = await graph.fetchConversationMessages({
      conversationId: threadId,
      accessToken,
      limit: SYNC_PAGE_LIMIT,
      beforeCursor: options.older ? conversation.syncCursor : null,
    });
  } catch (error) {
    return {
      supported: false,
      imported: 0,
      skipped: 0,
      hasOlder: false,
      note: `Meta refused the history request: ${error instanceof Error ? error.message.slice(0, 200) : 'unknown error'}. New messages still arrive through the webhook.`,
    };
  }

  const accountExternalId = conversation.account.externalAccountId;
  let imported = 0;
  let skipped = 0;
  let newest: { at: Date; preview: string } | null = null;
  let newestInboundAt: Date | null = null;

  for (const message of page.messages) {
    const isOutbound = message.senderExternalId === accountExternalId || message.senderExternalId === conversation.account.facebookPageId;
    const text = message.text;
    if (!text && message.attachments.length === 0) {
      skipped += 1;
      continue;
    }
    const orderReference = isOutbound ? parseOrderReference(text) : null;
    try {
      await prisma.communicationMessage.create({
        data: {
          conversationId: conversation.id,
          externalMessageId: message.id,
          direction: isOutbound ? 'OUTBOUND' : 'INBOUND',
          status: isOutbound ? 'SENT' : 'RECEIVED',
          senderExternalId: (message.senderExternalId ?? (isOutbound ? accountExternalId : conversation.identity.externalUserId)).slice(0, 64),
          recipientExternalId: (message.recipientExternalId ?? (isOutbound ? conversation.identity.externalUserId : accountExternalId)).slice(0, 64),
          messageType: message.attachments.length > 0 ? (text ? 'text_with_attachments' : 'attachment') : 'text',
          text,
          sentAt: message.createdAt,
          orderReference: orderReference?.orderCode ?? null,
          isSystemReference: orderReference !== null,
          attachments: {
            create: message.attachments.map((attachment) => ({
              externalAttachmentId: attachment.externalAttachmentId,
              type: attachment.type,
              url: attachment.url,
            })),
          },
        },
      });
      imported += 1;
      if (!newest || message.createdAt > newest.at) {
        newest = { at: message.createdAt, preview: (text ?? '[attachment]').slice(0, 300) };
      }
      if (!isOutbound && (!newestInboundAt || message.createdAt > newestInboundAt)) {
        newestInboundAt = message.createdAt;
      }
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        skipped += 1; // already stored (webhook or an earlier sync)
      } else {
        throw error;
      }
    }
  }

  await prisma.communicationConversation.update({
    where: { id: conversation.id },
    data: {
      syncedAt: new Date(),
      ...(page.beforeCursor ? { syncCursor: page.beforeCursor.slice(0, 500) } : options.older ? {} : { syncCursor: null }),
      ...(newest && (!conversation.lastMessageAt || newest.at > conversation.lastMessageAt)
        ? { lastMessageAt: newest.at, lastMessagePreview: newest.preview }
        : {}),
      ...(newestInboundAt && (!conversation.lastInboundAt || newestInboundAt > conversation.lastInboundAt)
        ? { lastInboundAt: newestInboundAt }
        : {}),
    },
  });

  const hasOlder = Boolean(page.beforeCursor) && page.messages.length > 0;
  return {
    supported: true,
    imported,
    skipped,
    hasOlder,
    note: hasOlder
      ? 'Older messages are available — use "Load older messages" to fetch the next page. Meta may not expose the complete conversation history.'
      : 'Meta returned no further history. The available history may be incomplete — Meta does not guarantee full message access.',
  };
}
