import 'server-only';

import { prisma } from '@/lib/db';
import { getStoresWithPermission } from '@/lib/auth/authorize';
import type { SessionUser } from '@/lib/auth/session';
import type { CommunicationAccountView, CommunicationAccountStatusKey, CommunicationPlatformKey } from '../../shared';
import { hasStoredToken, maskStoredToken } from '../../infrastructure/credential-store';
import { metaAppConfig, metaWebhookEndpointView, metaOAuthRedirectUri, type MetaWebhookEndpointView } from '../../infrastructure/meta-config';
import { META_WEBHOOK_VERIFIED_SETTING_KEY } from '../workflows/process-meta-webhook';

/**
 * Queries behind the dedicated Meta settings page.
 *
 * The page is store-scoped: the caller's permission in the selected store was
 * already enforced by the page guard, and every query takes the store id
 * explicitly. Account views never include tokens — only whether credentials
 * exist and a masked marker derived from the ciphertext.
 */

export async function listCommunicationAccounts(storeId: string): Promise<CommunicationAccountView[]> {
  const accounts = await prisma.communicationAccount.findMany({
    where: { storeId },
    orderBy: [{ platform: 'asc' }, { createdAt: 'asc' }],
  });
  return accounts.map((account) => {
    const credentialsConfigured = hasStoredToken(account.encryptedAccessToken);
    // Readiness is DERIVED from the two independent health axes so the UI can
    // never conflate "token works" with "webhooks configured".
    const readiness: CommunicationAccountView['readiness'] =
      account.connectionStatus === 'DISCONNECTED'
        ? 'disconnected'
        : !credentialsConfigured
          ? 'configuration-incomplete'
          : account.connectionStatus === 'ERROR' || account.tokenStatus === 'invalid'
            ? 'credentials-invalid'
            : account.webhookStatus === 'ok'
              ? 'ready'
              : 'webhook-incomplete';
    return {
      id: account.id,
      storeId: account.storeId,
      platform: account.platform as CommunicationPlatformKey,
      externalAccountId: account.externalAccountId,
      displayName: account.displayName,
      facebookPageId: account.facebookPageId,
      instagramAccountId: account.instagramAccountId,
      metaBusinessId: account.metaBusinessId,
      status: account.connectionStatus as CommunicationAccountStatusKey,
      tokenStatus: account.tokenStatus,
      credentialsConfigured,
      credentialsMask: maskStoredToken(account.encryptedAccessToken),
      lastVerifiedAt: account.lastVerifiedAt?.toISOString() ?? null,
      lastError: account.lastError,
      webhookStatus: account.webhookStatus,
      webhookLastError: account.webhookLastError,
      webhookVerifiedAt: account.webhookVerifiedAt?.toISOString() ?? null,
      readiness,
      createdAt: account.createdAt.toISOString(),
    };
  });
}

export type MetaSettingsView = {
  /** Whether the centrally owned Meta app's environment configuration is complete. */
  appConfigured: boolean;
  missingEnv: string[];
  graphApiVersion: string;
  /** Whether stored credentials can be encrypted/decrypted on this deployment. */
  encryptionReady: boolean;
  /** OAuth start is possible only when app id/secret, a redirect URI, and encryption readiness exist. */
  oauthAvailable: boolean;
  webhook: MetaWebhookEndpointView;
  /** When Meta last completed the webhook GET verification handshake. */
  webhookVerifiedAt: string | null;
  accounts: CommunicationAccountView[];
};

export async function getMetaSettingsView(storeId: string): Promise<MetaSettingsView> {
  const config = metaAppConfig();
  const [accounts, verifiedSetting] = await Promise.all([
    listCommunicationAccounts(storeId),
    prisma.appSetting.findUnique({ where: { key: META_WEBHOOK_VERIFIED_SETTING_KEY } }),
  ]);
  const verifiedValue = verifiedSetting?.value as { verifiedAt?: string } | null;
  return {
    appConfigured: config.configured,
    missingEnv: config.missing,
    graphApiVersion: config.graphApiVersion,
    encryptionReady: config.encryptionReady,
    oauthAvailable: Boolean(config.appId && config.appSecret && config.encryptionReady && metaOAuthRedirectUri()),
    webhook: metaWebhookEndpointView(),
    webhookVerifiedAt: typeof verifiedValue?.verifiedAt === 'string' ? verifiedValue.verifiedAt : null,
    accounts,
  };
}

/** Stores (active only) in which the user holds the given communications permission. */
export async function communicationStoreIdsFor(
  user: SessionUser,
  key: 'communications.history.view' | 'communications.identity.manage' | 'meta.settings.view' | 'meta.settings.manage',
): Promise<string[]> {
  const active = await prisma.store.findMany({ where: { isActive: true, deletedAt: null }, select: { id: true } });
  const activeIds = active.map((store) => store.id);
  if (user.isSuperAdmin) return activeIds;
  const allowed = new Set(activeIds);
  return getStoresWithPermission(user, key).filter((id) => allowed.has(id));
}
