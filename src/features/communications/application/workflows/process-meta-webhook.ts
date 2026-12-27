import 'server-only';

import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { parseOrderReference } from '../../domain/order-reference';
import { replyPreviewText, replySenderLabel } from '../../domain/reply-preview';
import type { NormalizedMessageEvent, NormalizedStatusEvent } from '../../domain/webhook-normalize';
import { hydrateAttachmentsForMessage } from '../commands/attachments';
import { maybeFetchMessengerProfileAfterFirstMessage } from '../commands/messenger-profile';
import type { MetaGraphClient } from '../../infrastructure/meta-graph';

/**
 * Persistence pipeline for normalized Meta messaging webhook events.
 *
 * This is a SYSTEM operation — the webhook is authenticated by its signature,
 * not by a staff session — so no user permission checks appear here. The store
 * of every record comes exclusively from the connected account resolved by the
 * Page/Instagram account ID in the payload; an arbitrary store ID supplied by
 * a webhook payload is never trusted.
 *
 * Transaction safety: identity upsert, conversation upsert, message +
 * attachment insertion, conversation preview/timestamp updates and order
 * matching all run in ONE database transaction per event. A failure anywhere
 * rolls the whole event back, so Meta's retry reprocesses it cleanly instead
 * of hitting the dedupe constraint. When a delivery is a duplicate (already
 * stored, or a concurrent delivery won the race), the pipeline still REPAIRS
 * denormalized side effects — conversation preview, last-inbound anchor and
 * any missing order link — so a partially-applied earlier attempt converges
 * instead of staying broken forever.
 *
 * Early statuses: a WhatsApp/Messenger status webhook can arrive BEFORE the
 * send response stamps the platform's real message id onto the provisional
 * row. Such statuses are parked in CommunicationPendingStatus and applied the
 * moment the real id is known (send response or echo reconciliation) — they
 * are never silently dropped. Lifecycle ordering is monotonic: a late
 * "delivered" can never downgrade READ.
 */

export type ProcessEventsSummary = {
  stored: number;
  duplicates: number;
  /** Events for accounts this deployment does not know — ignored safely. */
  unknownAccounts: number;
  orderMatches: number;
  ignored: number;
  /** Delivery/read/failed updates applied to outgoing messages. */
  statusUpdates: number;
  /** Outgoing echoes reconciled with a pending composer send (no duplicates). */
  echoesReconciled: number;
};

export type ProcessEventOutcome = 'STORED' | 'DUPLICATE' | 'RECONCILED' | 'UNKNOWN_ACCOUNT' | 'IGNORED';

type Tx = Prisma.TransactionClient;

const PREVIEW_LENGTH = 300;
/** Parked statuses older than this are pruned instead of applied forever-late. */
const PENDING_STATUS_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** Echo reconciliation window for composer sends (provisional → echo). */
const ECHO_RECONCILE_WINDOW_MS = 10 * 60 * 1000;

function previewOf(event: NormalizedMessageEvent): string {
  const text = event.text?.replace(/\s+/g, ' ').trim();
  if (text) return text.slice(0, PREVIEW_LENGTH);
  if (event.attachments.length > 0) return `[${event.attachments[0]!.type} attachment]`;
  return '';
}

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

/**
 * Lifecycle ordering for outgoing messages. Statuses only ever move FORWARD:
 * a late "delivered" webhook can never downgrade a message already READ, and
 * FAILED is terminal except that a real delivery receipt outranks a spurious
 * earlier failure of the same message id.
 */
const STATUS_RANK: Record<string, number> = { PENDING: 0, SENDING: 1, SENT: 2, DELIVERED: 3, READ: 4, FAILED: 2 };

export function upgradeStatus(current: string, next: 'SENT' | 'DELIVERED' | 'READ'): 'SENT' | 'DELIVERED' | 'READ' | 'FAILED' {
  if (current === 'FAILED') return next; // a real receipt wins over a send failure
  return (STATUS_RANK[next] ?? 0) >= (STATUS_RANK[current] ?? 0) ? next : (current as 'SENT' | 'DELIVERED' | 'READ' | 'FAILED');
}

/**
 * Parks a status whose message row does not carry the real external id yet.
 * Idempotent on (accountId, externalMessageId, kind): duplicate deliveries
 * refresh the failure detail but keep the first-seen occurrence time.
 */
