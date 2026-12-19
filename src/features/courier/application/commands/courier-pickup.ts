import 'server-only';
import { DomainError, ForbiddenError } from '@/lib/errors';
import { hasCourierCapability } from '@/integrations/courier';
import { createCourierPickup as createCourierPickupAdapter, createCourierReturn as createCourierReturnAdapter } from '@/integrations/courier/service';
import { type SessionUser } from '@/lib/auth/session';
import { resolveSpecific } from './book-consignment';

export async function createCourierPickup(user: SessionUser, providerId: string, request: import('@/integrations/courier/types').CourierPickupRequest) {
  const resolved = await settingsCourierOperation(user, providerId, 'pickups');
  return createCourierPickupAdapter(resolved.provider, resolved.credentials, request);
}

export async function createCourierReturn(user: SessionUser, providerId: string, request: import('@/integrations/courier/types').CourierReturnRequest) {
  const resolved = await settingsCourierOperation(user, providerId, 'returns');
  return createCourierReturnAdapter(resolved.provider, resolved.credentials, request);
}

export async function settingsCourierOperation(user: SessionUser, providerId: string, capability: Parameters<typeof hasCourierCapability>[1]) {
  if (!user.isAdministrator && !user.permissions.has('settings.manage')) throw new ForbiddenError('You need the settings.manage permission to manage courier integrations.');
  const resolved = await resolveSpecific(providerId.trim().toLowerCase());
  if (!resolved.provider.isConfigured(resolved.credentials)) throw new DomainError(`${resolved.provider.info.name} is not configured.`, 'COURIER_NOT_CONFIGURED');
  if (!hasCourierCapability(resolved.provider, capability)) {
    throw new DomainError(`${resolved.provider.info.name} does not support the ${capability} operation.`, 'COURIER_CAPABILITY_UNSUPPORTED');
  }
  return resolved;
}
