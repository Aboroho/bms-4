import 'server-only';

import { prisma } from '@/lib/db';
import { NotFoundError } from '@/lib/errors';
import type { SessionUser } from '@/lib/auth/session';
import type {
  CommunicationConversationView,
  CommunicationIdentityView,
  CommunicationPlatformKey,
} from '../../shared';
import { buildInboxUrl } from '../../domain/inbox-url';
import { communicationStoreIdsFor } from './meta-settings';

/**
 * Communication history queries for the customer and order detail pages.
 *
 * A customer is a GLOBAL record and may have conversations with accounts of
 * several different stores — the ACTIVE store alone never decides visibility.
 * Every query here resolves the set of stores in which the user holds
 * `communications.history.view` and returns only conversations of accounts
 * belonging to those stores. System/reference messages ("ordercode:…" echoes)
 * are stored for traceability but filtered out of the normal display.
 */

const MESSAGES_PER_CONVERSATION = 20;

export type CommunicationHistoryView = {
  conversations: CommunicationConversationView[];
  /** Whether the user may link/unlink identities in any relevant store. */
  canManageIdentities: boolean;
};

async function conversationViews(params: {
  where: { customerId?: string; orderId?: string };
  storeIds: string[];
}): Promise<CommunicationConversationView[]> {
  if (params.storeIds.length === 0) return [];
  const conversations = await prisma.communicationConversation.findMany({
    where: {
      account: { storeId: { in: params.storeIds } },
      ...(params.where.customerId ? { identity: { customerId: params.where.customerId } } : {}),
      ...(params.where.orderId
        ? { OR: [{ orderId: params.where.orderId }, { messages: { some: { orderId: params.where.orderId } } }] }
        : {}),
    },
    include: {
      account: {
        select: {
          platform: true,
          displayName: true,
          metaBusinessId: true,
          externalAccountId: true,
          instagramAccountId: true,
          connectionStatus: true,
          encryptedAccessToken: true,
          store: { select: { name: true } },
        },
      },
      identity: { select: { displayName: true, username: true, externalUserId: true } },
      messages: {
        where: { isSystemReference: false },
        orderBy: { sentAt: 'desc' },
        take: MESSAGES_PER_CONVERSATION,
        include: { attachments: true },
      },
    },
    orderBy: { lastMessageAt: { sort: 'desc', nulls: 'last' } },
    take: 25,
  });

  return conversations.map((conversation) => {
    const platform = conversation.account.platform as CommunicationPlatformKey;
    const assetId =
      platform === 'INSTAGRAM'
        ? (conversation.account.instagramAccountId ?? conversation.account.externalAccountId)
        : conversation.account.externalAccountId;
    const inbox = buildInboxUrl({
      platform,
      verifiedUrl: conversation.verifiedInboxUrl,
      metaBusinessId: conversation.account.metaBusinessId,
      assetId,
      threadId: conversation.externalConversationId,
      metaInboxSelectedItemId: conversation.metaInboxSelectedItemId,
    });
    /*
     * When no direct thread link exists yet but the account is connected with
     * stored credentials, the link points at the click-time resolver route:
     * pages never call the Graph API while rendering — the conversation ID is
     * resolved (and cached) only when somebody actually clicks the link.
     */
    const resolvableOnClick =
      !conversation.externalConversationId &&
      !conversation.verifiedInboxUrl &&
      inbox?.kind === 'ASSET_INBOX' &&
      conversation.account.connectionStatus === 'CONNECTED' &&
      Boolean(conversation.account.encryptedAccessToken);
    const inboxUrl = resolvableOnClick ? `/api/meta/inbox-link/${conversation.id}` : (inbox?.url ?? null);
    return {
      id: conversation.id,
      platform,
      accountName: conversation.account.store.name,
      accountDisplayName: conversation.account.displayName,
      storeName: conversation.account.store.name,
      identityName: conversation.identity.displayName,
      identityUsername: conversation.identity.username,
      externalUserId: conversation.identity.externalUserId,
      lastMessageAt: conversation.lastMessageAt?.toISOString() ?? null,
      lastMessagePreview: conversation.lastMessagePreview,
      inboxUrl,
      inboxBusinessIdMissing: inbox?.missingBusinessId ?? false,
      messages: conversation.messages
        .map((message) => ({
          id: message.id,
          direction: message.direction,
          messageType: message.messageType,
          text: message.text,
          sentAt: message.sentAt.toISOString(),
          attachments: message.attachments.map((attachment) => ({
            id: attachment.id,
            type: attachment.type,
            filename: attachment.filename,
            // Protected media endpoint only — never temporary Meta URLs.
            url: `/api/communications/attachments/${attachment.id}`,
            mimeType: attachment.mimeType,
            sizeBytes: attachment.sizeBytes,
          })),
        }))
        .reverse(),
    };
  });
}