async function parkStatus(
  client: Tx | typeof prisma,
  params: { accountId: string; externalMessageId: string; kind: 'SENT' | 'DELIVERED' | 'READ' | 'FAILED'; failureCode: string | null; failureMessage: string | null },
): Promise<void> {
  await client.communicationPendingStatus.upsert({
    where: {
      accountId_externalMessageId_kind: {
        accountId: params.accountId,
        externalMessageId: params.externalMessageId,
        kind: params.kind,
      },
    },
    update: { failureCode: params.failureCode, failureMessage: params.failureMessage },
    create: {
      accountId: params.accountId,
      externalMessageId: params.externalMessageId,
      kind: params.kind,
      failureCode: params.failureCode,
      failureMessage: params.failureMessage,
      occurredAt: new Date(),
    },
  });
}

/**
 * Applies any parked statuses for one external message id onto its message
 * row (in lifecycle order, monotonically) and deletes the consumed rows.
 * Called the moment a real external id is stamped onto a row — by the send
 * pipeline after a successful platform call, or by echo reconciliation here.
 * Also prunes long-expired parked rows for the account.
 */
export async function applyPendingStatusesForMessage(
  tx: Tx,
  params: { accountId: string; externalMessageId: string; messageId: string },
): Promise<void> {
  const cutoff = new Date(Date.now() - PENDING_STATUS_TTL_MS);
  await tx.communicationPendingStatus.deleteMany({ where: { accountId: params.accountId, receivedAt: { lt: cutoff } } });

  const rows = await tx.communicationPendingStatus.findMany({
    where: { accountId: params.accountId, externalMessageId: params.externalMessageId },
    orderBy: { occurredAt: 'asc' },
  });
  if (rows.length === 0) return;
  const message = await tx.communicationMessage.findUnique({ where: { id: params.messageId }, select: { status: true } });
  if (!message) return;

  let status = message.status as string;
  const data: { status?: 'SENT' | 'DELIVERED' | 'READ' | 'FAILED'; deliveredAt?: Date; readAt?: Date; failureCode?: string | null; failureMessage?: string | null } = {};
  const lifecycle = rows
    .filter((row) => row.kind !== 'FAILED')
    .sort((a, b) => (STATUS_RANK[a.kind] ?? 0) - (STATUS_RANK[b.kind] ?? 0) || a.occurredAt.getTime() - b.occurredAt.getTime());
  for (const row of lifecycle) {
    const next = row.kind as 'SENT' | 'DELIVERED' | 'READ';
    const upgraded = upgradeStatus(status, next);
    if (upgraded !== status) {
      status = upgraded;
      data.status = upgraded;
      if (next === 'DELIVERED') data.deliveredAt = row.occurredAt;
      if (next === 'READ') data.readAt = row.occurredAt;
    }
  }
  const failed = rows.find((row) => row.kind === 'FAILED');
  if (failed && status !== 'READ' && status !== 'DELIVERED') {
    status = 'FAILED';
    data.status = 'FAILED';
    data.failureCode = failed.failureCode?.slice(0, 60) ?? null;
    data.failureMessage = failed.failureMessage?.slice(0, 500) ?? 'The platform reported that this message could not be delivered.';
  }
  if (data.status) {
    await tx.communicationMessage.update({ where: { id: params.messageId }, data });
  }
  await tx.communicationPendingStatus.deleteMany({ where: { id: { in: rows.map((row) => row.id) } } });
}

/**
 * Applies one delivery/read/failed update from the webhook to the messages it
 * refers to. The account is resolved exactly like message events — by the
 * payload's Page/IG/phone-number ID — so statuses can never touch another
 * store's data. Statuses whose message id is not known yet are PARKED (see
 * CommunicationPendingStatus) instead of being discarded.
 */
