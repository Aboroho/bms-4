import 'server-only';

import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { parseOrderReference } from '../../domain/order-reference';
import type { NormalizedMessageEvent } from '../../domain/webhook-normalize';

/**
 * Persistence pipeline for normalized Meta messaging webhook events.
 *
 * This is a SYSTEM operation — the webhook is authenticated by its signature,
 * not by a staff session — so no user permission checks appear here. The store
 * of every record comes exclusively from the connected account resolved by the
 * Page/Instagram account ID in the payload; an arbitrary store ID supplied by
 * a webhook payload is never trusted.
 *
 * The pipeline per message: resolve account → find-or-create identity →
 * find-or-create conversation → insert message + attachment metadata →
 * deduplicate on the external message ID → run "orderid:" order matching for
 * outgoing echoes. Duplicate webhook deliveries are safe (unique constraint on
 * conversation + external message id); the whole request is small direct
 * database writes — no queue, no background worker.
 */

export type ProcessEventsSummary = {
  stored: number;
  duplicates: number;
  /** Events for accounts this deployment does not know — ignored safely. */
  unknownAccounts: number;
  orderMatches: number;
  ignored: number;
};

export type ProcessEventOutcome = 'STORED' | 'DUPLICATE' | 'UNKNOWN_ACCOUNT' | 'IGNORED';

const PREVIEW_LENGTH = 300;

function previewOf(event: NormalizedMessageEvent): string {
  const text = event.text?.replace(/\s+/g, ' ').trim();
  if (text) return text.slice(0, PREVIEW_LENGTH);
  if (event.attachments.length > 0) return `[${event.attachments[0]!.type} attachment]`;
  return '';
}

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

/** Processes a batch of normalized events; returns a per-batch summary. */
export async function processMetaWebhookEvents(events: NormalizedMessageEvent[]): Promise<ProcessEventsSummary> {
  const summary: ProcessEventsSummary = { stored: 0, duplicates: 0, unknownAccounts: 0, orderMatches: 0, ignored: 0 };
  for (const event of events) {
    const outcome = await processSingleEvent(event);
    if (outcome.outcome === 'STORED') {
      summary.stored += 1;
      if (outcome.orderMatched) summary.orderMatches += 1;
    } else if (outcome.outcome === 'DUPLICATE') summary.duplicates += 1;
    else if (outcome.outcome === 'UNKNOWN_ACCOUNT') summary.unknownAccounts += 1;
    else summary.ignored += 1;
  }
  return summary;
}

/** Processes one normalized message event. Exposed for integration tests. */
export async function processSingleEvent(
  event: NormalizedMessageEvent,
): Promise<{ outcome: ProcessEventOutcome; orderMatched: boolean }> {
  // 1. Resolve the connected account from the payload's Page/account ID.
  const account = await prisma.communicationAccount.findUnique({
    where: { platform_externalAccountId: { platform: event.platform, externalAccountId: event.accountExternalId } },
  });
  if (!account || account.connectionStatus === 'DISCONNECTED') {
    return { outcome: 'UNKNOWN_ACCOUNT', orderMatched: false };
  }

  // 2. Find or create the customer-side identity, matched strictly by
  //    (accountId, externalUserId) — never by display name or username.
  const identity = await prisma.communicationIdentity.upsert({
    where: { accountId_externalUserId: { accountId: account.id, externalUserId: event.customerExternalId } },
    update: {},
    create: { accountId: account.id, externalUserId: event.customerExternalId },
  });

  // 3. Find or create the conversation for this identity on this account.
  const conversation = await prisma.communicationConversation.upsert({
    where: { accountId_identityId: { accountId: account.id, identityId: identity.id } },
    update: {},
    create: { accountId: account.id, identityId: identity.id },
  });

  // 4. "orderid:" parsing applies ONLY to outgoing Page-originated echoes.
  const orderReference = event.direction === 'OUTBOUND' ? parseOrderReference(event.text) : null;

  // 5. Insert the message, deduplicating on (conversationId, externalMessageId).
  let messageId: string;
  try {
    const created = await prisma.communicationMessage.create({
      data: {
        conversationId: conversation.id,
        externalMessageId: event.externalMessageId,
        direction: event.direction,
        senderExternalId: event.senderExternalId,
        recipientExternalId: event.recipientExternalId,
        messageType: event.messageType.slice(0, 30),
        text: event.text,
        sentAt: event.sentAt,
        orderReference: orderReference?.orderId ?? null,
        isSystemReference: orderReference !== null,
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
    messageId = created.id;
  } catch (error) {
    if (isUniqueViolation(error)) return { outcome: 'DUPLICATE', orderMatched: false };
    throw error;
  }

  // 6. Update the conversation's denormalized preview/timestamp.
  const isNewer = !conversation.lastMessageAt || event.sentAt >= conversation.lastMessageAt;
  await prisma.communicationConversation.update({
    where: { id: conversation.id },
    data: isNewer
      ? { lastMessageAt: event.sentAt, lastMessagePreview: previewOf(event) }
      : {},
  });

  // 7. Order matching through the "orderid:" convention.
  let orderMatched = false;
  if (orderReference) {
    orderMatched = await applyOrderReference({
      orderId: orderReference.orderId,
      accountStoreId: account.storeId,
      identityId: identity.id,
      identityCustomerId: identity.customerId,
      conversationId: conversation.id,
      messageId,
    });
  }
  return { outcome: 'STORED', orderMatched };
}

/**
 * Resolves an "orderid:" reference. The rules are deliberately strict:
 *
 *  - the token is the actual BMS order ID (never Meta's message id, never a
 *    guessed order code);
 *  - the order must exist and belong to the SAME STORE as the connected Meta
 *    account — a foreign store's order is never matched;
 *  - when the order has a customer, the identity is linked to that customer —
 *    unless the identity is ALREADY linked to a different customer, in which
 *    case the conflict is recorded on the identity and the existing link is
 *    left unchanged;
 *  - the message/conversation are associated with the order in every valid case;
 *  - the reference message itself stays stored (traceability) even when
 *    matching fails — it is already flagged as a system reference.
 */
async function applyOrderReference(params: {
  orderId: string;
  accountStoreId: string;
  identityId: string;
  identityCustomerId: string | null;
  conversationId: string;
  messageId: string;
}): Promise<boolean> {
  const order = await prisma.order.findUnique({
    where: { id: params.orderId },
    select: { id: true, storeId: true, customerId: true },
  });
  // Nonexistent order, or an order of another store: no forced match.
  if (!order || order.storeId !== params.accountStoreId) return false;

  if (order.customerId) {
    if (params.identityCustomerId === null) {
      await prisma.communicationIdentity.update({
        where: { id: params.identityId },
        data: { customerId: order.customerId },
      });
    } else if (params.identityCustomerId !== order.customerId) {
      // Already linked to a different customer: record the conflict safely,
      // keep the existing link untouched.
      const identity = await prisma.communicationIdentity.findUnique({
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
      await prisma.communicationIdentity.update({
        where: { id: params.identityId },
        data: { metadata: { ...metadata, linkConflicts: conflicts.slice(-20) } as Prisma.InputJsonValue },
      });
    }
  }

  await prisma.communicationMessage.update({ where: { id: params.messageId }, data: { orderId: order.id } });
  const conversation = await prisma.communicationConversation.findUnique({ where: { id: params.conversationId }, select: { orderId: true } });
  if (!conversation?.orderId) {
    await prisma.communicationConversation.update({ where: { id: params.conversationId }, data: { orderId: order.id } });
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
