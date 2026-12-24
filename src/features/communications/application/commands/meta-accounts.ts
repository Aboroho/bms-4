import 'server-only';

import { prisma } from '@/lib/db';
import { ConflictError, DomainError, NotFoundError, ValidationError } from '@/lib/errors';
import { recordActivity } from '@/lib/activity';
import { requireResourceStorePermission } from '@/lib/auth/authorize';
import type { SessionUser } from '@/lib/auth/session';
import { createMetaGraphClient, type MetaGraphClient } from '../../infrastructure/meta-graph';
import { metaGraphApiVersion } from '../../infrastructure/meta-config';
import { decryptAccessToken, encryptAccessToken } from '../../infrastructure/credential-store';

/**
 * Commands for connected Meta accounts (Facebook Pages and Instagram
 * Professional accounts) belonging to one BMS store.
 *
 * Every command re-checks `meta.settings.manage` in the ACCOUNT'S store,
 * resolved server-side from the stored record — a caller can never manage
 * another store's connected accounts by forging an id. Access tokens are
 * encrypted before they touch the database and never appear in any return
 * value.
 */

export type ConnectAccountSelection = {
  platform: 'MESSENGER' | 'INSTAGRAM';
  externalAccountId: string;
  displayName: string;
  facebookPageId: string | null;
  instagramAccountId: string | null;
  /** Plain page access token from the OAuth exchange — encrypted here, then dropped. */
  accessToken: string;
};

/**
 * Connects the selected Pages/Instagram accounts to a store.
 *
 * The same platform account may already exist in exactly one store — the
 * database unique constraint enforces this. Attempting to connect an account
 * that belongs to ANOTHER store is refused with a clear conflict instead of
 * silently moving it: disconnecting it there first is the explicit, safe
 * policy. Reconnecting an account already owned by THIS store refreshes its
 * credentials (reconnect/update flow).
 */
export async function connectMetaAccounts(
  actor: SessionUser,
  storeId: string,
  selections: ConnectAccountSelection[],
  options: { graphClient?: MetaGraphClient } = {},
): Promise<{ connected: number; refreshed: number }> {
  if (!storeId) throw new ValidationError('A store is required to connect Meta accounts.');
  requireResourceStorePermission(actor, storeId, 'meta.settings.manage');
  if (selections.length === 0) throw new ValidationError('Select at least one Page or account to connect.');
  if (selections.length > 25) throw new ValidationError('Too many accounts selected in one request.');

  const store = await prisma.store.findUnique({ where: { id: storeId }, select: { id: true, isActive: true, deletedAt: true } });
  if (!store || !store.isActive || store.deletedAt) throw new NotFoundError('Store');

  const graph = options.graphClient ?? createMetaGraphClient(metaGraphApiVersion());
  let connected = 0;
  let refreshed = 0;

  for (const selection of selections) {
    const externalAccountId = selection.externalAccountId.trim();
    if (!externalAccountId || !selection.accessToken) {
      throw new ValidationError('Each selected account needs its Page id and access token from the OAuth exchange.');
    }
    const existing = await prisma.communicationAccount.findUnique({
      where: { platform_externalAccountId: { platform: selection.platform, externalAccountId } },
      select: { id: true, storeId: true, connectionStatus: true },
    });
    if (existing && existing.storeId !== storeId) {
      /*
       * Explicit, safe move policy: an account is never moved between stores
       * automatically. Another store may take the account over only when it
       * has been DISCONNECTED there AND has no captured conversation history —
       * history always stays with the store that captured it, so an account
       * with history remains owned by its original store permanently.
       */
      const historyCount = await prisma.communicationConversation.count({ where: { accountId: existing.id } });
      if (existing.connectionStatus !== 'DISCONNECTED' || historyCount > 0) {
        throw new ConflictError(
          historyCount > 0
            ? `${selection.displayName} is connected to a different store and already has captured conversation history there. History never moves between stores, so this account cannot be taken over.`
            : `${selection.displayName} is already connected to a different store. Disconnect it there first — an account is never moved between stores automatically.`,
        );
      }
    }

    // Best-effort webhook subscription; a permission gap is recorded, not hidden.
    let subscribeError: string | null = null;
    const pageIdForSubscription = selection.platform === 'MESSENGER' ? externalAccountId : selection.facebookPageId;
    if (pageIdForSubscription) {
      try {
        await graph.subscribePageWebhooks({ pageId: pageIdForSubscription, pageAccessToken: selection.accessToken });
      } catch (error) {
        subscribeError = error instanceof Error ? error.message.slice(0, 400) : 'Webhook subscription failed.';
      }
    }

    const encryptedAccessToken = encryptAccessToken(selection.accessToken);
    const tokenStatus = 'valid';
    if (existing) {
      await prisma.communicationAccount.update({
        where: { id: existing.id },
        data: {
          // Only reachable for this store's own account, or the explicit safe
          // takeover of a disconnected, history-free account from another store.
          storeId,
          displayName: selection.displayName.slice(0, 200),
          facebookPageId: selection.facebookPageId,
          instagramAccountId: selection.instagramAccountId,
          encryptedAccessToken,
          tokenStatus,
          connectionStatus: subscribeError ? 'ERROR' : 'CONNECTED',
          lastError: subscribeError,
          metadata: { lastConnectedById: actor.id, lastConnectedByName: actor.name },
        },
      });
      refreshed += 1;
    } else {
      await prisma.communicationAccount.create({
        data: {
          storeId,
          platform: selection.platform,
          externalAccountId,
          displayName: selection.displayName.slice(0, 200),
          facebookPageId: selection.facebookPageId,
          instagramAccountId: selection.instagramAccountId,
          encryptedAccessToken,
          tokenStatus,
          connectionStatus: subscribeError ? 'ERROR' : 'CONNECTED',
          lastError: subscribeError,
          metadata: { connectedById: actor.id, connectedByName: actor.name },
        },
      });
      connected += 1;
    }
    await recordActivity(prisma, actor, {
      module: 'communications',
      action: existing ? 'META_ACCOUNT_REFRESHED' : 'META_ACCOUNT_CONNECTED',
      entityType: 'CommunicationAccount',
      entityId: externalAccountId,
      entityRef: `${selection.platform === 'INSTAGRAM' ? 'Instagram' : 'Messenger'} account "${selection.displayName}" ${existing ? 'reconnected' : 'connected'}`,
      storeId,
    });
  }
  return { connected, refreshed };
}