export async function processStatusEvent(event: NormalizedStatusEvent): Promise<number> {
  const account = await prisma.communicationAccount.findUnique({
    where: { platform_externalAccountId: { platform: event.platform, externalAccountId: event.accountExternalId } },
    select: { id: true, connectionStatus: true },
  });
  if (!account || account.connectionStatus === 'DISCONNECTED') return 0;

  let updated = 0;
  if (event.kind === 'DELIVERY' || event.kind === 'SENT') {
    const next: 'SENT' | 'DELIVERED' = event.kind === 'DELIVERY' ? 'DELIVERED' : 'SENT';
    for (const externalMessageId of event.externalMessageIds) {
      const message = await prisma.communicationMessage.findFirst({
        where: { externalMessageId, conversation: { accountId: account.id }, direction: 'OUTBOUND' },
        select: { id: true, status: true },
      });
      if (!message) {
        await parkStatus(prisma, { accountId: account.id, externalMessageId, kind: next, failureCode: null, failureMessage: null });
        continue;
      }
      const status = upgradeStatus(message.status, next);
      if (status !== message.status) {
        await prisma.communicationMessage.update({
          where: { id: message.id },
          data: { status, ...(next === 'DELIVERED' ? { deliveredAt: new Date() } : {}) },
        });
        updated += 1;
      }
    }
    return updated;
  }
  if (event.kind === 'READ') {
    // WhatsApp reports read per message id; Messenger/Instagram report a
    // watermark — everything WE sent at or before it was read by the customer.
    // (Provisional composer rows carry status PENDING/SENDING, so a watermark
    // already covers them even before their real id is stamped.)
    const now = new Date();
    if (event.externalMessageIds.length > 0) {
      for (const externalMessageId of event.externalMessageIds) {
        const message = await prisma.communicationMessage.findFirst({
          where: { externalMessageId, conversation: { accountId: account.id }, direction: 'OUTBOUND' },
          select: { id: true, status: true },
        });
        if (!message) {
          await parkStatus(prisma, { accountId: account.id, externalMessageId, kind: 'READ', failureCode: null, failureMessage: null });
          continue;
        }
        const status = upgradeStatus(message.status, 'READ');
        if (status !== message.status) {
          await prisma.communicationMessage.update({ where: { id: message.id }, data: { status, readAt: now } });
          updated += 1;
        }
      }
      return updated;
    }
    if (event.watermark) {
      const result = await prisma.communicationMessage.updateMany({
        where: {
          conversation: { accountId: account.id },
          direction: 'OUTBOUND',
          sentAt: { lte: event.watermark },
          status: { in: ['PENDING', 'SENDING', 'SENT', 'DELIVERED'] },
        },
        data: { status: 'READ', readAt: now },
      });
      return result.count;
    }
    return 0;
  }
  // FAILED (WhatsApp): record the platform's failure reason on the message.
  for (const externalMessageId of event.externalMessageIds) {
    const message = await prisma.communicationMessage.findFirst({
      where: { externalMessageId, conversation: { accountId: account.id }, direction: 'OUTBOUND' },
      select: { id: true, status: true },
    });
    if (!message) {
      await parkStatus(prisma, {
        accountId: account.id,
        externalMessageId,
        kind: 'FAILED',
        failureCode: event.failureCode?.slice(0, 60) ?? null,
        failureMessage: event.failureMessage?.slice(0, 500) ?? 'The platform reported that this message could not be delivered.',
      });
      continue;
    }
    if (message.status === 'READ' || message.status === 'DELIVERED') continue;
    await prisma.communicationMessage.update({
      where: { id: message.id },
      data: {
        status: 'FAILED',
        failureCode: event.failureCode?.slice(0, 60) ?? null,
        failureMessage: event.failureMessage?.slice(0, 500) ?? 'The platform reported that this message could not be delivered.',
      },
    });
    updated += 1;
  }
  return updated;
}

/** Processes a batch of normalized events; returns a per-batch summary. */
export async function processMetaWebhookEvents(
  events: NormalizedMessageEvent[],
  statusEvents: NormalizedStatusEvent[] = [],
  options: { graphClient?: MetaGraphClient } = {},
): Promise<ProcessEventsSummary> {
  const summary: ProcessEventsSummary = { stored: 0, duplicates: 0, unknownAccounts: 0, orderMatches: 0, ignored: 0, statusUpdates: 0, echoesReconciled: 0 };
  for (const event of events) {
    const outcome = await processSingleEvent(event, options);
    if (outcome.outcome === 'STORED') {
      summary.stored += 1;
      if (outcome.orderMatched) summary.orderMatches += 1;
    } else if (outcome.outcome === 'DUPLICATE') summary.duplicates += 1;
    else if (outcome.outcome === 'RECONCILED') summary.echoesReconciled += 1;
    else if (outcome.outcome === 'UNKNOWN_ACCOUNT') summary.unknownAccounts += 1;
    else summary.ignored += 1;
  }
  for (const statusEvent of statusEvents) {
    summary.statusUpdates += await processStatusEvent(statusEvent);
  }
  return summary;
}

/** Updates conversation preview / last-message / last-inbound when the event is newer. */
async function touchConversation(
  tx: Tx,
  conversation: { id: string; lastMessageAt: Date | null; lastInboundAt: Date | null },
  event: NormalizedMessageEvent,
): Promise<void> {
  const isNewer = !conversation.lastMessageAt || event.sentAt >= conversation.lastMessageAt;
  const inboundAt =
    event.direction === 'INBOUND' && (!conversation.lastInboundAt || event.sentAt > conversation.lastInboundAt) ? event.sentAt : undefined;
  if (isNewer || inboundAt) {
    await tx.communicationConversation.update({
      where: { id: conversation.id },
      data: {
        ...(isNewer ? { lastMessageAt: event.sentAt, lastMessagePreview: previewOf(event) } : {}),
        ...(inboundAt ? { lastInboundAt: inboundAt } : {}),
      },
    });
  }
}

