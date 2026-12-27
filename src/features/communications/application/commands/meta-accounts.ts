import 'server-only';

import { prisma } from '@/lib/db';
import { ConflictError, DomainError, NotFoundError, ValidationError } from '@/lib/errors';
import { recordActivity } from '@/lib/activity';
import { requireResourceStorePermission } from '@/lib/auth/authorize';
import type { SessionUser } from '@/lib/auth/session';
import { createMetaGraphClient, PAGE_WEBHOOK_FIELDS, type MetaGraphClient } from '../../infrastructure/meta-graph';
import { metaAppConfig, metaGraphApiVersion } from '../../infrastructure/meta-config';
import {
  CREDENTIAL_ENCRYPTION_UNAVAILABLE,
  credentialEncryptionReady,
  decryptAccessToken,
  encryptAccessToken,
} from '../../infrastructure/credential-store';

/**
 * Commands for connected Meta accounts (Facebook Pages and Instagram
 * Professional accounts) belonging to one BMS store.
 *
 * Every command re-checks `meta.settings.manage` in the ACCOUNT'S store,
 * resolved server-side from the stored record — a caller can never manage
 * another store's connected accounts by forging an id. Access tokens are
 * encrypted before they touch the database and never appear in any return
 * value.
 *
 * Connection health is modelled in SEPARATE fields, because they are separate
 * facts:
 *  - credentials — `connectionStatus` + `tokenStatus` + `lastVerifiedAt`:
 *    does the stored token still authenticate with the Graph API?
 *  - webhook subscription — `webhookStatus` + `webhookLastError` +
 *    `webhookVerifiedAt`: is this app subscribed (and verified by read-back)
 *    to the Page/WABA webhook fields the pipeline processes?
 * A failed webhook subscription NEVER marks credentials invalid and never
 * blocks sending; a successful token test NEVER erases a webhook failure.
 * Overall readiness is derived for the settings UI from both.
 */

/** Graph error codes that mean the credential itself is unusable. */
const CREDENTIAL_FAILURE_CODES = new Set([190, 102, 200]);

/**
 * Subscribes the app to the Page webhook fields and verifies the result by
 * read-back (GET /{page-id}/subscribed_apps). Returns the webhook health
 * outcome — never throws for Meta refusals, so callers can record the precise
 * failure instead of hiding it.
 */
async function subscribeAndVerifyPageWebhooks(
  graph: MetaGraphClient,
  pageId: string,
  pageAccessToken: string,
): Promise<{ webhookStatus: 'ok' | 'failed'; webhookLastError: string | null }> {
  try {
    await graph.subscribePageWebhooks({ pageId, pageAccessToken });
  } catch (error) {
    return { webhookStatus: 'failed', webhookLastError: (error instanceof Error ? error.message : 'Webhook subscription failed.').slice(0, 500) };
  }
  try {
    const subscriptions = await graph.fetchPageAppSubscriptions({ pageId, pageAccessToken });
    const appId = metaAppConfig().appId;
    const ours = appId ? subscriptions.find((entry) => entry.appId === appId) : undefined;
    const candidate = ours ?? subscriptions.find((entry) => PAGE_WEBHOOK_FIELDS.every((field) => entry.subscribedFields.includes(field))) ?? subscriptions[0];
    if (!candidate) {
      return { webhookStatus: 'failed', webhookLastError: 'Meta accepted the subscription call but the app does not appear in the Page’s installed apps. Check Page settings and try the webhook retry.' };
    }
    const missing = PAGE_WEBHOOK_FIELDS.filter((field) => !candidate.subscribedFields.includes(field));
    if (missing.length > 0) {
      return { webhookStatus: 'failed', webhookLastError: `Page subscription is missing required webhook fields: ${missing.join(', ')}.` };
    }
    return { webhookStatus: 'ok', webhookLastError: null };
  } catch (error) {
    return {
      webhookStatus: 'failed',
      webhookLastError: `Subscription sent but could not be verified: ${error instanceof Error ? error.message.slice(0, 320) : 'unknown error'}`,
    };
  }
}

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
  // Tokens must be storable BEFORE anything else happens — an account that
  // cannot encrypt its credential must never appear connected.
  if (!credentialEncryptionReady()) throw new ValidationError(CREDENTIAL_ENCRYPTION_UNAVAILABLE);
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

    /*
     * Webhook subscription is attempted AND verified by read-back. Its outcome
     * is recorded in the separate webhook health fields — the freshly issued
     * Page token is the credential, and it is valid by construction here, so
     * `connectionStatus` is CONNECTED regardless of the webhook outcome.
     * (Instagram's own webhook product configuration remains a manual
     * dashboard step; the Page subscription verified here covers the linked
     * Page's fields.)
     */
    const pageIdForSubscription = selection.platform === 'MESSENGER' ? externalAccountId : selection.facebookPageId;
    const webhook = pageIdForSubscription
      ? await subscribeAndVerifyPageWebhooks(graph, pageIdForSubscription, selection.accessToken)
      : {
          webhookStatus: 'failed' as const,
          webhookLastError: 'No linked Facebook Page is recorded for this account, so Page webhook subscription could not be attempted.',
        };

    let encryptedAccessToken: string;
    try {
      encryptedAccessToken = encryptAccessToken(selection.accessToken);
    } catch {
      throw new ValidationError(CREDENTIAL_ENCRYPTION_UNAVAILABLE);
    }
    const tokenStatus = 'valid';
    const healthData = {
      tokenStatus,
      connectionStatus: 'CONNECTED' as const,
      lastError: null,
      webhookStatus: webhook.webhookStatus,
      webhookLastError: webhook.webhookLastError,
      webhookVerifiedAt: webhook.webhookStatus === 'ok' ? new Date() : null,
    };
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
          ...healthData,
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
          ...healthData,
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
      entityRef: `${selection.platform === 'INSTAGRAM' ? 'Instagram' : 'Messenger'} account "${selection.displayName}" ${existing ? 'reconnected' : 'connected'}${webhook.webhookStatus === 'failed' ? '; webhook incomplete' : ''}`,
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
      webhookStatus: null,
      webhookLastError: null,
      webhookVerifiedAt: null,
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

