import 'server-only';

import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { NotFoundError } from '@/lib/errors';
import type { SessionUser } from '@/lib/auth/session';
import type {
  ChatMessageView,
  CommunicationMessageStatusKey,
  ConversationContextView,
  InboxConversationItem,
} from '../../shared';
import { buildInboxUrl } from '../../domain/inbox-url';
import { communicationStoreIdsFor } from './meta-settings';

/**
 * Queries behind the unified conversations experience (global inbox and
 * contextual chat).
 *
 * Store scoping is enforced HERE for every query: the set of stores in which
 * the user holds `communications.history.view` is resolved server-side and a
 * conversation outside that set is reported as not found — a client-supplied
 * conversation or store id is never trusted. System/reference messages
 * ("ordercode:…") are excluded from every chat payload.
 */

const INBOX_PAGE_SIZE = 30;
const MESSAGE_PAGE_SIZE = 50;
const UNREAD_SCAN_LIMIT = 120;

export type InboxFilters = {
  search?: string | null;
  storeId?: string | null;
  platform?: 'MESSENGER' | 'INSTAGRAM' | 'WHATSAPP' | null;
  accountId?: string | null;
  unreadOnly?: boolean;
  /** ISO timestamp cursor — conversations with lastMessageAt before it. */
  cursor?: string | null;
};

export type InboxPage = {
  items: InboxConversationItem[];
  nextCursor: string | null;
  /** Stores/accounts the user may filter by (server-derived, permission-scoped). */
  stores: Array<{ id: string; name: string }>;
  accounts: Array<{ id: string; displayName: string; platform: string; storeId: string }>;
};

/**
 * The unread count for one user across every requested conversation, in ONE
 * database round trip.
 *
 * This used to issue one `count()` per conversation, so a 30-conversation inbox
 * page cost 30 count queries and unread-only mode — which scans up to
 * `UNREAD_SCAN_LIMIT` candidates — cost 120 of them. Measured on the benchmark
 * dataset that was 130 round trips and ~4.2s of database time for a single
 * inbox page.
 *
 * The semantics are unchanged, deliberately and exactly:
 *
 *   • only INBOUND messages count;
 *   • system/reference messages ("ordercode:…") never count;
 *   • a message counts only when it was sent after this user's `lastReadAt`
 *     cursor for that conversation;
 *   • a conversation this user has never opened has no cursor, so every
 *     inbound non-system message in it is unread — the `r."lastReadAt" IS NULL`
 *     branch below, which is the same as omitting the `sentAt` predicate.
 *
 * The LEFT JOIN is what preserves that last rule: conversations without a read
 * state must still be counted rather than dropped. Conversations with no unread
 * messages simply do not appear in the result, and the caller defaults them to
 * zero, exactly as the per-conversation version did.
 *
 * `$queryRaw` with `Prisma.sql`/`Prisma.join` keeps every value a bound
 * parameter — conversation ids and the user id are never interpolated into the
 * statement text.
 */
async function unreadCountsFor(userId: string, conversationIds: string[]): Promise<Map<string, number>> {
  if (conversationIds.length === 0) return new Map();
  const rows = await prisma.$queryRaw<Array<{ conversationId: string; unread: number }>>(Prisma.sql`
    SELECT m."conversationId" AS "conversationId", COUNT(*)::int AS "unread"
    FROM "CommunicationMessage" m
    LEFT JOIN "CommunicationReadState" r
      ON r."conversationId" = m."conversationId" AND r."userId" = ${userId}
    WHERE m."conversationId" IN (${Prisma.join(conversationIds)})
      AND m."direction" = 'INBOUND'::"CommunicationDirection"
      AND m."isSystemReference" = false
      AND (r."lastReadAt" IS NULL OR m."sentAt" > r."lastReadAt")
    GROUP BY m."conversationId"
  `);
  return new Map(rows.map((row) => [row.conversationId, Number(row.unread)]));
}

/**
 * The permission-scoped stores/accounts available as inbox filters.
 *
 * `resolvedStoreIds` lets a caller that has already resolved the authorized
 * store set for `communications.history.view` pass it in, so the scope is read
 * from the database once per request rather than once per helper. It is only
 * ever a set the caller itself derived from the same permission for the same
 * user — never a client-supplied value.
 */