/**
 * Repairs side effects for an already-stored message: conversation
 * preview/timestamps and any missing order-reference application. Idempotent
 * — safe to run on every duplicate delivery.
 */
async function repairMessageSideEffects(
  tx: Tx,
  params: {
    event: NormalizedMessageEvent;
    accountStoreId: string;
    identity: { id: string; customerId: string | null };
    conversation: { id: string; lastMessageAt: Date | null; lastInboundAt: Date | null };
    message: { id: string; orderId: string | null; orderReference: string | null };
    orderReference: { orderCode: string } | null;
  },
): Promise<void> {
  await touchConversation(tx, params.conversation, params.event);
  const messageId = params.message.id;
  if (params.orderReference && params.message.orderId === null) {
    if (params.message.orderReference !== params.orderReference.orderCode) {
      await tx.communicationMessage.update({
        where: { id: messageId },
        data: { orderReference: params.orderReference.orderCode, isSystemReference: true },
      });
    }
    await applyOrderReference(tx, {
      orderCode: params.orderReference.orderCode,
      accountStoreId: params.accountStoreId,
      identityId: params.identity.id,
      identityCustomerId: params.identity.customerId,
      conversationId: params.conversation.id,
      messageId,
    });
  }
}

/**
 * The provisional-send matcher shared by echo reconciliation and race repair.
 * FIFO (oldest first): when two identical texts are sent close together, the
 * first echo belongs to the first send. Candidates are rows still carrying a
 * provisional id — genuinely in-flight sends, plus ambiguous failures whose
 * platform outcome was never confirmed (an echo is exactly the confirmation).
 */
function pendingEchoWhere(conversationId: string, text: string): Prisma.CommunicationMessageWhereInput {
  return {
    conversationId,
    direction: 'OUTBOUND',
    externalMessageId: { startsWith: 'pending:' },
    text,
    createdAt: { gte: new Date(Date.now() - ECHO_RECONCILE_WINDOW_MS) },
    OR: [
      { status: { in: ['PENDING', 'SENDING'] } },
      { status: 'FAILED', failureCode: 'OUTCOME_UNKNOWN' },
    ],
  };
}