/** Loads an account and enforces `meta.settings.manage` in ITS store. */
async function managedAccount(actor: SessionUser, accountId: string) {
  const account = await prisma.communicationAccount.findUnique({ where: { id: accountId } });
  if (!account) throw new NotFoundError('Connected account');
  requireResourceStorePermission(actor, account.storeId, 'meta.settings.manage');
  return account;
}

/** Disconnects an account: the token is erased, captured history is kept. */
export async function disconnectMetaAccount(actor: SessionUser, accountId: string): Promise<void> {
  const account = await managedAccount(actor, accountId);
  await prisma.communicationAccount.update({
    where: { id: account.id },
    data: {
      encryptedAccessToken: null,
      tokenStatus: null,
      connectionStatus: 'DISCONNECTED',
      lastError: null,
      metadata: { disconnectedById: actor.id, disconnectedByName: actor.name, disconnectedAt: new Date().toISOString() },
    },
  });
  await recordActivity(prisma, actor, {
    module: 'communications',
    action: 'META_ACCOUNT_DISCONNECTED',
    entityType: 'CommunicationAccount',
    entityId: account.id,
    entityRef: `"${account.displayName}" disconnected; stored credentials removed`,
    storeId: account.storeId,
  });
}

/** Updates the account-specific settings (Meta Business ID used for inbox URLs). */
export async function updateMetaAccountSettings(
  actor: SessionUser,
  input: { accountId: string; metaBusinessId: string | null },
): Promise<void> {
  const account = await managedAccount(actor, input.accountId);
  const metaBusinessId = input.metaBusinessId?.trim() || null;
  if (metaBusinessId && !/^\d{3,64}$/.test(metaBusinessId)) {
    throw new ValidationError('The Meta Business ID must be the numeric Business Manager ID.', {
      metaBusinessId: ['Digits only, as shown in Meta Business Manager.'],
    });
  }
  await prisma.communicationAccount.update({ where: { id: account.id }, data: { metaBusinessId } });
  await recordActivity(prisma, actor, {
    module: 'communications',
    action: 'META_ACCOUNT_UPDATED',
    entityType: 'CommunicationAccount',
    entityId: account.id,
    entityRef: `Account settings for "${account.displayName}" updated`,
    storeId: account.storeId,
  });
}

/**
 * Verifies the stored token against the Graph API and records the outcome.
 * This is the "Test connection" action: it proves whether the saved
 * credentials still work without exposing them.
 */
export async function testMetaAccountConnection(
  actor: SessionUser,
  accountId: string,
  options: { graphClient?: MetaGraphClient } = {},
): Promise<{ ok: boolean; detail: string }> {
  const account = await managedAccount(actor, accountId);
  const token = decryptAccessToken(account.encryptedAccessToken);
  if (!token) {
    await prisma.communicationAccount.update({ where: { id: account.id }, data: { connectionStatus: 'DISCONNECTED', tokenStatus: null } });
    return { ok: false, detail: 'No credentials are stored for this account. Reconnect it to capture a fresh access token.' };
  }
  const graph = options.graphClient ?? createMetaGraphClient(metaGraphApiVersion());
  // Instagram accounts are reached through their linked Page's token in this
  // integration; Messenger Pages use their own token directly.
  const externalId = account.platform === 'INSTAGRAM' ? (account.instagramAccountId ?? account.externalAccountId) : account.externalAccountId;
  try {
    const profile = await graph.testConnection({ externalAccountId: externalId, accessToken: token });
    await prisma.communicationAccount.update({
      where: { id: account.id },
      data: { connectionStatus: 'CONNECTED', tokenStatus: 'valid', lastVerifiedAt: new Date(), lastError: null },
    });
    return { ok: true, detail: profile.name ? `Connected as "${profile.name}".` : 'The stored credentials are working.' };
  } catch (error) {
    const detail = error instanceof DomainError || error instanceof Error ? error.message.slice(0, 400) : 'The connection test failed.';
    await prisma.communicationAccount.update({
      where: { id: account.id },
      data: { connectionStatus: 'ERROR', tokenStatus: 'invalid', lastError: detail },
    });
    return { ok: false, detail };
  }
}
