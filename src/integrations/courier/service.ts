import 'server-only';

import { hasCourierCapability } from '@/integrations/courier';
import { CourierIntegrationError } from '@/integrations/courier/types';
import type {
  CourierBookingRequest,
  CourierBookingResult,
  CourierBulkBookingResult,
  CourierCapability,
  CourierCancelResult,
  CourierCredentials,
  CourierFraudCheck,
  CourierPageOptions,
  CourierPaymentListOptions,
  CourierPaymentSnapshot,
  CourierPaymentSummary,
  CourierPickupRequest,
  CourierProvider,
  CourierReturnRequest,
  CourierTrackingSnapshot,
  CourierWebhookEvent,
} from '@/integrations/courier/types';

function unsupported(provider: CourierProvider, capability: CourierCapability): CourierIntegrationError {
  return new CourierIntegrationError(
    provider.info.id,
    `${provider.info.name} does not support the ${capability} operation.`,
    null,
    null,
    { code: 'COURIER_CAPABILITY_UNSUPPORTED' },
  );
}

/** Throws a stable adapter error instead of allowing an absent optional method to become an internal error. */
export function requireCourierCapability(provider: CourierProvider, capability: CourierCapability): void {
  if (!hasCourierCapability(provider, capability)) throw unsupported(provider, capability);
}

export async function testCourierConnection(provider: CourierProvider, credentials: CourierCredentials) {
  requireCourierCapability(provider, 'connectionTest');
  if (!provider.testConnection) throw unsupported(provider, 'connectionTest');
  return provider.testConnection(credentials);
}

export async function bookWithCourier(provider: CourierProvider, credentials: CourierCredentials, request: CourierBookingRequest): Promise<CourierBookingResult> {
  requireCourierCapability(provider, 'booking');
  if (!provider.book) throw unsupported(provider, 'booking');
  const result = await provider.book(credentials, request);
  if (result.invoice !== request.orderCode) {
    throw new CourierIntegrationError(
      provider.info.id,
      `${provider.info.name} returned a different booking reference. The booking was not attached to this order.`,
      null,
      null,
      { code: 'COURIER_BOOKING_INVOICE_MISMATCH' },
    );
  }
  return result;
}

export async function bulkBookWithCourier(provider: CourierProvider, credentials: CourierCredentials, requests: CourierBookingRequest[]): Promise<CourierBulkBookingResult[]> {
  requireCourierCapability(provider, 'bulkBooking');
  if (!provider.bookBulk) throw unsupported(provider, 'bulkBooking');
  return provider.bookBulk(credentials, requests);
}

export async function cancelWithCourier(
  provider: CourierProvider,
  credentials: CourierCredentials,
  consignment: { consignmentId: string | null; trackingCode: string | null },
): Promise<CourierCancelResult> {
  requireCourierCapability(provider, 'cancellation');
  if (!provider.cancel) throw unsupported(provider, 'cancellation');
  return provider.cancel(credentials, consignment);
}

export async function trackWithCourier(
  provider: CourierProvider,
  credentials: CourierCredentials,
  consignment: { consignmentId: string | null; trackingCode: string | null; invoice?: string | null; bookedAt?: string },
): Promise<CourierTrackingSnapshot> {
  requireCourierCapability(provider, 'tracking');
  if (!provider.track) throw unsupported(provider, 'tracking');
  return provider.track(credentials, consignment);
}

export function verifyCourierWebhook(provider: CourierProvider, input: { headers: Headers; rawBody: string; credentials: CourierCredentials }): boolean {
  requireCourierCapability(provider, 'webhooks');
  if (!provider.verifyWebhook) throw unsupported(provider, 'webhooks');
  return provider.verifyWebhook(input);
}

export function parseCourierWebhook(provider: CourierProvider, payload: unknown): CourierWebhookEvent | null {
  requireCourierCapability(provider, 'webhooks');
  if (!provider.parseWebhook) throw unsupported(provider, 'webhooks');
  return provider.parseWebhook(payload);
}

export function sanitizeCourierWebhookEvent(provider: CourierProvider, event: CourierWebhookEvent, credentials: CourierCredentials): CourierWebhookEvent {
  requireCourierCapability(provider, 'webhooks');
  if (!provider.sanitizeWebhookEvent) throw unsupported(provider, 'webhooks');
  return provider.sanitizeWebhookEvent(event, credentials);
}