/** Processes one normalized message event. Exposed for integration tests. */
export async function processSingleEvent(
  event: NormalizedMessageEvent,
  options: { graphClient?: MetaGraphClient } = {},
): Promise<{ outcome: ProcessEventOutcome; orderMatched: boolean }> {
  // 1. Resolve the connected account from the payload's Page/account ID.
  const account = await prisma.communicationAccount.findUnique({
    where: { platform_externalAccountId: { platform: event.platform, externalAccountId: event.accountExternalId } },
  });
  if (!account || account.connectionStatus === 'DISCONNECTED') {
    return { outcome: 'UNKNOWN_ACCOUNT', orderMatched: false };
  }

  let storedMessageId: string | null = null;
  // Set inside the transaction when this store creates the conversation's
  // FIRST message from an inbound Messenger event — the one-time profile
  // lookup trigger (evaluated post-commit by the profile command).
  let profileCandidateIdentityId: string | null = null;
  try {
    const outcome = await prisma.$transaction(
      async (tx) => {
        // 2. Find or create the customer-side identity, matched strictly by
        //    (accountId, externalUserId) — never by display name or username.
        const identity = await tx.communicationIdentity.upsert({
          where: { accountId_externalUserId: { accountId: account.id, externalUserId: event.customerExternalId } },
          // A platform-supplied profile name (WhatsApp contacts) refreshes the
          // stored display name — display data only, never customer matching.
          update: event.customerDisplayName ? { displayName: event.customerDisplayName.slice(0, 200) } : {},
          create: {
            accountId: account.id,
            externalUserId: event.customerExternalId,
            displayName: event.customerDisplayName ? event.customerDisplayName.slice(0, 200) : null,
          },
        });

        // 3. Find or create the conversation for this identity on this account.
        const conversation = await tx.communicationConversation.upsert({
          where: { accountId_identityId: { accountId: account.id, identityId: identity.id } },
          update: {},
          create: { accountId: account.id, identityId: identity.id },
        });

        // 4. "ordercode:" parsing applies ONLY to outgoing Page-originated echoes.
        const orderReference = event.direction === 'OUTBOUND' ? parseOrderReference(event.text) : null;

        /*
         * 4b. Native reply reference (message.reply_to.mid / WhatsApp
         * context.id): resolve the quoted original INSIDE this conversation
         * and snapshot its sender/preview server-side, so the quote renders
         * even if the original row later disappears. The FK is nullable and
         * SetNull on delete — snapshot columns carry the rendering alone.
         */
        let replySnapshot: {
          replyToMessageId: string | null;
          replyToExternalId: string;
          replyToSenderName: string;
          replyToPreviewText: string;
          replyToMessageType: string;
        } | null = null;
        if (event.replyToExternalMessageId) {
          const original = await tx.communicationMessage.findFirst({
            where: { conversationId: conversation.id, externalMessageId: event.replyToExternalMessageId },
            select: {
              id: true,
              direction: true,
              sentByName: true,
              text: true,
              messageType: true,
              attachments: { select: { type: true, filename: true }, take: 1 },
            },
          });
          replySnapshot = original
            ? {
                replyToMessageId: original.id,
                replyToExternalId: event.replyToExternalMessageId,
                replyToSenderName: replySenderLabel({
                  direction: original.direction,
                  sentByName: original.sentByName,
                  customerDisplayName: original.direction === 'INBOUND' ? (identity.displayName ?? event.customerDisplayName) : null,
                }),
                replyToPreviewText: replyPreviewText(original),
                replyToMessageType: original.messageType.slice(0, 30),
              }
            : {
                // Original not stored (e.g. it predates the connection) — keep
                // the bare external reference with a neutral quote.
                replyToMessageId: null,
                replyToExternalId: event.replyToExternalMessageId,
                replyToSenderName: event.direction === 'OUTBOUND' ? 'Page' : 'Customer',
                replyToPreviewText: 'Message',
                replyToMessageType: 'text',
              };
        }

        /*
         * 5a. Reconcile outgoing echoes with composer sends. A message this app
         * sent through the Send API is stored first with a provisional id
         * ("pending:<requestId>") and status PENDING/SENDING — its echo
         * (Messenger/Instagram) may arrive BEFORE or AFTER the send API
         * response. Instead of creating a duplicate, the echo is merged into
         * the OLDEST matching provisional row (FIFO, so identical concurrent
         * texts attribute correctly): the real external id replaces the
         * provisional one and the status becomes SENT. Sender attribution and
         * the client request id stay on the row. An "ordercode:" echo reconciled
         * this way still runs order matching — reconciliation never bypasses it.
         */
        if (event.direction === 'OUTBOUND' && event.text) {
          const pending = await tx.communicationMessage.findFirst({
            where: pendingEchoWhere(conversation.id, event.text),
            orderBy: { createdAt: 'asc' },
          });
          if (pending) {
            await tx.communicationMessage.update({
              where: { id: pending.id },
              data: {
                externalMessageId: event.externalMessageId,
                status: upgradeStatus(pending.status, 'SENT'),
                sentAt: event.sentAt,
                ...(orderReference ? { orderReference: orderReference.orderCode, isSystemReference: true } : {}),
                // Preserve/attach the native reply quote when the composer
                // row does not already carry one.
                ...(replySnapshot && !pending.replyToExternalId ? replySnapshot : {}),
              },
            });
            await applyPendingStatusesForMessage(tx, { accountId: account.id, externalMessageId: event.externalMessageId, messageId: pending.id });
            await touchConversation(tx, conversation, event);
            let orderMatched = false;
            if (orderReference) {
              orderMatched = await applyOrderReference(tx, {
                orderCode: orderReference.orderCode,
                accountStoreId: account.storeId,
                identityId: identity.id,
                identityCustomerId: identity.customerId,
                conversationId: conversation.id,
                messageId: pending.id,
              });
            }
            return { outcome: 'RECONCILED' as const, orderMatched };
          }
        }

        // 5b. Duplicate? Repair side effects instead of returning empty-handed:
        // a previous attempt may have stored the message but failed before
        // updating the conversation preview or applying the order link.
        const existing = await tx.communicationMessage.findFirst({
          where: { conversationId: conversation.id, externalMessageId: event.externalMessageId },
          select: { id: true, orderId: true, orderReference: true },
        });
        if (existing) {
          await repairMessageSideEffects(tx, { event, accountStoreId: account.storeId, identity, conversation, message: existing, orderReference });
          return { outcome: 'DUPLICATE' as const, orderMatched: false };
        }

        /*
         * First-message candidacy for the one-time Messenger profile-name
         * lookup: only when this conversation stored NO message before this
         * inbound one. Decided inside the transaction (race-free); the atomic
         * claim + Graph call happen post-commit in the profile command.
         */
        if (event.direction === 'INBOUND' && event.platform === 'MESSENGER') {
          const priorCount = await tx.communicationMessage.count({ where: { conversationId: conversation.id } });
          if (priorCount === 0) profileCandidateIdentityId = identity.id;
        }

        // 5c. Insert the message + attachment metadata atomically.
        const created = await tx.communicationMessage.create({
          data: {
            conversationId: conversation.id,
            externalMessageId: event.externalMessageId,
            direction: event.direction,
            // INBOUND messages are RECEIVED; an outbound echo (sent from Meta
            // Business Suite, or a composer send whose echo won the race) is SENT.
            status: event.direction === 'INBOUND' ? 'RECEIVED' : 'SENT',
            senderExternalId: event.senderExternalId,
            recipientExternalId: event.recipientExternalId,
            messageType: event.messageType.slice(0, 30),
            text: event.text,
            sentAt: event.sentAt,
            orderReference: orderReference?.orderCode ?? null,
            isSystemReference: orderReference !== null,
            ...(replySnapshot ?? {}),
            attachments: {
              create: event.attachments.map((attachment) => ({
                externalAttachmentId: attachment.externalAttachmentId,
                type: attachment.type,
                url: attachment.url,
                mimeType: attachment.mimeType,
                filename: attachment.filename,
                sizeBytes: attachment.sizeBytes,
                metadata: (attachment.metadata ?? undefined) as Prisma.InputJsonValue | undefined,
              })),
            },
          },
          select: { id: true },
        });

        storedMessageId = created.id;

        // 6. Conversation preview/timestamp + messaging-window anchor.
        await touchConversation(tx, conversation, event);

        // 7. Order matching through the "ordercode:" convention.
        let orderMatched = false;
        if (orderReference) {
          orderMatched = await applyOrderReference(tx, {
            orderCode: orderReference.orderCode,
            accountStoreId: account.storeId,
            identityId: identity.id,
            identityCustomerId: identity.customerId,
            conversationId: conversation.id,
            messageId: created.id,
          });
        }
        return { outcome: 'STORED' as const, orderMatched };
      },
      { timeout: 15_000 },
    );
    // Attachment binaries are downloaded AFTER the metadata transaction
    // commits (network I/O never runs inside it). Best-effort: the protected
    // media endpoint lazily hydrates anything still missing on first view,
    // and platform media references stay resolvable for days.
    if (outcome.outcome === 'STORED' && storedMessageId && event.attachments.length > 0) {
      void hydrateAttachmentsForMessage(storedMessageId).catch(() => undefined);
    }
    // One-time Messenger profile-name lookup after the first inbound message
    // committed (best-effort): claimed atomically in the command, so duplicate
    // deliveries and concurrent first messages still fetch at most once, and
    // a Meta refusal never affects the already-stored message.
    if (outcome.outcome === 'STORED' && profileCandidateIdentityId) {
      void maybeFetchMessengerProfileAfterFirstMessage(profileCandidateIdentityId, { graphClient: options.graphClient }).catch(() => undefined);
    }
    return outcome;
  } catch (error) {
    if (isUniqueViolation(error)) {
      // A concurrent delivery committed first and our transaction rolled back.
      // Repair against the winner's rows so no side effect is lost.
      return repairAfterRace(event, account.id, account.storeId);
    }
    throw error;
  }
}

