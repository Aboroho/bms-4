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
 *  2. previously resolved identifiers are reused (cache): the Graph
 *     conversation ID (`externalConversationId`, `t_...`) and, for
 *     Messenger, the Business Suite inbox item ID
 *     (`metaInboxSelectedItemId`) — two SEPARATE identifiers that are never
 *     substituted for each other;
 *  3. otherwise (either identifier missing for Messenger; the thread ID
 *     missing for Instagram) the official Page Conversations API
 *     (GET /{page-id}/conversations?user_id=…&platform=messenger|instagram)
 *     is consulted best-effort and whatever it returns is persisted
 *     independently — the conversation ID always when present, the item ID
 *     only when the response carries a valid inbox link;
 *  4. every failure degrades to the asset-inbox fallback link, and with
 *     nothing resolvable the result is null — never a broken link, never an
 *     invented or guessed conversation link.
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
  let selectedItemId = conversation.metaInboxSelectedItemId;

  /*
   * One best-effort Graph call per conversation, only while an identifier is
   * still missing, the account is connected and credentials exist. Messenger
   * needs BOTH identifiers cached before the API is skipped; when both are
   * stored no request is made at all. A refusal (permission gap, changed
   * API) simply leaves the missing identifier null — the fallback link is
   * used and nothing is fabricated.
   */
  const needsResolution =
    platform !== 'WHATSAPP' &&
    conversation.account.connectionStatus === 'CONNECTED' &&
    Boolean(conversation.account.encryptedAccessToken) &&
    (platform === 'INSTAGRAM' ? !threadId : !threadId || !selectedItemId);
  if (needsResolution) {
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
        // Structured outcome: resolved identifiers are cached permanently and
        // independently — the Graph conversation ID when returned, the
        // Business Suite item ID only when the response carried a valid
        // inbox link. An empty listing or a refusal (resolved.error, when
        // present) simply degrades to the Page inbox fallback below — never
        // a broken click, never an invented conversation link.
        const data: { externalConversationId?: string; metaInboxSelectedItemId?: string } = {};
        if (resolved.conversationId && resolved.conversationId !== threadId) {
          threadId = resolved.conversationId;
          data.externalConversationId = resolved.conversationId;
        }
        if (
          platform === 'MESSENGER' &&
          resolved.metaInboxSelectedItemId &&
          resolved.metaInboxSelectedItemId !== selectedItemId
        ) {
          selectedItemId = resolved.metaInboxSelectedItemId;
          data.metaInboxSelectedItemId = resolved.metaInboxSelectedItemId;
        }
        if (Object.keys(data).length > 0) {
          await prisma.communicationConversation.update({ where: { id: conversation.id }, data });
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
    metaInboxSelectedItemId: selectedItemId,
  });
}