/** Communication history for one customer, limited to the user's permitted stores. */
export async function customerCommunicationHistory(user: SessionUser, customerId: string): Promise<CommunicationHistoryView> {
  const storeIds = await communicationStoreIdsFor(user, 'communications.history.view');
  const conversations = await conversationViews({ where: { customerId }, storeIds });
  const manageStoreIds = await communicationStoreIdsFor(user, 'communications.identity.manage');
  return { conversations, canManageIdentities: manageStoreIds.length > 0 };
}

/**
 * Communication history associated with one order: conversations linked to the
 * order through the messaging model (the "ordercode:" convention) — again only
 * from stores the user may read.
 */
export async function orderCommunicationHistory(user: SessionUser, orderId: string): Promise<CommunicationHistoryView> {
  const order = await prisma.order.findUnique({ where: { id: orderId }, select: { id: true } });
  if (!order) throw new NotFoundError('Order');
  const storeIds = await communicationStoreIdsFor(user, 'communications.history.view');
  const conversations = await conversationViews({ where: { orderId }, storeIds });
  return { conversations, canManageIdentities: false };
}

/**
 * Whether any captured conversation is linked to this order, from the stores
 * the viewer may read — WITHOUT loading the conversations.
 *
 * The order page shows a Communication tab only when history exists, and the
 * tab's content is now loaded on demand when the tab is opened (see
 * `orderCommunicationHistoryAction`). Deciding tab visibility used to load
 * every linked conversation with its messages and attachments (8 statements,
 * plus the per-message mapping work) on every order-detail render, for a tab
 * most viewers never open. This probe resolves the same store scope and asks
 * for a single conversation id.
 */
export async function orderHasCommunicationHistory(user: SessionUser, orderId: string): Promise<boolean> {
  const storeIds = await communicationStoreIdsFor(user, 'communications.history.view');
  if (storeIds.length === 0) return false;
  const found = await prisma.communicationConversation.findFirst({
    where: {
      account: { storeId: { in: storeIds } },
      OR: [{ orderId }, { messages: { some: { orderId } } }],
    },
    select: { id: true },
  });
  return found !== null;
}

/** The identities linked to a customer, for the customer page's link/unlink controls. */
export async function customerIdentities(user: SessionUser, customerId: string): Promise<CommunicationIdentityView[]> {
  const storeIds = await communicationStoreIdsFor(user, 'communications.history.view');
  if (storeIds.length === 0) return [];
  const identities = await prisma.communicationIdentity.findMany({
    where: { customerId, account: { storeId: { in: storeIds } } },
    include: {
      account: { select: { platform: true, displayName: true, store: { select: { name: true } } } },
      customer: { select: { name: true } },
    },
    orderBy: { createdAt: 'asc' },
  });
  return identities.map((identity) => ({
    id: identity.id,
    platform: identity.account.platform as CommunicationPlatformKey,
    accountName: identity.account.displayName,
    storeName: identity.account.store.name,
    externalUserId: identity.externalUserId,
    displayName: identity.displayName,
    username: identity.username,
    customerId: identity.customerId,
    customerName: identity.customer?.name ?? null,
  }));
}

/**
 * Recent UNLINKED identities the user could link to a customer — limited to
 * stores where the user holds `communications.identity.manage`, because linking
 * is an action on those stores' accounts.
 */
export async function linkableIdentities(user: SessionUser): Promise<CommunicationIdentityView[]> {
  const storeIds = await communicationStoreIdsFor(user, 'communications.identity.manage');
  if (storeIds.length === 0) return [];
  const identities = await prisma.communicationIdentity.findMany({
    where: { customerId: null, account: { storeId: { in: storeIds }, connectionStatus: { not: 'DISCONNECTED' } } },
    include: { account: { select: { platform: true, displayName: true, store: { select: { name: true } } } } },
    orderBy: { updatedAt: 'desc' },
    take: 50,
  });
  return identities.map((identity) => ({
    id: identity.id,
    platform: identity.account.platform as CommunicationPlatformKey,
    accountName: identity.account.displayName,
    storeName: identity.account.store.name,
    externalUserId: identity.externalUserId,
    displayName: identity.displayName,
    username: identity.username,
    customerId: null,
    customerName: null,
  }));
}
