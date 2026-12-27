import 'server-only';

import { prisma } from '@/lib/db';
import { ConflictError, DomainError, NotFoundError, ValidationError } from '@/lib/errors';
import { recordActivity } from '@/lib/activity';
import { requireResourceStorePermission } from '@/lib/auth/authorize';
import type { SessionUser } from '@/lib/auth/session';
import {
  classifyMetaGraphError,
  createMetaGraphClient,
  PAGE_WEBHOOK_FIELDS,
  type MetaGraphClient,
  type MetaGraphError,
} from '../../infrastructure/meta-graph';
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
    /*
     * EXACT-APP verification only. A subscription held by ANY other app —
     * even one covering every field — proves nothing about THIS app's
     * webhook delivery, so it can never be reported as success here. When
     * META_APP_ID is not configured there is no trustworthy identity to
     * verify against, which is a failed verification (with an actionable
     * message), never a fallback to "some app is subscribed".
     */
    if (!appId) {
      return {
        webhookStatus: 'failed',
        webhookLastError:
          'META_APP_ID is not configured on this deployment, so the Page subscription cannot be verified against the BMS Meta app. Set META_APP_ID (the app that owns the webhook callback) and use “Retry webhook subscription”.',
      };
    }
    const candidate = subscriptions.find((entry) => entry.appId === appId);
    if (!candidate) {
      return { webhookStatus: 'failed', webhookLastError: 'Meta accepted the subscription call but the configured BMS Meta app does not appear in the Page’s installed apps. Check that the Page subscription was made with this app’s Page token, then try the webhook retry.' };
    }
    const missing = PAGE_WEBHOOK_FIELDS.filter((field) => !candidate.subscribedFields.includes(field));
    if (missing.length > 0) {
      return { webhookStatus: 'failed', webhookLastError: `The BMS Meta app’s Page subscription is missing required webhook fields: ${missing.join(', ')}.` };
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
  /**
   * Meta Business Manager ID owning this Page when Meta returned it
   * (`business{id}` expansion). Best-effort: null/undefined means "Meta did
   * not say" — a previously saved Business ID is then KEPT, never nulled.
   */
  businessId?: string | null;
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
  options: { graphClient?: MetaGraphClient; connectionMethod?: 'oauth' | 'manual' } = {},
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
          // A reconnected account removed from settings becomes visible again;
          // the SAME record is reused (platform+externalAccountId is unique),
          // so no duplicate is ever created and history is untouched.
          removedAt: null,
          // Persist Meta's Business ID only when Meta actually returned one —
          // a missing expansion never erases a previously saved/manual value.
          ...(selection.businessId ? { metaBusinessId: selection.businessId } : {}),
          encryptedAccessToken,
          ...healthData,
          metadata: {
            lastConnectedById: actor.id,
            lastConnectedByName: actor.name,
            ...(options.connectionMethod ? { connectionMethod: options.connectionMethod } : {}),
          },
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
          metaBusinessId: selection.businessId ?? null,
          encryptedAccessToken,
          ...healthData,
          metadata: {
            connectedById: actor.id,
            connectedByName: actor.name,
            ...(options.connectionMethod ? { connectionMethod: options.connectionMethod } : {}),
          },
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

export type ConnectMetaPageManuallyInput = {
  /** Numeric Facebook Page ID supplied by the admin — never trusted without Graph verification. */
  pageId: string;
  /** Page access token (NOT a personal user token) — verified, encrypted, then dropped. */
  accessToken: string;
  /** Optional staff-supplied label; the name Meta reports for the Page wins when available. */
  displayName?: string | null;
  /** Also connect the Page's linked Instagram Professional account (same Page token) when Meta reports one. */
  connectInstagram?: boolean;
};

export type ConnectMetaPageManuallyResult = {
  accountId: string;
  displayName: string;
  webhookStatus: 'ok' | 'failed';
  webhookLastError: string | null;
  instagramAccountId: string | null;
  instagramConnected: boolean;
};

/** Builds a staff-safe refusal for a failed manual-token verification. The token never appears in the message. */
function manualPageTokenError(error: unknown, context: string): ValidationError {
  const graphError = (error as { metaGraphError?: MetaGraphError })?.metaGraphError ?? null;
  const kind = classifyMetaGraphError(graphError);
  const trace = graphError?.fbtraceId ? ` (Meta trace ${graphError.fbtraceId})` : '';
  if (kind === 'expired-token') {
    return new ValidationError(
      `${context}: Meta reports this token is expired or invalid. Copy a fresh Page access token and try again — the token was not saved.`,
    );
  }
  if (kind === 'permission') {
    return new ValidationError(
      `${context}: Meta reports a permission problem for this token/Page combination (the token may lack Page access tasks or the required permissions such as pages_messaging, or the Page may be restricted in Meta Business settings). Check the token was generated for this Page by a Page admin. The token was not saved.`,
    );
  }
  const detail = graphError?.message ?? (error instanceof Error ? error.message : 'unknown Meta error');
  return new ValidationError(`${context}: ${detail.slice(0, 300)}${trace} The token was not saved.`);
}

/**
 * Connects ONE Facebook Page manually from a Page ID + Page access token —
 * the non-OAuth path for deployments where Facebook Login is awkward (Page
 * tokens created in Meta Business settings / Graph API Explorer for the
 * configured app). Nothing client-supplied is trusted:
 *
 *  1. `meta.settings.manage` in the selected active store + encryption ready;
 *  2. debug_token proves the token is valid, was issued by the CONFIGURED
 *     BMS Meta app, is a PAGE token, and (when Meta reports scopes) carries
 *     `pages_messaging`;
 *  3. the Page is read WITH the token and the returned Page ID must match
 *     the supplied ID exactly (name + linked Instagram account come from
 *     Meta, not the form);
 *  4. persistence, ownership conflicts, webhook subscription + exact-app
 *     read-back verification and encryption all reuse `connectMetaAccounts`
 *     — the same model OAuth uses. A webhook failure there never invalidates
 *     the (verified) credential.
 *
 * The token is never returned, logged or stored in plaintext.
 */
export async function connectMetaPageManually(
  actor: SessionUser,
  storeId: string,
  input: ConnectMetaPageManuallyInput,
  options: { graphClient?: MetaGraphClient } = {},
): Promise<ConnectMetaPageManuallyResult> {
  if (!storeId) throw new ValidationError('A store is required to connect a Facebook Page.');
  requireResourceStorePermission(actor, storeId, 'meta.settings.manage');
  if (!credentialEncryptionReady()) throw new ValidationError(CREDENTIAL_ENCRYPTION_UNAVAILABLE);

  const pageId = input.pageId.trim();
  const accessToken = input.accessToken.trim();
  if (!/^\d{5,25}$/.test(pageId)) {
    throw new ValidationError('Enter the numeric Facebook Page ID (from the Page’s About/settings or Meta Business Suite), not the Page name or username.');
  }
  if (!accessToken) {
    throw new ValidationError('Paste the Page access token. A personal user access token cannot be used — BMS needs a Page access token for this Page.');
  }

  const store = await prisma.store.findUnique({ where: { id: storeId }, select: { id: true, isActive: true, deletedAt: true } });
  if (!store || !store.isActive || store.deletedAt) throw new NotFoundError('Store');

  const config = metaAppConfig();
  if (!config.appId || !config.appSecret) {
    throw new ValidationError(
      'The Meta app is not configured on this deployment (META_APP_ID / META_APP_SECRET missing). Manual connection verifies the token against the configured BMS Meta app, so set the app configuration and restart the app before connecting a Page manually.',
    );
  }

  const graph = options.graphClient ?? createMetaGraphClient(metaGraphApiVersion());

  // 1) Token must be valid AND issued by this deployment's configured app.
  let debug;
  try {
    debug = await graph.debugToken({ appAccessToken: `${config.appId}|${config.appSecret}`, inputToken: accessToken });
  } catch (error) {
    throw manualPageTokenError(error, 'Meta could not verify this Page access token');
  }
  if (!debug.isValid) {
    throw new ValidationError(
      'Meta rejected this Page access token — it is expired or invalid. Copy a fresh Page access token (not a personal user token) and try again. The token was not saved.',
    );
  }
  if (debug.appId !== config.appId) {
    throw new ValidationError(
      'This token was issued by a different Meta app than the one configured for this deployment (META_APP_ID). Use a Page access token minted by the BMS Meta app — tokens from other apps cannot receive webhooks here. The token was not saved.',
    );
  }
  if (debug.type && debug.type !== 'PAGE') {
    throw new ValidationError(
      `Meta reports this is a ${debug.type.toLowerCase()} access token, not a Page access token. BMS needs a Page access token for the Page being connected; a personal user token cannot send or receive Page messages. The token was not saved.`,
    );
  }
  if (debug.scopes.length > 0 && !debug.scopes.includes('pages_messaging')) {
    throw new ValidationError(
      'This Page access token does not carry the pages_messaging permission, so BMS could not reply to Messenger conversations with it. Regenerate the Page token granting pages_messaging (and pages_manage_metadata so BMS can subscribe the Page webhooks). The token was not saved.',
    );
  }

  // 2) The token must actually read THIS Page, and Meta's Page ID must match
  //    the supplied ID exactly — a token for another Page is refused.
  let details;
  try {
    details = await graph.fetchPageDetails({ pageId, pageAccessToken: accessToken });
  } catch (error) {
    throw manualPageTokenError(error, 'Meta refused to read this Page with the supplied token');
  }
  if (!details.pageId || details.pageId !== pageId) {
    throw new ValidationError(
      'Meta returned a different Page than the Page ID supplied, so nothing was saved. Check that the Page ID and the Page access token belong to the same Page.',
    );
  }

  const displayName = (input.displayName?.trim() || details.name || `Page ${pageId}`).slice(0, 200);
  const wantsInstagram = Boolean(input.connectInstagram && details.instagramAccountId);
  const selections: ConnectAccountSelection[] = [
    {
      platform: 'MESSENGER',
      externalAccountId: pageId,
      displayName,
      facebookPageId: pageId,
      instagramAccountId: details.instagramAccountId,
      accessToken,
      businessId: details.businessId,
    },
  ];
  if (wantsInstagram && details.instagramAccountId) {
    selections.push({
      platform: 'INSTAGRAM',
      externalAccountId: details.instagramAccountId,
      displayName: details.instagramUsername ? `@${details.instagramUsername}` : `${displayName} (Instagram)`,
      facebookPageId: pageId,
      instagramAccountId: details.instagramAccountId,
      // Instagram messaging runs through its linked Page — the Page token is
      // the correct credential; there is no separate Instagram Login token.
      accessToken,
      businessId: details.businessId,
    });
  }

  // 3) Same persistence/health model as OAuth: ownership conflicts are
  //    refused (never a silent store move), the token is encrypted, Page
  //    webhooks are subscribed and verified against the exact configured app.
  await connectMetaAccounts(actor, storeId, selections, { graphClient: graph, connectionMethod: 'manual' });

  const saved = await prisma.communicationAccount.findUniqueOrThrow({
    where: { platform_externalAccountId: { platform: 'MESSENGER', externalAccountId: pageId } },
    select: { id: true, displayName: true, webhookStatus: true, webhookLastError: true, instagramAccountId: true },
  });
  return {
    accountId: saved.id,
    displayName: saved.displayName,
    webhookStatus: saved.webhookStatus === 'ok' ? 'ok' : 'failed',
    webhookLastError: saved.webhookLastError,
    instagramAccountId: saved.instagramAccountId,
    instagramConnected: wantsInstagram,
  };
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

/**
 * Removes a DISCONNECTED account from the Meta settings screen by archiving
 * it (`removedAt`). The account record is deliberately NOT deleted: it owns
 * the captured identities, conversations, messages and order associations,
 * and that history must stay intact and visible in customer/order
 * communication history. Removal only hides the account from settings;
 * reconnecting the same Page/account clears `removedAt` and makes it visible
 * again on the same record (never a duplicate). Connected accounts can never
 * be removed — disconnect first.
 */
export async function removeMetaAccountFromSettings(actor: SessionUser, accountId: string): Promise<void> {
  const account = await managedAccount(actor, accountId);
  if (account.removedAt) return; // already removed — idempotent no-op
  if (account.connectionStatus !== 'DISCONNECTED') {
    throw new ConflictError('Only a disconnected account can be removed from settings. Disconnect it first — its captured conversation history is kept either way.');
  }
  await prisma.communicationAccount.update({
    where: { id: account.id },
    data: { removedAt: new Date() },
  });
  await recordActivity(prisma, actor, {
    module: 'communications',
    action: 'META_ACCOUNT_REMOVED_FROM_SETTINGS',
    entityType: 'CommunicationAccount',
    entityId: account.id,
    entityRef: `"${account.displayName}" removed from Meta settings; captured conversation history kept`,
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
 * Decrypts a stored token, converting key/configuration failures to a safe
 * null-plus-detail outcome for callers. Exported for the WhatsApp test-send
 * command, which decrypts exactly the same way.
 */
export function tryDecryptAccessToken(stored: string | null): { token: string } | { token: null; decryptFailed: boolean } {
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
        // Exact-app verification only (mirrors the Page rule): another app's
        // WABA subscription never counts as this app being subscribed, and
        // without a configured META_APP_ID there is nothing trustworthy to
        // verify against.
        const confirmed = Boolean(appId) && subscribed.some((entry) => entry.appId === appId);
        outcome = confirmed
          ? { webhookStatus: 'ok', webhookLastError: null }
          : {
              webhookStatus: 'failed',
              webhookLastError: appId
                ? 'Meta accepted the WABA subscription call but the configured BMS Meta app does not appear in the WABA’s subscribed apps. Check the WhatsApp product webhook configuration in the Meta Developer Dashboard.'
                : 'META_APP_ID is not configured on this deployment, so the WABA subscription cannot be verified against the BMS Meta app. Set META_APP_ID and use “Retry webhook subscription”.',
            };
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
