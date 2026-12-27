import 'server-only';

import { prisma } from '@/lib/db';
import { ConflictError, NotFoundError, ValidationError } from '@/lib/errors';
import type { SessionUser } from '@/lib/auth/session';
import { requireResourceStorePermission } from '@/lib/auth/authorize';
import { recordActivity } from '@/lib/activity';
import {
  CREDENTIAL_ENCRYPTION_UNAVAILABLE,
  credentialEncryptionReady,
  encryptAccessToken,
} from '../../infrastructure/credential-store';
import { createMetaGraphClient, type MetaGraphClient } from '../../infrastructure/meta-graph';
import { metaAppConfig, metaGraphApiVersion } from '../../infrastructure/meta-config';
import { tryDecryptAccessToken } from './meta-accounts';
import {
  createWhatsAppAdapter,
  MessagingSendError,
  type MessagingAdapter,
} from '../../infrastructure/messaging/adapters';

/**
 * Connecting a WhatsApp Business phone number (WhatsApp Cloud API).
 *
 * The connection is REAL, not an enum placeholder: the caller supplies the
 * WhatsApp Business Account id, the phone number id and a Cloud API access
 * token (a system user token from the Meta Business dashboard). Before
 * anything is stored the token must prove (a) it can read the WABA's phone
 * numbers (GET /{waba-id}/phone_numbers) and (b) the supplied phone-number id
 * BELONGS to that WABA — a mismatched pair is refused, never saved. The token
 * is then encrypted with the shared credential utility, and the app subscribes
 * itself to the WABA's webhooks and verifies by read-back — the WABA webhook
 * callback itself must still be configured once on the Meta app's WhatsApp
 * product (see docs). Subscription health is recorded separately from
 * credential health; a webhook failure never invalidates the credentials.
 * An Embedded Signup flow can replace this manual form later without changing
 * the stored data.
 */

export type ConnectWhatsAppInput = {
  wabaId: string;
  phoneNumberId: string;
  displayName: string;
  accessToken: string;
};

