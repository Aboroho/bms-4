'use server';

import { cookies } from 'next/headers';
import { revalidatePath } from 'next/cache';

import { storeAction } from '@/lib/action-guard';
import { ConflictError, ForbiddenError, ValidationError, toActionResult, ok, type ActionResult } from '@/lib/errors';
import { getPermittedUser } from '@/lib/auth/session';
import { prisma } from '@/lib/db';
import { hasStoreAccess, requireActiveStorePermission, requirePermission, requireResourceStorePermission } from '@/lib/auth/authorize';
import {
  connectMetaAccountsSchema,
  connectWhatsAppSchema,
  conversationIdSchema,
  linkIdentitySchema,
  metaAccountIdSchema,
  retryMessageSchema,
  sendMessageSchema,
  syncConversationSchema,
  unlinkIdentitySchema,
  updateMetaAccountSchema,
} from '../schemas';
import {
  connectMetaAccounts,
  disconnectMetaAccount,
  retryMetaWebhookSubscription,
  testMetaAccountConnection,
  updateMetaAccountSettings,
  type ConnectAccountSelection,
} from '../application/commands/meta-accounts';
import { linkCommunicationIdentity, unlinkCommunicationIdentity } from '../application/commands/meta-identities';
import { createMetaGraphClient } from '../infrastructure/meta-graph';
import { metaAppConfig } from '../infrastructure/meta-config';
import { META_OAUTH_PENDING_COOKIE, openPendingConnection } from '../infrastructure/meta-oauth-state';
import { retryFailedMessage, sendConversationMessage, type RetryMessageResult } from '../application/commands/send-message';
import { orderCommunicationHistory, type CommunicationHistoryView } from '../application/queries/communication-history';
import { markConversationRead } from '../application/commands/conversation-read';
import { syncConversationHistory, type SyncConversationResult } from '../application/commands/sync-conversation';
import { connectWhatsAppAccount } from '../application/commands/whatsapp-account';

/**
 * Server actions for the Meta messaging settings page and the identity
 * link/unlink controls.
 *
 * Settings actions are guarded by `storeAction` with `meta.settings.manage`
 * against the store resolved from the parsed input or the active store; the
 * commands then re-check the permission in the ACCOUNT'S own store, resolved
 * server-side. Identity actions run through `requireResourceStorePermission`
 * inside the command, because an identity's store is only known after the
 * record is loaded. Hiding buttons in the UI is never the enforcement.
 */

export const disconnectMetaAccountAction = storeAction(
  {
    permissions: ['meta.settings.manage'],
    schema: metaAccountIdSchema,
    module: 'communications',
    action: 'META_ACCOUNT_DISCONNECT',
    entityType: 'CommunicationAccount',
  },
  async ({ input, user }) => {
    await disconnectMetaAccount(user, input.accountId);
    revalidatePath('/settings/meta');
    return undefined;
  },
);

export const updateMetaAccountAction = storeAction(
  {
    permissions: ['meta.settings.manage'],
    schema: updateMetaAccountSchema,
    module: 'communications',
    action: 'META_ACCOUNT_UPDATE',
    entityType: 'CommunicationAccount',
  },
  async ({ input, user }) => {
    await updateMetaAccountSettings(user, { accountId: input.accountId, metaBusinessId: input.metaBusinessId ?? null });
    revalidatePath('/settings/meta');
    return undefined;
  },
);

export const testMetaAccountAction = storeAction(
  {
    permissions: ['meta.settings.manage'],
    schema: metaAccountIdSchema,
    module: 'communications',
    action: 'META_ACCOUNT_TEST',
    entityType: 'CommunicationAccount',
  },
  async ({ input, user }) => {
    const result = await testMetaAccountConnection(user, input.accountId);
    revalidatePath('/settings/meta');
    return result;
  },
);

/**
 * Retries ONLY the webhook subscription setup for an account (subscribe +
 * read-back verify). Credential health is never touched by this action.
 */
export const retryMetaWebhookSubscriptionAction = storeAction(
  {
    permissions: ['meta.settings.manage'],
    schema: metaAccountIdSchema,
    module: 'communications',
    action: 'META_WEBHOOK_SUBSCRIPTION_RETRY',
    entityType: 'CommunicationAccount',
  },
  async ({ input, user }) => {
    const result = await retryMetaWebhookSubscription(user, input.accountId);
    revalidatePath('/settings/meta');
    return result;
  },
);

/**
 * Connects the Pages/accounts the user selected after a successful OAuth
 * round-trip. The candidate tokens come from the encrypted, httpOnly pending
 * cookie set by the OAuth callback — never from client-supplied values.
 */
