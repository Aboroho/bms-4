import 'server-only';

import { prisma } from '@/lib/db';
import { NotFoundError } from '@/lib/errors';
import { decryptAccessToken } from '../infrastructure/credential-store';
import { createMetaGraphClient, type MetaGraphClient } from '../infrastructure/meta-graph';
import { metaGraphApiVersion } from '../infrastructure/meta-config';
import { buildInboxUrl, type InboxUrlResult } from '../domain/inbox-url';

/**
 * On-click resolution of the best Meta inbox link for one conversation.
 *
 * Customer and order pages NEVER call the Graph API while rendering — they
 * build the best link from cached fields only. When a conversation has no
 * resolved thread ID yet, its "Open in Meta Inbox" link points at the
 * /api/meta/inbox-link/[conversationId] route, which calls this resolver at
 * CLICK time:
 *
 *  1. a verified URL cached on the conversation always wins;
 *  2. a previously resolved conversation/thread ID is reused (cache — the
 *     Graph API is asked at most once per conversation, ever);
 *  3. otherwise the official Page Conversations API
 *     (GET /{page-id}/conversations?user_id=…&platform=messenger|instagram)
 *     is consulted best-effort and a successful thread ID is persisted;
 *  4. every failure degrades to the asset-inbox fallback link, and with
 *     nothing resolvable the result is null — never a broken link, never an
 *     invented URL.
 *
 * Authorization is the caller's responsibility (the route requires
 * `communications.history.view` in the conversation's account store).
 */
/** The store that owns a conversation's connected account — for route authorization. */
export async function conversationInboxStore(conversationId: string): Promise<{ id: string; storeId: string } | null> {
  const conversation = await prisma.communicationConversation.findUnique({
    where: { id: conversationId },
    select: { id: true, account: { select: { storeId: true } } },
  });
  return conversation ? { id: conversation.id, storeId: conversation.account.storeId } : null;
}

export async function resolveConversationInboxLink(
  conversationId: string,
  options: { graphClient?: MetaGraphClient } = {},
): Promise<InboxUrlResult> {
  const conversation = await prisma.communicationConversation.findUnique({
    where: { id: conversationId },
    include: {
      account: {
        select: {
          platform: true,
          externalAccountId: true,
          facebookPageId: true,
          instagramAccountId: true,
          metaBusinessId: true,
          encryptedAccessToken: true,
          connectionStatus: true,
        },
      },
      identity: { select: { externalUserId: true } },
    },
  });
  if (!conversation) throw new NotFoundError('Conversation');

  const platform = conversation.account.platform as 'MESSENGER' | 'INSTAGRAM' | 'WHATSAPP';
  const assetId =
    platform === 'INSTAGRAM'
      ? (conversation.account.instagramAccountId ?? conversation.account.externalAccountId)
      : conversation.account.externalAccountId;

  let threadId = conversation.externalConversationId;

  // One best-effort Graph call per conversation, only when nothing is cached,
  // the account is connected and credentials exist. A refusal (permission gap,
  // changed API) simply leaves threadId null — the fallback link is used.
  if (
    !threadId &&
    platform !== 'WHATSAPP' &&
    conversation.account.connectionStatus === 'CONNECTED' &&
    conversation.account.encryptedAccessToken
  ) {
    const token = decryptAccessToken(conversation.account.encryptedAccessToken);
    const pageId = conversation.account.facebookPageId ?? conversation.account.externalAccountId;
    if (token && (platform === 'INSTAGRAM' ? conversation.account.facebookPageId || conversation.account.externalAccountId : true)) {
      try {
        const graph = options.graphClient ?? createMetaGraphClient(metaGraphApiVersion());
        const resolved = await graph.resolveConversationId({
          pageId,
          platform,
          participantId: conversation.identity.externalUserId,
          pageAccessToken: token,
        });
        // Structured outcome: a resolved thread id is cached permanently; an
        // empty listing or a refusal (resolved.error, when present) simply
        // degrades to the Page inbox fallback below — never a broken click.
        if (resolved.conversationId) {
          threadId = resolved.conversationId;
          await prisma.communicationConversation.update({
            where: { id: conversation.id },
            data: { externalConversationId: resolved.conversationId },
          });
        }
      } catch {
        // Best-effort only — never break the click.
      }
    }
  }

  return buildInboxUrl({
    platform,
    verifiedUrl: conversation.verifiedInboxUrl,
    metaBusinessId: conversation.account.metaBusinessId,
    assetId,
    threadId,
  });
}
