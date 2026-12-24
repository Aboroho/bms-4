import 'server-only';

import { prisma } from '@/lib/db';
import { ConflictError, NotFoundError, ValidationError } from '@/lib/errors';
import type { SessionUser } from '@/lib/auth/session';
import { requireResourceStorePermission } from '@/lib/auth/authorize';
import { recordActivity } from '@/lib/activity';
import { encryptAccessToken } from '../../infrastructure/credential-store';
import { createMetaGraphClient, type MetaGraphClient } from '../../infrastructure/meta-graph';
import { metaGraphApiVersion } from '../../infrastructure/meta-config';

/**
 * Connecting a WhatsApp Business phone number (WhatsApp Cloud API).
 *
 * The connection is REAL, not an enum placeholder: the caller supplies the
 * WhatsApp Business Account id, the phone number id and a Cloud API access
 * token (a system user token from the Meta Business dashboard). The token is
 * VERIFIED against the Cloud API (GET /{phone-number-id}) before anything is
 * stored, encrypted with the shared credential utility, and the app then
 * subscribes itself to the WABA's webhooks best-effort — the WABA webhook
 * callback itself must still be configured once on the Meta app's WhatsApp
 * product (see docs). An Embedded Signup flow can replace this manual form
 * later without changing the stored data.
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
): Promise<{ accountId: string; displayName: string; subscribeError: string | null }> {
  if (!storeId) throw new ValidationError('A store is required to connect a WhatsApp number.');
  requireResourceStorePermission(actor, storeId, 'meta.settings.manage');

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

  // Verify the credentials against the Cloud API BEFORE storing anything.
  const graph = options.graphClient ?? createMetaGraphClient(metaGraphApiVersion());
  let verified: { displayPhoneNumber: string | null; verifiedName: string | null };
  try {
    verified = await graph.verifyWhatsAppNumber({ phoneNumberId, accessToken });
  } catch (error) {
    throw new ValidationError(
      error instanceof Error
        ? `WhatsApp refused these credentials: ${error.message.slice(0, 300)}`
        : 'WhatsApp refused these credentials. Check the phone number id and access token.',
    );
  }

  // Best-effort WABA webhook subscription; failures are recorded, not hidden.
  let subscribeError: string | null = null;
  try {
    await graph.subscribeWabaWebhooks({ wabaId, accessToken });
  } catch (error) {
    subscribeError = error instanceof Error ? error.message.slice(0, 400) : 'WABA webhook subscription failed.';
  }

  const effectiveName = (verified.verifiedName ?? verified.displayPhoneNumber ?? displayName).slice(0, 200);
  const encryptedAccessToken = encryptAccessToken(accessToken);
  const data = {
    storeId,
    platform: 'WHATSAPP' as const,
    externalAccountId: phoneNumberId,
    displayName: effectiveName,
    wabaId,
    phoneNumberId,
    encryptedAccessToken,
    tokenStatus: 'valid',
    connectionStatus: subscribeError ? ('ERROR' as const) : ('CONNECTED' as const),
    lastError: subscribeError,
    lastVerifiedAt: new Date(),
    metadata: {
      connectedById: actor.id,
      connectedByName: actor.name,
      displayPhoneNumber: verified.displayPhoneNumber,
      verifiedName: verified.verifiedName,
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
    entityRef: `WhatsApp number "${account.displayName}" ${existing ? 'reconnected' : 'connected'}`,
    storeId,
  });

  return { accountId: account.id, displayName: account.displayName, subscribeError };
}
