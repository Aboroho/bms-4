import 'server-only';
import { randomBytes } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';
import { NotFoundError, ValidationError } from '@/lib/errors';
import type { SessionUser } from '@/lib/auth/session';
import { recordActivity } from '@/lib/activity';
import { createApiCredentialSecret, sha256 } from '@/features/ecommerce/infrastructure/credentials';
import { assertPermission } from '../queries/site-admin-queries';

export async function issueEcommerceCredential(user: SessionUser, input: { siteId: string; label: string; scopes: Array<'read' | 'write' | 'customer'>; expiresAt?: string | null }) {
  assertPermission(user, 'ecommerce.keys.manage');
  const site = await prisma.ecommerceSite.findUnique({ where: { id: input.siteId }, select: { id: true, isActive: true } });
  if (!site) throw new NotFoundError('Ecommerce site');
  if (!site.isActive) throw new ValidationError('Activate this site before issuing a credential.');
  if (input.expiresAt && new Date(input.expiresAt) <= new Date()) throw new ValidationError('Credential expiry must be in the future.', { expiresAt: ['Choose a future expiry'] });
  const secret = createApiCredentialSecret('live');
  const credential = await prisma.ecommerceApiCredential.create({
    data: {
      siteId: site.id,
      label: input.label,
      keyPrefix: secret.slice(0, 16),
      secretHash: sha256(secret),
      scopes: [...new Set(input.scopes)],
      createdById: user.id,
      createdByName: user.name,
      expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
    },
    select: { id: true, label: true, keyPrefix: true, scopes: true, expiresAt: true, createdAt: true },
  });
  return {
    credential: { ...credential, scopes: Array.isArray(credential.scopes) ? credential.scopes : [], expiresAt: credential.expiresAt?.toISOString() ?? null, createdAt: credential.createdAt.toISOString() },
    secret,
    shownOnce: true,
  };
}

export async function revokeEcommerceCredential(user: SessionUser, siteId: string, credentialId: string) {
  assertPermission(user, 'ecommerce.keys.manage');
  const result = await prisma.ecommerceApiCredential.updateMany({ where: { id: credentialId, siteId, revokedAt: null }, data: { revokedAt: new Date(), secretCiphertext: null } });
  if (result.count === 0) throw new NotFoundError('Active Ecommerce credential');
  return { credentialId, revoked: true };
}

export async function issueEcommerceFeedToken(user: SessionUser, siteId: string) {
  assertPermission(user, 'ecommerce.manage');
  const site = await prisma.ecommerceSite.findUnique({ where: { id: siteId }, select: { id: true, configuration: true } });
  if (!site) throw new NotFoundError('Ecommerce site');
  const token = `ec_feed_${randomBytes(32).toString('base64url')}`;
  const tokenHash = sha256(token);
  await withTransaction(async (tx) => {
    await tx.ecommerceSiteConfig.upsert({
      where: { siteId },
      create: { siteId, shippingRules: { districtCharges: {} } as Prisma.InputJsonObject, feedTokenHash: tokenHash },
      update: { feedTokenHash: tokenHash },
    });
    await recordActivity(tx, user, {
      module: 'ecommerce', action: 'FEED_TOKEN_ROTATE', entityType: 'EcommerceSite', entityId: siteId,
      beforeData: { configured: Boolean(site.configuration?.feedTokenHash) },
      afterData: { configured: true },
      reason: 'The previous feed token was invalidated. Plaintext is shown once and is not audited.',
    });
  });
  return { token, feedPath: `/api/ecommerce/v1/feeds/meta?token=${encodeURIComponent(token)}`, shownOnce: true };
}

export async function createShortLivedPlaygroundCredential(user: SessionUser, siteId: string) {
  assertPermission(user, 'ecommerce.playground');
  const site = await prisma.ecommerceSite.findUnique({ where: { id: siteId }, select: { id: true, isActive: true } });
  if (!site) throw new NotFoundError('Ecommerce site');
  if (!site.isActive) throw new ValidationError('Activate this site before using the playground.');
  const secret = createApiCredentialSecret('test');
  const expiresAt = new Date(Date.now() + 5 * 60_000);
  const credential = await prisma.ecommerceApiCredential.create({
    data: {
      siteId,
      label: `Temporary playground request — ${user.name}`.slice(0, 80),
      keyPrefix: secret.slice(0, 16),
      secretHash: sha256(secret),
      scopes: ['read', 'write', 'customer'],
      isTest: true,
      createdById: user.id,
      createdByName: user.name,
      expiresAt,
    },
    select: { id: true },
  });
  return { secret, credentialId: credential.id };
}

export async function deleteShortLivedPlaygroundCredential(user: SessionUser, siteId: string, credentialId: string) {
  assertPermission(user, 'ecommerce.playground');
  await prisma.ecommerceApiCredential.deleteMany({ where: { id: credentialId, siteId, isTest: true, createdById: user.id } });
}