export async function listCourierPaymentSummaries(
  provider: CourierProvider,
  credentials: CourierCredentials,
  options?: CourierPaymentListOptions,
): Promise<CourierPaymentSummary[]> {
  requireCourierCapability(provider, 'payments');
  if (!provider.listPayments) throw unsupported(provider, 'payments');
  return provider.listPayments(credentials, options);
}

export async function fetchCourierPayment(
  provider: CourierProvider,
  credentials: CourierCredentials,
  paymentId: string,
): Promise<CourierPaymentSnapshot> {
  requireCourierCapability(provider, 'payments');
  if (!provider.fetchPayment) throw unsupported(provider, 'payments');
  return provider.fetchPayment(credentials, paymentId);
}

export function normalizeCourierPaymentId(provider: CourierProvider, paymentId: string): string {
  return provider.normalizePaymentId?.(paymentId) ?? paymentId.trim();
}

export async function checkCourierFraud(provider: CourierProvider, credentials: CourierCredentials, phone: string): Promise<CourierFraudCheck> {
  requireCourierCapability(provider, 'fraudCheck');
  if (!provider.fraudCheck) throw unsupported(provider, 'fraudCheck');
  return provider.fraudCheck(credentials, phone);
}

export async function getCourierBalance(provider: CourierProvider, credentials: CourierCredentials): Promise<unknown> {
  requireCourierCapability(provider, 'balance');
  if (!provider.getBalance) throw unsupported(provider, 'balance');
  return provider.getBalance(credentials);
}

export async function getCourierParcelStates(provider: CourierProvider, credentials: CourierCredentials): Promise<unknown> {
  requireCourierCapability(provider, 'parcelStates');
  if (!provider.getParcelStates) throw unsupported(provider, 'parcelStates');
  return provider.getParcelStates(credentials);
}

export async function getCourierParcelsByState(provider: CourierProvider, credentials: CourierCredentials, state: string, options?: CourierPageOptions): Promise<unknown> {
  requireCourierCapability(provider, 'parcelStates');
  if (!provider.getParcelsByState) throw unsupported(provider, 'parcelStates');
  return provider.getParcelsByState(credentials, state, options);
}

export async function getCourierStatistics(provider: CourierProvider, credentials: CourierCredentials, query?: Record<string, string>): Promise<unknown> {
  requireCourierCapability(provider, 'statistics');
  if (!provider.getStats) throw unsupported(provider, 'statistics');
  return provider.getStats(credentials, query);
}

export async function createCourierPickup(provider: CourierProvider, credentials: CourierCredentials, request: CourierPickupRequest): Promise<unknown> {
  requireCourierCapability(provider, 'pickups');
  if (!provider.createPickupRequest) throw unsupported(provider, 'pickups');
  return provider.createPickupRequest(credentials, request);
}

export async function createCourierReturn(provider: CourierProvider, credentials: CourierCredentials, request: CourierReturnRequest): Promise<unknown> {
  requireCourierCapability(provider, 'returns');
  if (!provider.createReturnRequest) throw unsupported(provider, 'returns');
  return provider.createReturnRequest(credentials, request);
}

export async function listCourierReturns(provider: CourierProvider, credentials: CourierCredentials, options?: CourierPageOptions): Promise<unknown> {
  requireCourierCapability(provider, 'returns');
  if (!provider.getReturnRequests) throw unsupported(provider, 'returns');
  return provider.getReturnRequests(credentials, options);
}

export async function getCourierReturn(provider: CourierProvider, credentials: CourierCredentials, id: string | number): Promise<unknown> {
  requireCourierCapability(provider, 'returns');
  if (!provider.getReturnRequest) throw unsupported(provider, 'returns');
  return provider.getReturnRequest(credentials, id);
}

export async function getCourierPoliceStations(provider: CourierProvider, credentials: CourierCredentials, forceRefresh = false): Promise<unknown> {
  requireCourierCapability(provider, 'policeStations');
  if (!provider.getPoliceStations) throw unsupported(provider, 'policeStations');
  return provider.getPoliceStations(credentials, forceRefresh);
}