/** Decrypts a stored token, converting key/configuration failures to a safe null-plus-detail outcome for callers. */
function tryDecryptAccessToken(stored: string | null): { token: string } | { token: null; decryptFailed: boolean } {
  if (!stored) return { token: null, decryptFailed: false };
  try {
    return { token: decryptAccessToken(stored) ?? '' };
  } catch {
    return { token: null, decryptFailed: true };
  }
}

/** The Graph node id a credential test should address for this account. */
function testNodeId(account: { platform: string; externalAccountId: string; instagramAccountId: string | null; phoneNumberId: string | null }): string {
  // Instagram accounts are reached through their linked Page's token in this
  // integration; Messenger Pages use their own token directly; WhatsApp
  // verifies the phone-number node.
  if (account.platform === 'INSTAGRAM') return account.instagramAccountId ?? account.externalAccountId;
  if (account.platform === 'WHATSAPP') return account.phoneNumberId ?? account.externalAccountId;
  return account.externalAccountId;
}

/**
 * Verifies ONLY the stored credential against the Graph API ("Test
 * connection"): platform-specific fields prove the token authenticates. This
 * operation repairs credential health and nothing else — a recorded webhook
 * subscription failure is deliberately left untouched (and mentioned so staff
 * are not misled into thinking everything is healthy).
 */
export async function testMetaAccountConnection(
  actor: SessionUser,
  accountId: string,
  options: { graphClient?: MetaGraphClient } = {},
): Promise<{ ok: boolean; detail: string }> {
  const account = await managedAccount(actor, accountId);
  const decrypted = tryDecryptAccessToken(account.encryptedAccessToken);
  if (decrypted.token === null && decrypted.decryptFailed) {
    const detail = 'The stored credentials could not be decrypted — the credential encryption key is missing or no longer matches. Restore the key (see server configuration) before testing or reconnecting.';
    await prisma.communicationAccount.update({ where: { id: account.id }, data: { lastError: detail.slice(0, 500) } });
    return { ok: false, detail };
  }
  const token = decrypted.token;
  if (!token) {
    await prisma.communicationAccount.update({ where: { id: account.id }, data: { connectionStatus: 'DISCONNECTED', tokenStatus: null } });
    return { ok: false, detail: 'No credentials are stored for this account. Reconnect it to capture a fresh access token.' };
  }
  const graph = options.graphClient ?? createMetaGraphClient(metaGraphApiVersion());
  const webhookNote =
    account.webhookStatus === 'failed'
      ? ' Note: the webhook subscription is still incomplete — credentials working does not mean webhooks are configured. Use “Retry webhook subscription”.'
      : '';
  try {
    const profile = await graph.testConnection({
      platform: account.platform as 'MESSENGER' | 'INSTAGRAM' | 'WHATSAPP',
      externalAccountId: testNodeId(account),
      accessToken: token,
    });
    await prisma.communicationAccount.update({
      where: { id: account.id },
      data: {
        // Credential fields only. A disconnected account is never silently
        // resurrected by a token test; webhook health fields are untouched.
        ...(account.connectionStatus !== 'DISCONNECTED' ? { connectionStatus: 'CONNECTED' as const } : {}),
        tokenStatus: 'valid',
        lastVerifiedAt: new Date(),
        lastError: null,
      },
    });
    const who = profile.name ? `Connected as "${profile.name}".` : 'The stored credentials are working.';
    return {
      ok: true,
      detail: account.connectionStatus === 'DISCONNECTED' ? `${who} The account itself remains disconnected — reconnect it to resume.` : `${who}${webhookNote}`,
    };
  } catch (error) {
    const detail = error instanceof DomainError || error instanceof Error ? error.message.slice(0, 400) : 'The connection test failed.';
    const graphError = (error as { metaGraphError?: { code: number | null } })?.metaGraphError;
    const credentialFailed = graphError?.code !== null && graphError?.code !== undefined && CREDENTIAL_FAILURE_CODES.has(graphError.code);
    await prisma.communicationAccount.update({
      where: { id: account.id },
      data: credentialFailed
        ? { connectionStatus: 'ERROR', tokenStatus: 'invalid', lastError: detail }
        : // Transient failure (network/5xx): record it, but do not condemn
          // credentials that may simply be unreachable right now.
          { lastError: detail },
    });
    return { ok: false, detail: credentialFailed ? `${detail} Reconnect the account to capture a fresh token.` : detail };
  }
}