/**
 * Race loser path: the same event was stored by a concurrent delivery. Finds
 * the winner's rows and repairs side effects in a fresh transaction; also
 * drops the provisional composer row when the echo it collided with is this
 * same logical message (the real row supersedes it).
 */
async function repairAfterRace(
  event: NormalizedMessageEvent,
  accountId: string,
  accountStoreId: string,
): Promise<{ outcome: ProcessEventOutcome; orderMatched: boolean }> {
  const identity = await prisma.communicationIdentity.findUnique({
    where: { accountId_externalUserId: { accountId, externalUserId: event.customerExternalId } },
  });
  if (!identity) return { outcome: 'DUPLICATE', orderMatched: false };
  const conversation = await prisma.communicationConversation.findUnique({
    where: { accountId_identityId: { accountId, identityId: identity.id } },
  });
  if (!conversation) return { outcome: 'DUPLICATE', orderMatched: false };
  const existing = await prisma.communicationMessage.findFirst({
    where: { conversationId: conversation.id, externalMessageId: event.externalMessageId },
    select: { id: true, orderId: true, orderReference: true },
  });
  if (!existing) return { outcome: 'DUPLICATE', orderMatched: false };

  const orderReference = event.direction === 'OUTBOUND' ? parseOrderReference(event.text) : null;
  await prisma.$transaction(
    async (tx) => {
      await repairMessageSideEffects(tx, { event, accountStoreId, identity, conversation, message: existing, orderReference });
      if (event.direction === 'OUTBOUND' && event.text) {
        const provisional = await tx.communicationMessage.findFirst({
          where: pendingEchoWhere(conversation.id, event.text),
          orderBy: { createdAt: 'asc' },
          select: { id: true },
        });
        if (provisional) await tx.communicationMessage.delete({ where: { id: provisional.id } });
      }
    },
    { timeout: 15_000 },
  );
  return { outcome: 'DUPLICATE', orderMatched: false };
}