export async function connectWhatsAppAccount(
  actor: SessionUser,
  storeId: string,
  input: ConnectWhatsAppInput,
  options: { graphClient?: MetaGraphClient } = {},
): Promise<{ accountId: string; displayName: string; webhookStatus: 'ok' | 'failed'; webhookLastError: string | null }> {
  if (!storeId) throw new ValidationError('A store is required to connect a WhatsApp number.');
  requireResourceStorePermission(actor, storeId, 'meta.settings.manage');
  if (!credentialEncryptionReady()) throw new ValidationError(CREDENTIAL_ENCRYPTION_UNAVAILABLE);

  const wabaId = input.wabaId.trim();
  const phoneNumberId = input.phoneNumberId.trim();
  const accessToken = input.accessToken.trim();
  const displayName = input.displayName.trim();
  if (!/^\d{5,25}$/.test(wabaId)) throw new ValidationError('The WhatsApp Business Account id must be the numeric id from the Meta Business dashboard.');
  if (!/^\d{5,25}$/.test(phoneNumberId)) throw new ValidationError('The phone number id must be the numeric id from the WhatsApp manager (not the phone number itself).');
  if (!accessToken) throw new ValidationError('A Cloud API access token is required.');
  if (!displayName) throw new ValidationError('Give this WhatsApp number a display name.');

  const store = await prisma.store.findUnique({ where: { id: storeId }, select: { id: true, isActive: true, deletedAt: true } });
  if (!store || !store.isActive || store.deletedAt) throw new NotFoundError('Store');

  // The same phone number may belong to exactly one connected account.
  const existing = await prisma.communicationAccount.findUnique({
    where: { platform_externalAccountId: { platform: 'WHATSAPP', externalAccountId: phoneNumberId } },
    select: { id: true, storeId: true, connectionStatus: true },
  });
  if (existing && existing.storeId !== storeId) {
    const historyCount = await prisma.communicationConversation.count({ where: { accountId: existing.id } });
    if (existing.connectionStatus !== 'DISCONNECTED' || historyCount > 0) {
      throw new ConflictError('This WhatsApp number is already connected to a different store. Disconnect it there first — captured history never moves between stores.');
    }
  }

  /*
   * Verify against the Cloud API BEFORE storing anything:
   *  1. the token must be able to list this WABA's phone numbers (proves the
   *     token can access the WABA at all);
   *  2. the supplied phone-number id must be one of that WABA's numbers —
   *     a mismatched pair is refused, never persisted.
   */
  const graph = options.graphClient ?? createMetaGraphClient(metaGraphApiVersion());
  let owned: { displayPhoneNumber: string | null; verifiedName: string | null };
  try {
    const listed = await graph.fetchWhatsAppPhoneNumbers({ wabaId, accessToken });
    const match = listed.numbers.find((number) => number.id === phoneNumberId);
    if (!match) {
      throw new ValidationError(
        listed.truncated
          ? 'WhatsApp refused these credentials: the phone number id was not found in the first page of this WABA’s numbers, so membership could not be confirmed. Check the WABA id and phone number id.'
          : 'This phone number does not belong to the supplied WhatsApp Business Account. Check the WABA id and the phone number id in WhatsApp Manager — the pair was not saved.',
      );
    }
    owned = match;
  } catch (error) {
    if (error instanceof ValidationError) throw error;
    throw new ValidationError(
      error instanceof Error
        ? `WhatsApp refused these credentials: ${error.message.slice(0, 300)}`
        : 'WhatsApp refused these credentials. Check the WABA id, phone number id and access token.',
    );
  }

  // Subscribe + verify by read-back; the outcome is webhook health only.
  // Verification is EXACT-APP only: another app's WABA subscription proves
  // nothing about this app's delivery, and without a configured META_APP_ID
  // there is no trustworthy identity to verify against — both are recorded
  // as failed webhook health, never as success (credentials stay valid).
  let webhook: { webhookStatus: 'ok' | 'failed'; webhookLastError: string | null } = { webhookStatus: 'failed', webhookLastError: null };
  try {
    await graph.subscribeWabaWebhooks({ wabaId, accessToken });
    const subscribed = await graph.fetchWabaAppSubscriptions({ wabaId, accessToken });
    const appId = metaAppConfig().appId;
    const confirmed = Boolean(appId) && subscribed.some((entry) => entry.appId === appId);
    webhook = confirmed
      ? { webhookStatus: 'ok', webhookLastError: null }
      : {
          webhookStatus: 'failed',
          webhookLastError: appId
            ? 'Meta accepted the WABA subscription call but the configured BMS Meta app does not appear in the WABA’s subscribed apps. Configure the WhatsApp product webhook in the Meta Developer Dashboard, then use “Retry webhook subscription”.'
            : 'META_APP_ID is not configured on this deployment, so the WABA subscription cannot be verified against the BMS Meta app. Set META_APP_ID and use “Retry webhook subscription”.',
        };
  } catch (error) {
    webhook = {
      webhookStatus: 'failed',
      webhookLastError: (error instanceof Error ? error.message : 'WABA webhook subscription failed.').slice(0, 500),
    };
  }

  const effectiveName = (owned.verifiedName ?? owned.displayPhoneNumber ?? displayName).slice(0, 200);
  let encryptedAccessToken: string;
  try {
    encryptedAccessToken = encryptAccessToken(accessToken);
  } catch {
    throw new ValidationError(CREDENTIAL_ENCRYPTION_UNAVAILABLE);
  }
  const data = {
    storeId,
    platform: 'WHATSAPP' as const,
    externalAccountId: phoneNumberId,
    displayName: effectiveName,
    wabaId,
    phoneNumberId,
    // Reconnecting an account removed from settings restores its visibility
    // on the same record (history untouched, never a duplicate).
    removedAt: null,
    encryptedAccessToken,
    tokenStatus: 'valid',
    // Credentials were just proven against the Cloud API; webhook health is
    // tracked separately and never invalidates them.
    connectionStatus: 'CONNECTED' as const,
    lastError: null,
    webhookStatus: webhook.webhookStatus,
    webhookLastError: webhook.webhookLastError,
    webhookVerifiedAt: webhook.webhookStatus === 'ok' ? new Date() : null,
    lastVerifiedAt: new Date(),
    metadata: {
      connectedById: actor.id,
      connectedByName: actor.name,
      displayPhoneNumber: owned.displayPhoneNumber,
      verifiedName: owned.verifiedName,
    },
  };

  const account = existing
    ? await prisma.communicationAccount.update({ where: { id: existing.id }, data, select: { id: true, displayName: true } })
    : await prisma.communicationAccount.create({ data, select: { id: true, displayName: true } });

  await recordActivity(prisma, actor, {
    module: 'communications',
    action: existing ? 'WHATSAPP_ACCOUNT_REFRESHED' : 'WHATSAPP_ACCOUNT_CONNECTED',
    entityType: 'CommunicationAccount',
    entityId: phoneNumberId,
    entityRef: `WhatsApp number "${account.displayName}" ${existing ? 'reconnected' : 'connected'}${webhook.webhookStatus === 'failed' ? ' — credentials saved; WABA webhook subscription incomplete (see account health)' : ''}`,
    storeId,
  });

  return { accountId: account.id, displayName: account.displayName, webhookStatus: webhook.webhookStatus, webhookLastError: webhook.webhookLastError };
}