export async function inboxFilterOptions(
  user: SessionUser,
  resolvedStoreIds?: string[],
): Promise<Pick<InboxPage, 'stores' | 'accounts'>> {
  const storeIds = resolvedStoreIds ?? (await communicationStoreIdsFor(user, 'communications.history.view'));
  if (storeIds.length === 0) return { stores: [], accounts: [] };
  const [stores, accounts] = await Promise.all([
    prisma.store.findMany({ where: { id: { in: storeIds }, isActive: true, deletedAt: null }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
    prisma.communicationAccount.findMany({
      where: { storeId: { in: storeIds } },
      select: { id: true, displayName: true, platform: true, storeId: true },
      orderBy: [{ platform: 'asc' }, { displayName: 'asc' }],
    }),
  ]);
  return { stores, accounts };
}

/**
 * One page of the global conversation inbox across the user's permitted
 * stores. Search matches identity name/username/external id and the message
 * preview; unread-only is computed per user (bounded scan, documented).
 */
export async function inboxConversations(user: SessionUser, filters: InboxFilters): Promise<InboxPage> {
  // Resolved once here and handed to the filter-options read, instead of each
  // helper re-resolving the same permission scope.
  const storeIds = await communicationStoreIdsFor(user, 'communications.history.view');
  const options = await inboxFilterOptions(user, storeIds);
  const empty: InboxPage = { items: [], nextCursor: null, ...options };
  if (storeIds.length === 0) return empty;

  const effectiveStores = filters.storeId ? storeIds.filter((id) => id === filters.storeId) : storeIds;
  if (effectiveStores.length === 0) return empty;

  const search = filters.search?.trim() || null;
  const cursorDate = filters.cursor ? new Date(filters.cursor) : null;

  const conversations = await prisma.communicationConversation.findMany({
    where: {
      account: {
        storeId: { in: effectiveStores },
        ...(filters.platform ? { platform: filters.platform } : {}),
        ...(filters.accountId ? { id: filters.accountId } : {}),
      },
      ...(search
        ? {
            OR: [
              { lastMessagePreview: { contains: search, mode: 'insensitive' as const } },
              { identity: { displayName: { contains: search, mode: 'insensitive' as const } } },
              { identity: { username: { contains: search, mode: 'insensitive' as const } } },
              { identity: { externalUserId: { contains: search, mode: 'insensitive' as const } } },
              { identity: { customer: { name: { contains: search, mode: 'insensitive' as const } } } },
            ],
          }
        : {}),
      ...(cursorDate && !Number.isNaN(cursorDate.getTime()) ? { lastMessageAt: { lt: cursorDate } } : {}),
    },
    include: {
      account: { select: { id: true, platform: true, displayName: true, connectionStatus: true, storeId: true, store: { select: { name: true } } } },
      identity: { select: { displayName: true, username: true, externalUserId: true, customer: { select: { id: true, name: true } } } },
    },
    orderBy: [{ lastMessageAt: { sort: 'desc', nulls: 'last' } }, { id: 'desc' }],
    // Unread-only filters in memory below, so a bounded candidate set is fetched.
    take: filters.unreadOnly ? UNREAD_SCAN_LIMIT : INBOX_PAGE_SIZE + 1,
  });

  const unread = await unreadCountsFor(user.id, conversations.map((conversation) => conversation.id));
  let items: InboxConversationItem[] = conversations.map((conversation) => ({
    id: conversation.id,
    platform: conversation.account.platform as InboxConversationItem['platform'],
    accountId: conversation.account.id,
    accountDisplayName: conversation.account.displayName,
    accountConnected: conversation.account.connectionStatus === 'CONNECTED',
    storeId: conversation.account.storeId,
    storeName: conversation.account.store.name,
    identityName: conversation.identity.displayName,
    identityUsername: conversation.identity.username,
    externalUserId: conversation.identity.externalUserId,
    customerId: conversation.identity.customer?.id ?? null,
    customerName: conversation.identity.customer?.name ?? null,
    lastMessageAt: conversation.lastMessageAt?.toISOString() ?? null,
    lastMessagePreview: conversation.lastMessagePreview,
    unreadCount: unread.get(conversation.id) ?? 0,
  }));

  let nextCursor: string | null = null;
  if (filters.unreadOnly) {
    items = items.filter((item) => item.unreadCount > 0).slice(0, INBOX_PAGE_SIZE);
  } else if (conversations.length > INBOX_PAGE_SIZE) {
    const last = items[INBOX_PAGE_SIZE - 1];
    items = items.slice(0, INBOX_PAGE_SIZE);
    nextCursor = last?.lastMessageAt ?? null;
  }

  return { items, nextCursor, ...options };
}

/** Loads one conversation and verifies the user may view it (store scope). */
async function viewableConversation(user: SessionUser, conversationId: string) {
  const conversation = await prisma.communicationConversation.findUnique({
    where: { id: conversationId },
    include: {
      account: {
        select: {
          id: true,
          storeId: true,
          platform: true,
          displayName: true,
          connectionStatus: true,
          metaBusinessId: true,
          externalAccountId: true,
          instagramAccountId: true,
          wabaId: true,
          // Server-side only (never mapped into any view): decides whether the
          // inbox link can point at the click-time resolver route.
          encryptedAccessToken: true,
          store: { select: { name: true } },
        },
      },
      identity: {
        select: {
          id: true,
          displayName: true,
          username: true,
          externalUserId: true,
          customer: { select: { id: true, name: true, primaryPhone: true } },
        },
      },
      order: { select: { id: true, code: true, status: true } },
    },
  });
  if (!conversation) throw new NotFoundError('Conversation');
  const storeIds = await communicationStoreIdsFor(user, 'communications.history.view');
  if (!storeIds.includes(conversation.account.storeId)) throw new NotFoundError('Conversation');
  return conversation;
}

/** The header/context payload for one conversation (chat + context panel). */
export async function conversationContext(user: SessionUser, conversationId: string): Promise<ConversationContextView> {
  const conversation = await viewableConversation(user, conversationId);
  const platform = conversation.account.platform as ConversationContextView['platform'];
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
   * Same click-time resolution behaviour as customer/order history: with no
   * resolved thread yet but a connected account holding credentials, the
   * link points at the resolver route (resolves + caches the real thread on
   * click, then redirects) instead of a direct URL. Pages never call Meta
   * while rendering.
   */
  const resolvableOnClick =
    !conversation.externalConversationId &&
    !conversation.verifiedInboxUrl &&
    inbox?.kind === 'ASSET_INBOX' &&
    conversation.account.connectionStatus === 'CONNECTED' &&
    Boolean(conversation.account.encryptedAccessToken);
  const inboxUrl = resolvableOnClick ? `/api/meta/inbox-link/${conversation.id}` : (inbox?.url ?? null);
  const manageStoreIds = await communicationStoreIdsFor(user, 'communications.identity.manage');
  return {
    id: conversation.id,
    platform,
    accountId: conversation.account.id,
    accountDisplayName: conversation.account.displayName,
    accountConnected: conversation.account.connectionStatus === 'CONNECTED',
    storeId: conversation.account.storeId,
    storeName: conversation.account.store.name,
    identityId: conversation.identity.id,
    identityName: conversation.identity.displayName,
    identityUsername: conversation.identity.username,
    externalUserId: conversation.identity.externalUserId,
    customer: conversation.identity.customer
      ? { id: conversation.identity.customer.id, name: conversation.identity.customer.name, primaryPhone: conversation.identity.customer.primaryPhone }
      : null,
    order: conversation.order ? { id: conversation.order.id, code: conversation.order.code, status: conversation.order.status } : null,
    inboxUrl,
    inboxBusinessIdMissing: inbox?.missingBusinessId ?? false,
    canManageIdentities: manageStoreIds.includes(conversation.account.storeId),
    lastInboundAt: conversation.lastInboundAt?.toISOString() ?? null,
    syncedAt: conversation.syncedAt?.toISOString() ?? null,
    hasOlderHistory: Boolean(conversation.syncCursor),
  };
}

function messageView(message: {
  id: string;
  direction: string;
  status: string;
  messageType: string;
  text: string | null;
  sentAt: Date;
  updatedAt: Date;
  sentByName: string | null;
  failureMessage: string | null;
  failureCode: string | null;
  templateName: string | null;
  templateLanguageCode: string | null;
  externalMessageId: string | null;
  replyToMessageId: string | null;
  replyToExternalId: string | null;
  replyToSenderName: string | null;
  replyToPreviewText: string | null;
  replyToMessageType: string | null;
  attachments: Array<{
    id: string;
    type: string;
    filename: string | null;
    url: string | null;
    mimeType: string | null;
    sizeBytes: number | null;
    storageKey: string | null;
  }>;
}): ChatMessageView {
  return {
    id: message.id,
    direction: message.direction as ChatMessageView['direction'],
    status: message.status as CommunicationMessageStatusKey,
    messageType: message.messageType,
    text: message.text,
    sentAt: message.sentAt.toISOString(),
    updatedAt: message.updatedAt.toISOString(),
    sentByName: message.sentByName,
    failureMessage: message.failureMessage,
    failureCode: message.failureCode,
    templateName: message.templateName,
    templateLanguageCode: message.templateLanguageCode,
    externalMessageId: message.externalMessageId,
    reply:
      message.replyToExternalId || message.replyToPreviewText || message.replyToMessageId
        ? {
            messageId: message.replyToMessageId,
            externalId: message.replyToExternalId,
            senderName: message.replyToSenderName ?? 'Message',
            previewText: message.replyToPreviewText ?? 'Message',
            messageType: message.replyToMessageType ?? 'text',
          }
        : null,
    attachments: message.attachments.map((attachment) => ({
      id: attachment.id,
      type: attachment.type,
      filename: attachment.filename,
      // Clients only ever receive the protected internal media endpoint —
      // never a temporary Meta URL, access token or filesystem path. The
      // endpoint streams the durable file, lazily hydrating it from the
      // platform reference when storageKey is still null.
      url: `/api/communications/attachments/${attachment.id}`,
      mimeType: attachment.mimeType,
      sizeBytes: attachment.sizeBytes,
    })),
  };
}

export type ConversationMessagesPayload = {
  messages: ChatMessageView[];
  serverTime: string;
  /** True when older messages exist locally beyond the returned page. */
  hasOlderLocally: boolean;
};

/**
 * Messages for the chat. Three modes:
 *  - incremental (`since`): only rows created or CHANGED after the cursor —
 *    this is what the 5-second focused-chat poll calls;
 *  - history page (`before`): the page of messages older than the cursor;
 *  - initial: the latest page, returned in chronological order.
 * "ordercode:" reference messages are always excluded.
 */
export async function conversationMessages(
  user: SessionUser,
  conversationId: string,
  options: { since?: string | null; before?: string | null; limit?: number } = {},
): Promise<ConversationMessagesPayload> {
  const conversation = await viewableConversation(user, conversationId);
  const limit = Math.min(Math.max(options.limit ?? MESSAGE_PAGE_SIZE, 1), 100);
  const base = { conversationId: conversation.id, isSystemReference: false };

  if (options.since) {
    const since = new Date(options.since);
    if (Number.isNaN(since.getTime())) throw new NotFoundError('Conversation');
    const changed = await prisma.communicationMessage.findMany({
      where: { ...base, updatedAt: { gt: since } },
      include: { attachments: true },
      orderBy: [{ sentAt: 'asc' }],
      take: 200,
    });
    return { messages: changed.map(messageView), serverTime: new Date().toISOString(), hasOlderLocally: false };
  }

  const before = options.before ? new Date(options.before) : null;
  if (options.before && (!before || Number.isNaN(before.getTime()))) throw new NotFoundError('Conversation');
  const rows = await prisma.communicationMessage.findMany({
    where: { ...base, ...(before ? { sentAt: { lt: before } } : {}) },
    include: { attachments: true },
    orderBy: [{ sentAt: 'desc' }, { id: 'desc' }],
    take: limit + 1,
  });
  const hasOlderLocally = rows.length > limit;
  const page = rows.slice(0, limit).reverse();
  return { messages: page.map(messageView), serverTime: new Date().toISOString(), hasOlderLocally };
}