export const connectSelectedMetaAccountsAction = storeAction(
  {
    permissions: ['meta.settings.manage'],
    schema: connectMetaAccountsSchema,
    module: 'communications',
    action: 'META_ACCOUNTS_CONNECT',
    entityType: 'CommunicationAccount',
  },
  async ({ input, user, storeId }) => {
    const resolvedStoreId = storeId ?? '';
    const cookieStore = await cookies();
    const pending = openPendingConnection(cookieStore.get(META_OAUTH_PENDING_COOKIE)?.value);
    if (!pending || pending.storeId !== resolvedStoreId || pending.userId !== user.id) {
      throw new ValidationError('The Meta connection session has expired. Start the connection again.');
    }
    const config = metaAppConfig();
    if (!config.appId || !config.appSecret) throw new ValidationError('The Meta app is not configured on this deployment.');
    const graph = createMetaGraphClient(config.graphApiVersion);
    // Re-fetch the candidate Pages with the pending user token so the Page
    // access tokens never travel through the browser.
    const { candidates } = await graph.fetchPageCandidates(pending.userAccessToken);
    const selected = new Set(input.pageIds);
    const selections: ConnectAccountSelection[] = [];
    for (const candidate of candidates) {
      const wantsMessenger = selected.has(candidate.pageId);
      const wantsInstagram = candidate.instagramAccountId ? selected.has(candidate.instagramAccountId) : false;
      if (wantsMessenger) {
        selections.push({
          platform: 'MESSENGER',
          externalAccountId: candidate.pageId,
          displayName: candidate.name,
          facebookPageId: candidate.pageId,
          instagramAccountId: candidate.instagramAccountId,
          accessToken: candidate.accessToken,
        });
      }
      if (wantsInstagram && candidate.instagramAccountId) {
        selections.push({
          platform: 'INSTAGRAM',
          externalAccountId: candidate.instagramAccountId,
          displayName: candidate.instagramUsername ? `@${candidate.instagramUsername}` : `${candidate.name} (Instagram)`,
          // Instagram messaging is reached through its linked Facebook Page.
          facebookPageId: candidate.pageId,
          instagramAccountId: candidate.instagramAccountId,
          // The Page access token is the correct token for messaging on the
          // linked Page and its Instagram account — user and Page tokens are
          // never treated as interchangeable.
          accessToken: candidate.accessToken,
        });
      }
    }
    if (selections.length === 0) throw new ValidationError('None of the selected accounts were returned by Meta. Start the connection again.');
    const result = await connectMetaAccounts(user, resolvedStoreId, selections, { graphClient: graph });
    cookieStore.delete(META_OAUTH_PENDING_COOKIE);
    revalidatePath('/settings/meta');
    return result;
  },
);

/**
 * Identity linking/unlinking. These cannot use `storeAction` because the
 * identity's store is only known once the record is loaded — the command
 * enforces `communications.identity.manage` against that store server-side.
 */
export async function linkCommunicationIdentityAction(rawInput: unknown): Promise<ActionResult<undefined>> {
  try {
    const user = await getPermittedUser();
    const parsed = linkIdentitySchema.safeParse(rawInput);
    // Permission is enforced inside the command against the identity's own
    // store (resolved server-side from the record).
    if (!parsed.success) throw new ValidationError('Please choose an identity and a customer.');
    await linkCommunicationIdentity(user, parsed.data);
    revalidatePath('/customers');
    revalidatePath(`/customers/${parsed.data.customerId}`);
    return ok(undefined);
  } catch (error) {
    return toActionResult(error);
  }
}

export async function unlinkCommunicationIdentityAction(rawInput: unknown): Promise<ActionResult<undefined>> {
  try {
    const user = await getPermittedUser();
    const parsed = unlinkIdentitySchema.safeParse(rawInput);
    if (!parsed.success) throw new ValidationError('Please choose an identity.');
    await unlinkCommunicationIdentity(user, parsed.data.identityId);
    revalidatePath('/customers');
    return ok(undefined);
  } catch (error) {
    return toActionResult(error);
  }
}

/**
 * Loads the connectable Page candidates for the pending OAuth session, so the
 * settings page can render the selection step. Returns display data only —
 * Page access tokens stay on the server inside the encrypted cookie flow.
 */
export type PendingCandidate = {
  id: string;
  name: string;
  instagramAccountId: string | null;
  instagramUsername: string | null;
};

export async function loadPendingMetaCandidates(storeId: string): Promise<PendingCandidate[] | null> {
  const user = await getPermittedUser();
  try {
    requireActiveStorePermission(user, 'meta.settings.manage');
    requireResourceStorePermission(user, storeId, 'meta.settings.manage');
  } catch (error) {
    if (error instanceof ForbiddenError) return null;
    throw error;
  }
  const cookieStore = await cookies();
  const pending = openPendingConnection(cookieStore.get(META_OAUTH_PENDING_COOKIE)?.value);
  if (!pending || pending.storeId !== storeId || pending.userId !== user.id) return null;
  const config = metaAppConfig();
  if (!config.appId || !config.appSecret) return null;
  try {
    const graph = createMetaGraphClient(config.graphApiVersion);
    const { candidates } = await graph.fetchPageCandidates(pending.userAccessToken);
    return candidates.map((candidate) => ({
      id: candidate.pageId,
      name: candidate.name,
      instagramAccountId: candidate.instagramAccountId,
      instagramUsername: candidate.instagramUsername,
    }));
  } catch (error) {
    if (error instanceof ConflictError) return null;
    return null;
  }
}