export type SendWhatsAppTestMessageInput = {
  accountId: string;
  /** Customer phone number (wa_id) — normalized server-side to digits. */
  recipientPhone: string;
  templateName: string;
  templateLanguage: string;
};

export type SendWhatsAppTestMessageResult = {
  /** Meta's message id for the accepted test send (wamid). */
  messageId: string;
  detail: string;
};

/**
 * Sends ONE explicit, admin-triggered WhatsApp test TEMPLATE message to a
 * staff-supplied recipient — an operator diagnostic for a connected number,
 * never an automatic side effect of connecting or saving.
 *
 * Guardrails: `meta.settings.manage` in the ACCOUNT'S store (resolved from
 * the stored record), the account must be a connected WhatsApp account with
 * a decryptable token, and the send always goes through the existing
 * WhatsApp Cloud API template adapter (`messaging_product: "whatsapp"`,
 * POST /{phone-number-id}/messages, templates never silently converted to
 * free text). Meta acceptance is reported honestly: it means Meta accepted
 * the message for sending — delivery/read receipts arrive later via webhook
 * and cannot be claimed from this result.
 */
export async function sendWhatsAppTestMessage(
  actor: SessionUser,
  input: SendWhatsAppTestMessageInput,
  options: { whatsappAdapter?: MessagingAdapter } = {},
): Promise<SendWhatsAppTestMessageResult> {
  const account = await prisma.communicationAccount.findUnique({ where: { id: input.accountId } });
  if (!account) throw new NotFoundError('Connected account');
  requireResourceStorePermission(actor, account.storeId, 'meta.settings.manage');
  if (account.platform !== 'WHATSAPP') {
    throw new ValidationError('The WhatsApp test send only applies to connected WhatsApp numbers. Use “Test connection” for Facebook Pages and Instagram accounts.');
  }
  if (account.connectionStatus === 'DISCONNECTED') {
    throw new ValidationError('This WhatsApp number is disconnected. Reconnect it on this page before sending a test message.');
  }

  const recipientPhone = input.recipientPhone.replace(/[\s+\-()]/g, '');
  if (!/^\d{7,15}$/.test(recipientPhone)) {
    throw new ValidationError('Enter the recipient’s full phone number including country code (digits only, 7–15 digits).');
  }
  const templateName = input.templateName.trim();
  const templateLanguage = input.templateLanguage.trim() || 'en';
  if (!templateName) throw new ValidationError('Enter the name of an approved WhatsApp template.');

  const decrypted = tryDecryptAccessToken(account.encryptedAccessToken);
  if (decrypted.token === null && decrypted.decryptFailed) {
    throw new ValidationError(
      'The stored credentials could not be decrypted — the credential encryption key is missing or no longer matches. Restore the key (see server configuration) before sending, or reconnect the number.',
    );
  }
  const accessToken = decrypted.token;
  if (!accessToken) {
    throw new ValidationError('No credentials are stored for this WhatsApp number. Reconnect it on this page to capture a fresh access token.');
  }
  const phoneNumberId = account.phoneNumberId ?? account.externalAccountId;

  const adapter = options.whatsappAdapter ?? createWhatsAppAdapter(metaGraphApiVersion());
  let messageId: string;
  try {
    const result = await adapter.sendTemplate!({
      accountExternalId: phoneNumberId,
      accessToken,
      recipientExternalId: recipientPhone,
      templateName,
      templateLanguage,
    });
    messageId = result.externalMessageId;
  } catch (error) {
    if (error instanceof MessagingSendError) {
      // Meta's own refusal text/code are safe to surface (never the token).
      throw new ValidationError(`WhatsApp refused the test message: ${error.userMessage} (Meta error ${error.code}). Check that the template "${templateName}" (${templateLanguage}) is approved for this number and that the recipient number is correct.`);
    }
    throw error;
  }

  await recordActivity(prisma, actor, {
    module: 'communications',
    action: 'WHATSAPP_TEST_MESSAGE_SENT',
    entityType: 'CommunicationAccount',
    entityId: account.id,
    entityRef: `WhatsApp test template "${templateName}" (${templateLanguage}) sent from "${account.displayName}" to •••${recipientPhone.slice(-4)}; Meta message id ${messageId}`,
    storeId: account.storeId,
  });

  return {
    messageId,
    detail: `Meta accepted the test template (message id ${messageId}). Acceptance means Meta queued it for sending — it is NOT proof of delivery. Delivery and read receipts arrive separately via the WhatsApp webhook; if the recipient sees nothing, check the template is approved for this number and review the webhook diagnostics above.`,
  };
}
