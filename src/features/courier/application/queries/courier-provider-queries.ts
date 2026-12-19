import 'server-only';
import { DomainError, ForbiddenError } from '@/lib/errors';
import { checkCourierFraud as runCourierFraudCheck, fetchCourierPayment, getCourierBalance, getCourierParcelsByState, getCourierParcelStates, getCourierPoliceStations, getCourierReturn, getCourierStatistics, listCourierPaymentSummaries, listCourierReturns } from '@/integrations/courier/service';
import { type SessionUser } from '@/lib/auth/session';
import { requireCourierPermission, resolveSpecific } from '../commands/book-consignment';
import { settingsCourierOperation } from '../commands/courier-pickup';

/** Provider-independent payment reads; payment reconciliation writes stay in the Payments service. */
export async function fetchCourierPaymentReport(
  user: SessionUser,
  providerId: string,
  input: { startDate?: string; endDate?: string; page?: number; perPage?: number },
) {
  if (!user.isAdministrator && !user.permissions.has('payments.view')) throw new ForbiddenError('You need the payments.view permission to read courier statements.');
  const resolved = await resolveSpecific(providerId.trim().toLowerCase());
  if (!resolved.provider.isConfigured(resolved.credentials)) throw new DomainError(`${resolved.provider.info.name} is not configured.`, 'COURIER_NOT_CONFIGURED');
  return listCourierPaymentSummaries(resolved.provider, resolved.credentials, input);
}

export async function fetchCourierPaymentDetail(user: SessionUser, providerId: string, paymentId: string) {
  if (!user.isAdministrator && !user.permissions.has('payments.view')) throw new ForbiddenError('You need the payments.view permission to read courier payment details.');
  const resolved = await resolveSpecific(providerId.trim().toLowerCase());
  if (!resolved.provider.isConfigured(resolved.credentials)) throw new DomainError(`${resolved.provider.info.name} is not configured.`, 'COURIER_NOT_CONFIGURED');
  return fetchCourierPayment(resolved.provider, resolved.credentials, paymentId);
}

export async function checkCourierFraud(user: SessionUser, providerId: string, phone: string) {
  requireCourierPermission(user);
  const resolved = await resolveSpecific(providerId.trim().toLowerCase());
  if (!resolved.provider.isConfigured(resolved.credentials)) throw new DomainError(`${resolved.provider.info.name} is not configured.`, 'COURIER_NOT_CONFIGURED');
  return runCourierFraudCheck(resolved.provider, resolved.credentials, phone);
}

/** Provider-specific operational APIs remain behind capability-checked adapters. */
export async function courierBalance(user: SessionUser, providerId: string) {
  const resolved = await settingsCourierOperation(user, providerId, 'balance');
  return getCourierBalance(resolved.provider, resolved.credentials);
}

export async function courierParcelStates(user: SessionUser, providerId: string) {
  const resolved = await settingsCourierOperation(user, providerId, 'parcelStates');
  return getCourierParcelStates(resolved.provider, resolved.credentials);
}

export async function courierParcelsByState(user: SessionUser, providerId: string, state: string, options?: import('@/integrations/courier/types').CourierPageOptions) {
  const resolved = await settingsCourierOperation(user, providerId, 'parcelStates');
  return getCourierParcelsByState(resolved.provider, resolved.credentials, state, options);
}

export async function courierStatistics(user: SessionUser, providerId: string, query?: Record<string, string>) {
  const resolved = await settingsCourierOperation(user, providerId, 'statistics');
  return getCourierStatistics(resolved.provider, resolved.credentials, query);
}

export async function courierReturns(user: SessionUser, providerId: string, options?: import('@/integrations/courier/types').CourierPageOptions) {
  const resolved = await settingsCourierOperation(user, providerId, 'returns');
  return listCourierReturns(resolved.provider, resolved.credentials, options);
}

export async function courierReturn(user: SessionUser, providerId: string, id: string | number) {
  const resolved = await settingsCourierOperation(user, providerId, 'returns');
  return getCourierReturn(resolved.provider, resolved.credentials, id);
}

export async function courierPoliceStations(user: SessionUser, providerId: string, forceRefresh = false) {
  const resolved = await settingsCourierOperation(user, providerId, 'policeStations');
  return getCourierPoliceStations(resolved.provider, resolved.credentials, forceRefresh);
}