/**
 * Retries ONLY the webhook subscription setup for one account: subscribes
 * again (full field list) and verifies by read-back. Credential fields are
 * never touched — a webhook problem is not a token problem, and fixing
 * webhooks must not silently "repair" credentials either.
 */
export async function retryMetaWebhookSubscription(
  actor: SessionUser,
  accountId: string,
  options: { graphClient?: MetaGraphClient } = {},
): Promise<{ ok: boolean; detail: string }> {
  const account = await managedAccount(actor, accountId);
  if (account.connectionStatus === 'DISCONNECTED') {
    throw new ValidationError('Reconnect the account first — a disconnected account has no stored credentials to subscribe with.');
  }
  const decrypted = tryDecryptAccessToken(account.encryptedAccessToken);
  if (decrypted.token === null && decrypted.decryptFailed) {
    throw new ValidationError('The stored credentials could not be decrypted — the credential encryption key is missing or no longer matches. Restore the key before retrying.');
  }
  const token = decrypted.token;
  if (!token) throw new ValidationError('No credentials are stored for this account. Reconnect it first.');

  const graph = options.graphClient ?? createMetaGraphClient(metaGraphApiVersion());
  let outcome: { webhookStatus: 'ok' | 'failed'; webhookLastError: string | null };
  let how = '';
  if (account.platform === 'WHATSAPP') {
    const wabaId = account.wabaId;
    if (!wabaId) {
      outcome = { webhookStatus: 'failed', webhookLastError: 'No WhatsApp Business Account id is recorded for this account, so the WABA subscription cannot be attempted.' };
    } else {
      how = 'WABA';
      try {
        await graph.subscribeWabaWebhooks({ wabaId, accessToken: token });
        const subscribed = await graph.fetchWabaAppSubscriptions({ wabaId, accessToken: token });
        const appId = metaAppConfig().appId;
        const confirmed = appId ? subscribed.some((entry) => entry.appId === appId) : subscribed.length > 0;
        outcome = confirmed
          ? { webhookStatus: 'ok', webhookLastError: null }
          : { webhookStatus: 'failed', webhookLastError: 'Meta accepted the WABA subscription call but this app does not appear in the WABA’s subscribed apps. Check the WhatsApp product webhook configuration in the Meta Developer Dashboard.' };
      } catch (error) {
        outcome = {
          webhookStatus: 'failed',
          webhookLastError: (error instanceof Error ? error.message : 'WABA webhook subscription failed.').slice(0, 500),
        };
      }
    }
  } else {
    const pageId = account.platform === 'INSTAGRAM' ? account.facebookPageId : account.externalAccountId;
    how = 'Page';
    outcome = pageId
      ? await subscribeAndVerifyPageWebhooks(graph, pageId, token)
      : { webhookStatus: 'failed', webhookLastError: 'No linked Facebook Page is recorded for this account, so Page webhook subscription cannot be attempted.' };
  }

  await prisma.communicationAccount.update({
    where: { id: account.id },
    data: {
      webhookStatus: outcome.webhookStatus,
      webhookLastError: outcome.webhookLastError,
      webhookVerifiedAt: outcome.webhookStatus === 'ok' ? new Date() : account.webhookVerifiedAt,
    },
  });
  await recordActivity(prisma, actor, {
    module: 'communications',
    action: 'META_WEBHOOK_SUBSCRIPTION_RETRIED',
    entityType: 'CommunicationAccount',
    entityId: account.id,
    entityRef: `Webhook subscription for "${account.displayName}" ${outcome.webhookStatus === 'ok' ? 'verified after retry' : `still incomplete: ${outcome.webhookLastError ?? ''}`}`,
    storeId: account.storeId,
  });
  return outcome.webhookStatus === 'ok'
    ? { ok: true, detail: `${how} webhook subscription verified.` }
    : { ok: false, detail: outcome.webhookLastError ?? 'Webhook subscription is still incomplete.' };
}