/**
 * Resolves an "ordercode:" reference against the connected account's store.
 * The rules are deliberately strict:
 *
 *  - the token is the HUMAN-READABLE order code (`Order.code`, e.g.
 *    `ORD-000123`) exactly as displayed in BMS — never the internal database
 *    `Order.id` (a database id supplied as the token simply matches no code),
 *    and never Meta's message id;
 *  - the order must exist in the SAME STORE as the connected Meta account —
 *    a foreign store's order is never matched, and the lookup cannot reveal
 *    whether the code exists in another store. Matching follows the order
 *    code conventions used elsewhere (trimmed, case-insensitive exact
 *    match — never partial/contains);
 *  - if the code is ambiguous within the connected store (zero or several
 *    rows), matching fails safely instead of picking an arbitrary order;
 *  - when the order has a customer, the identity is linked to that customer —
 *    unless the identity is ALREADY linked to a different customer, in which
 *    case the conflict is recorded on the identity and the existing link is
 *    left unchanged;
 *  - the message/conversation are associated with the order's internal id in
 *    every valid case (the database ID stays the internal relational key);
 *  - the reference message itself stays stored (traceability) even when
 *    matching fails — it is already flagged as a system reference.
 *
 * Idempotent: when the message already carries this order's id, nothing is
 * touched again (no duplicate identity links or conflict records), so echo
 * reconciliation, duplicate repair, and the in-app composer can all apply
 * the match in any order. Shared by the webhook workflow and the composer
 * send path (`send-message.ts`) — one resolution implementation, never a
 * second lookup.
 */
export async function applyOrderReference(
  tx: Tx,
  params: {
    orderCode: string;
    accountStoreId: string;
    identityId: string;
    identityCustomerId: string | null;
    conversationId: string;
    messageId: string;
  },
): Promise<boolean> {
  const candidates = await tx.order.findMany({
    where: {
      storeId: params.accountStoreId,
      code: { equals: params.orderCode.trim(), mode: 'insensitive' },
    },
    select: { id: true, customerId: true },
    take: 2,
  });
  // Nonexistent in this store, foreign-store only, or ambiguous: no match.
  if (candidates.length !== 1) return false;
  const order = candidates[0]!;

  // Already applied (e.g. the composer matched before the echo arrived, or
  // a duplicate delivery is being repaired): report the match, change nothing.
  const current = await tx.communicationMessage.findUnique({
    where: { id: params.messageId },
    select: { orderId: true },
  });
  if (current?.orderId) return current.orderId === order.id;

  if (order.customerId) {
    if (params.identityCustomerId === null) {
      await tx.communicationIdentity.update({
        where: { id: params.identityId },
        data: { customerId: order.customerId },
      });
    } else if (params.identityCustomerId !== order.customerId) {
      // Already linked to a different customer: record the conflict safely,
      // keep the existing link untouched.
      const identity = await tx.communicationIdentity.findUnique({
        where: { id: params.identityId },
        select: { metadata: true },
      });
      const metadata = (identity?.metadata && typeof identity.metadata === 'object' ? identity.metadata : {}) as Record<string, unknown>;
      const conflicts = Array.isArray(metadata.linkConflicts) ? (metadata.linkConflicts as unknown[]) : [];
      conflicts.push({
        at: new Date().toISOString(),
        orderId: order.id,
        existingCustomerId: params.identityCustomerId,
        requestedCustomerId: order.customerId,
        reason: 'Identity already linked to a different customer; link left unchanged.',
      });
      await tx.communicationIdentity.update({
        where: { id: params.identityId },
        data: { metadata: { ...metadata, linkConflicts: conflicts.slice(-20) } as Prisma.InputJsonValue },
      });
    }
  }

  await tx.communicationMessage.update({ where: { id: params.messageId }, data: { orderId: order.id } });
  const conversation = await tx.communicationConversation.findUnique({ where: { id: params.conversationId }, select: { orderId: true } });
  if (!conversation?.orderId) {
    await tx.communicationConversation.update({ where: { id: params.conversationId }, data: { orderId: order.id } });
  }
  return true;
}

