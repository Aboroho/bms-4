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
  let webhook: { webhookStatus: 'ok' | 'failed'; webhookLastError: string | null } = { webhookStatus: 'failed', webhookLastError: null };
  try {
    await graph.subscribeWabaWebhooks({ wabaId, accessToken });
    const subscribed = await graph.fetchWabaAppSubscriptions({ wabaId, accessToken });
    const appId = metaAppConfig().appId;
    const confirmed = appId ? subscribed.some((entry) => entry.appId === appId) : subscribed.length > 0;
    webhook = confirmed
      ? { webhookStatus: 'ok', webhookLastError: null }
      : {
          webhookStatus: 'failed',
          webhookLastError: 'Meta accepted the WABA subscription call but this app does not appear in the WABA’s subscribed apps. Configure the WhatsApp product webhook in the Meta Developer Dashboard, then use “Retry webhook subscription”.',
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