/**
 * In-app chat actions. Conversation actions cannot use `storeAction` because
 * the conversation's store is only known after the record is loaded — every
 * command re-checks permissions against that store server-side, and the client
 * never supplies a store id.
 */

export async function sendConversationMessageAction(
  rawInput: unknown,
): Promise<ActionResult<{ id: string; status: string; failureMessage: string | null; failureCode: string | null; externalMessageId: string | null; duplicate: boolean }>> {
  try {
    const user = await getPermittedUser();
    const parsed = sendMessageSchema.safeParse(rawInput);
    if (!parsed.success) throw new ValidationError('Type a message before sending.');
    const result = await sendConversationMessage(user, {
      conversationId: parsed.data.conversationId,
      requestId: parsed.data.requestId,
      text: parsed.data.text ?? null,
      template: parsed.data.template ?? null,
    });
    return ok({ ...result.message, duplicate: result.duplicate });
  } catch (error) {
    return toActionResult(error);
  }
}

/**
 * Retries a failed composer send. Permission (`communications.send` in the
 * conversation's store) is enforced inside the command against the store
 * resolved from the message's own conversation — never from client input.
 * Returns `needsConfirmation` for ambiguous outcomes that reconciled to no
 * echo; the UI then asks staff to confirm before any resend.
 */
export async function retryConversationMessageAction(
  rawInput: unknown,
): Promise<ActionResult<RetryMessageResult>> {
  try {
    const user = await getPermittedUser();
    const parsed = retryMessageSchema.safeParse(rawInput);
    if (!parsed.success) throw new ValidationError('A failed message is required to retry.');
    const result = await retryFailedMessage(user, parsed.data.messageId, { confirmAmbiguous: parsed.data.confirmAmbiguous ?? false });
    return ok(result);
  } catch (error) {
    return toActionResult(error);
  }
}

export async function markConversationReadAction(rawInput: unknown): Promise<ActionResult<undefined>> {
  try {
    const user = await getPermittedUser();
    const parsed = conversationIdSchema.safeParse(rawInput);
    if (!parsed.success) throw new ValidationError('A conversation is required.');
    await markConversationRead(user, parsed.data.conversationId);
    return ok(undefined);
  } catch (error) {
    return toActionResult(error);
  }
}

export async function syncConversationHistoryAction(
  rawInput: unknown,
): Promise<ActionResult<SyncConversationResult>> {
  try {
    const user = await getPermittedUser();
    const parsed = syncConversationSchema.safeParse(rawInput);
    if (!parsed.success) throw new ValidationError('A conversation is required.');
    const result = await syncConversationHistory(user, parsed.data.conversationId, { older: parsed.data.older ?? false });
    return ok(result);
  } catch (error) {
    return toActionResult(error);
  }
}

/** Connects a WhatsApp Cloud API number to the ACTIVE store (settings page). */
export const connectWhatsAppAccountAction = storeAction(
  {
    permissions: ['meta.settings.manage'],
    schema: connectWhatsAppSchema,
    module: 'communications',
    action: 'WHATSAPP_ACCOUNT_CONNECT',
    entityType: 'CommunicationAccount',
  },
  async ({ input, user, storeId }) => {
    if (!storeId) throw new ValidationError('Choose an active store before connecting a WhatsApp number.');
    const result = await connectWhatsAppAccount(user, storeId, input);
    revalidatePath('/settings/meta');
    return result;
  },
);

/**
 * Communication history for one order, loaded when the order page's
 * Communication tab is OPENED rather than during the initial page render.
 *
 * Authorization mirrors the order page exactly and is re-checked here, never
 * trusted from the client: the caller must hold `orders.view` (the same gate
 * `loadOrderDetailPage` applies) and have access to the order's own store,
 * which is resolved from the database by order id — a client-supplied store
 * id is never accepted. The history itself is then scoped by
 * `communications.history.view` per store inside `orderCommunicationHistory`,
 * so a viewer without that permission in any of the order's stores receives an
 * empty conversation list, exactly as the eager page load returned.
 */
export async function orderCommunicationHistoryAction(
  orderId: unknown,
): Promise<ActionResult<CommunicationHistoryView>> {
  try {
    const user = await requirePermission('orders.view');
    if (typeof orderId !== 'string' || orderId.length === 0 || orderId.length > 64) {
      throw new ValidationError('An order is required.');
    }
    const order = await prisma.order.findUnique({ where: { id: orderId }, select: { storeId: true } });
    if (!order || !hasStoreAccess(user, order.storeId)) {
      throw new ForbiddenError('You do not have access to that order.');
    }
    return ok(await orderCommunicationHistory(user, orderId));
  } catch (error) {
    return toActionResult(error);
  }
}