/**
 * Records that Meta successfully verified the webhook callback (the GET
 * handshake), so the settings page can show webhook verification status
 * honestly. Kept in the existing app-setting store — no new table.
 */
export const META_WEBHOOK_VERIFIED_SETTING_KEY = 'meta.messaging.webhook.verifiedAt';

export async function recordWebhookVerification(): Promise<void> {
  const now = new Date().toISOString();
  await prisma.appSetting.upsert({
    where: { key: META_WEBHOOK_VERIFIED_SETTING_KEY },
    update: { value: { verifiedAt: now } },
    create: { key: META_WEBHOOK_VERIFIED_SETTING_KEY, value: { verifiedAt: now } },
  });
}

/**
 * Structured, SECRET-FREE diagnostics for the most recent webhook POST
 * delivery attempt, shown on the Meta settings page. A GET handshake success
 * (recorded above) proves only that Meta can verify the callback — it never
 * proves POST delivery. This record answers, per attempt: did Meta send
 * anything? did the signature pass (a wrong META_APP_SECRET shows here as
 * repeated signature failures)? did the payload's account resolve to a
 * connected account (WhatsApp phone number id / Page id)? how much was
 * stored vs ignored? and did persistence succeed?
 *
 * Message CONTENTS, access tokens and secrets are never recorded here —
 * counts, ids of the account-object type, and timestamps only.
 */
export type WebhookDeliveryDiagnostics = {
  /** ISO timestamp of the attempt (server receipt time). */
  at: string;
  /** Meta `object` value ("page" | "instagram" | "whatsapp_business_account"), when the payload was authenticated and parsed. */
  object: string | null;
  /** Which stage the attempt reached: signature check, JSON parse, or full processing. */
  stage: 'signature' | 'parse' | 'processing';
  /** Whether X-Hub-Signature-256 verified against META_APP_SECRET. */
  signatureValid: boolean;
  /** WhatsApp/Page account resolution: false when events referenced no connected account. Null when not applicable (signature/parse stage). */
  phoneNumberMatched: boolean | null;
  /** Inbound+persisted message events in the batch. */
  incoming: number;
  /** Delivery/read/failed status events in the batch. */
  statuses: number;
  /** Events Meta sent that this pipeline intentionally ignores. */
  ignored: number;
  stored: number;
  duplicates: number;
  /** Events whose account (Page/IG/phone number id) is not connected here. */
  unknownAccounts: number;
  statusUpdates: number;
  /** 'ok' when processing persisted; 'failed' when a database error made the endpoint return 5xx for Meta retry. */
  persistence: 'ok' | 'failed' | 'not-attempted';
  /** Safe, truncated failure note (no payloads, no credentials). */
  error: string | null;
};

export const META_WEBHOOK_DELIVERY_SETTING_KEY = 'meta.messaging.webhook.lastDelivery';

/**
 * True when every (platform, account) pair referenced by a batch resolves to
 * a connected account row — for WhatsApp this is the "did the payload's
 * phone_number_id match a connected number" diagnostic. An empty batch
 * trivially matches. Used only for settings diagnostics; processing itself
 * resolves accounts per event as before.
 */
export async function webhookAccountMatch(
  events: NormalizedMessageEvent[],
  statusEvents: NormalizedStatusEvent[],
): Promise<boolean> {
  const pairs = new Set<string>();
  for (const event of events) pairs.add(`${event.platform}:${event.accountExternalId}`);
  for (const event of statusEvents) pairs.add(`${event.platform}:${event.accountExternalId}`);
  if (pairs.size === 0) return true;
  const ids = [...new Set([...events.map((e) => e.accountExternalId), ...statusEvents.map((e) => e.accountExternalId)])];
  const rows = await prisma.communicationAccount.findMany({
    where: { externalAccountId: { in: ids } },
    select: { platform: true, externalAccountId: true },
  });
  const known = new Set(rows.map((row) => `${row.platform}:${row.externalAccountId}`));
  return [...pairs].every((pair) => known.has(pair));
}

/** Persists the latest POST diagnostics (best-effort bookkeeping; never blocks the webhook response). */
export async function recordWebhookDelivery(diagnostics: WebhookDeliveryDiagnostics): Promise<void> {
  await prisma.appSetting.upsert({
    where: { key: META_WEBHOOK_DELIVERY_SETTING_KEY },
    update: { value: diagnostics },
    create: { key: META_WEBHOOK_DELIVERY_SETTING_KEY, value: diagnostics },
  });
}
