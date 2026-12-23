import 'server-only';

import { prisma } from '@/lib/db';
import { ConflictError, NotFoundError, ValidationError } from '@/lib/errors';
import { recordActivity } from '@/lib/activity';
import { requireResourceStorePermission } from '@/lib/auth/authorize';
import type { SessionUser } from '@/lib/auth/session';

/**
 * Linking communication identities to BMS customers.
 *
 * An identity belongs to exactly one connected account, and that account
 * belongs to one store — the store whose `communications.identity.manage`
 * permission is required. Linking is always an explicit, authorized staff
 * action: identities are NEVER matched to customers by display name or
 * username, and an identity that is already linked can never be silently
 * reassigned — unlinking first (also explicit) is the only path.
 *
 * One customer may hold many identities across Pages and platforms; that is
 * the normal case, not a duplicate.
 */

async function manageableIdentity(actor: SessionUser, identityId: string) {
  const identity = await prisma.communicationIdentity.findUnique({
    where: { id: identityId },
    include: { account: { select: { id: true, storeId: true, displayName: true, platform: true } } },
  });
  if (!identity) throw new NotFoundError('Communication identity');
  requireResourceStorePermission(actor, identity.account.storeId, 'communications.identity.manage');
  return identity;
}

/** Links an unlinked identity to an existing customer. */
export async function linkCommunicationIdentity(
  actor: SessionUser,
  input: { identityId: string; customerId: string },
): Promise<void> {
  const identity = await manageableIdentity(actor, input.identityId);
  if (identity.customerId) {
    throw new ConflictError(
      'This identity is already linked to a customer. Unlink it first — an identity is never reassigned silently.',
    );
  }
  const customer = await prisma.customer.findUnique({ where: { id: input.customerId }, select: { id: true, name: true } });
  if (!customer) throw new NotFoundError('Customer');
  await prisma.communicationIdentity.update({ where: { id: identity.id }, data: { customerId: customer.id } });
  await recordActivity(prisma, actor, {
    module: 'communications',
    action: 'IDENTITY_LINKED',
    entityType: 'CommunicationIdentity',
    entityId: identity.id,
    entityRef: `${identity.account.displayName} identity linked to ${customer.name}`,
    storeId: identity.account.storeId,
  });
}

/**
 * Unlinks an identity from its customer. This is the explicit half of any
 * reassignment: unlink here, then link to the correct customer.
 */
export async function unlinkCommunicationIdentity(actor: SessionUser, identityId: string): Promise<void> {
  const identity = await manageableIdentity(actor, identityId);
  if (!identity.customerId) throw new ValidationError('This identity is not linked to a customer.');
  const previousCustomerId = identity.customerId;
  await prisma.communicationIdentity.update({ where: { id: identity.id }, data: { customerId: null } });
  await recordActivity(prisma, actor, {
    module: 'communications',
    action: 'IDENTITY_UNLINKED',
    entityType: 'CommunicationIdentity',
    entityId: identity.id,
    entityRef: `${identity.account.displayName} identity unlinked from its customer`,
    storeId: identity.account.storeId,
    beforeData: { customerId: previousCustomerId },
  });
}
