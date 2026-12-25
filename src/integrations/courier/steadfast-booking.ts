import { isValidPhone } from '@/lib/validation/phone';
import { CourierIntegrationError } from '@/integrations/courier/types';
import { SteadfastBody } from './steadfast-transport';
import { asFiniteNumber, asObject, asString, fieldErrorsFrom, messageFrom, normalizeSteadfastStatus, unwrapObject } from './steadfast-normalize';
import type {
  CourierBookingRequest,
  CourierBookingResult,
  CourierBulkBookingResult,
} from '@/integrations/courier/types';

/** Steadfast's versioned API root. Deployments may override this per account or by env. */
export function stableInvoice(request: CourierBookingRequest): string {
  return request.orderCode;
}

export function validateBookingRequest(request: CourierBookingRequest): Record<string, string[]> {
  const errors: Record<string, string[]> = {};
  const invoice = stableInvoice(request);
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(invoice)) errors.invoice = ['Use only letters, digits, hyphens, and underscores (maximum 100 characters).'];
  if (!request.recipientName.trim()) errors.recipient_name = ['Enter the recipient name.'];
  else if (request.recipientName.length > 100) errors.recipient_name = ['Maximum 100 characters.'];
  if (!isValidPhone(request.recipientPhone)) errors.recipient_phone = ['Enter a valid Bangladeshi mobile number before booking.'];
  else if (request.recipientPhone.length > 40) errors.recipient_phone = ['Maximum 40 characters.'];
  if (!request.recipientAddress.trim()) errors.recipient_address = ['Enter the delivery address.'];
  else if (request.recipientAddress.length > 490) errors.recipient_address = ['Maximum 490 characters.'];
  if (request.note && request.note.length > 480) errors.note = ['Maximum 480 characters.'];
  if (request.alternativePhone && (!isValidPhone(request.alternativePhone) || request.alternativePhone.length > 40)) {
    errors.alternative_phone = ['Enter a valid Bangladeshi mobile number of at most 40 characters.'];
  }
  if (request.recipientEmail && request.recipientEmail.length > 191) errors.recipient_email = ['Maximum 191 characters.'];
  if (request.itemDescription && request.itemDescription.length > 255) errors.item_description = ['Maximum 255 characters.'];
  if (request.totalLot !== undefined && (!Number.isInteger(request.totalLot) || request.totalLot < 1)) errors.total_lot = ['Must be a positive whole-number quantity.'];
  if (request.deliveryType !== undefined && request.deliveryType !== 0 && request.deliveryType !== 1) errors.delivery_type = ['Choose home delivery (0) or point delivery (1).'];
  if (!Number.isFinite(Number(request.codAmount)) || Number(request.codAmount) < 0) errors.cod_amount = ['Enter a valid non-negative COD amount.'];
  return errors;
}

export function buildBookingBody(request: CourierBookingRequest): SteadfastBody {
  const body: SteadfastBody = {
    invoice: stableInvoice(request),
    recipient_name: request.recipientName.trim(),
    recipient_phone: request.recipientPhone.trim(),
    recipient_address: request.recipientAddress.trim(),
    cod_amount: Number(request.codAmount),
    note: request.note?.trim() ?? '',
    delivery_type: request.deliveryType ?? 0,
    exchange: request.exchange ?? false,
  };
  if (request.alternativePhone) body.alternative_phone = request.alternativePhone.trim();
  if (request.recipientEmail) body.recipient_email = request.recipientEmail.trim();
  if (request.itemDescription) body.item_description = request.itemDescription;
  if (request.totalLot !== undefined) body.total_lot = request.totalLot;
  return body;
}

export function validateOrThrow(request: CourierBookingRequest): void {
  const fieldErrors = validateBookingRequest(request);
  if (Object.keys(fieldErrors).length > 0) {
    throw new CourierIntegrationError('steadfast', 'Check the booking details before sending them to Steadfast.', null, null, { fieldErrors });
  }
}

export function parseBooking(response: SteadfastBody | null, request: CourierBookingRequest, requestPayload: unknown): CourierBookingResult {
  const row = unwrapObject(response);
  const invoice = asString(row?.invoice) ?? stableInvoice(request);
  const consignmentId = asString(row?.consignment_id) ?? asString(row?.consignmentId) ?? asString(row?.cid);
  const trackingCode = asString(row?.tracking_code) ?? asString(row?.trackingCode);
  const trackingUrl = asString(row?.tracking_link) ?? asString(row?.tracking_url) ?? asString(row?.trackingUrl);
  const reportedStatus = asString(row?.delivery_status) ?? asString(row?.parcel_status) ?? (typeof row?.status === 'string' ? row.status : null);
  const rawStatus = reportedStatus ?? 'in_review';
  const serviceAlert = row?.service_alert ?? response?.service_alert ?? null;
  if (invoice !== stableInvoice(request)) {
    throw new CourierIntegrationError('steadfast', 'Steadfast returned a different invoice than the one submitted. The booking was not attached to this order.', 200, response);
  }
  if (!consignmentId && !trackingCode) {
    throw new CourierIntegrationError('steadfast', 'Steadfast accepted the request but did not return a consignment ID or tracking code.', 200, response);
  }
  return {
    consignmentId,
    invoice,
    trackingCode,
    trackingUrl,
    status: normalizeSteadfastStatus(rawStatus),
    rawStatus,
    requestPayload,
    responsePayload: response,
    ...(serviceAlert ? { serviceAlert } : {}),
  };
}

export function itemMessage(row: SteadfastBody): string {
  const message = messageFrom(row);
  if (message) return message;
  const errors = fieldErrorsFrom(row.errors ?? row.validation_errors);
  if (errors) return Object.entries(errors).map(([field, values]) => `${field}: ${values.join(', ')}`).join('; ');
  return 'Steadfast did not book this parcel.';
}

export function bulkItemSucceeded(row: SteadfastBody): boolean {
  const statusValue = row.success ?? row.status;
  if (statusValue === false || statusValue === 0 || statusValue === '0') return false;
  const code = asFiniteNumber(row.status_code ?? row.http_status);
  if (code !== null && code >= 400) return false;
  const explicit = typeof statusValue === 'string' ? statusValue.trim().toLowerCase() : statusValue;
  if (['failed', 'error', 'invalid', 'rejected', 'false', 'failed_validation'].includes(String(explicit))) return false;
  return Boolean(
    statusValue === true ||
      ['success', 'successful', 'created', 'booked', 'ok', '200', '201'].includes(String(explicit)) ||
      asString(row.consignment_id) ||
      asString(row.tracking_code) ||
      asString(asObject(row.consignment)?.consignment_id) ||
      asString(asObject(row.consignment)?.tracking_code),
  );
}

export function bulkRowToResult(row: SteadfastBody, request: CourierBookingRequest): CourierBulkBookingResult {
  const nested = asObject(row.consignment) ?? asObject(row.data) ?? row;
  const invoice = asString(nested.invoice) ?? asString(row.invoice);
  const fieldErrors = fieldErrorsFrom(row.errors ?? row.validation_errors);
  const success = bulkItemSucceeded(row) && invoice === stableInvoice(request);
  if (!success) {
    const mismatch = invoice && invoice !== stableInvoice(request);
    return {
      invoice,
      success: false,
      // An invoice mismatch means this response row cannot prove anything
      // about the submitted parcel: UNKNOWN, so the caller reconciles by
      // invoice instead of booking again blindly. A row the provider
      // explicitly rejected (or failed validation on) is a definitive FAILED.
      outcome: mismatch ? 'UNKNOWN' : 'FAILED',
      message: mismatch ? `Steadfast returned invoice ${invoice} for ${stableInvoice(request)}. This result was not attached to either order.` : itemMessage(row),
      fieldErrors,
      responsePayload: row,
    };
  }
  try {
    return {
      invoice,
      success: true,
      outcome: 'SUCCEEDED',
      booking: parseBooking(nested, request, { ...buildBookingBody(request), response: row }),
      responsePayload: row,
    };
  } catch (error) {
    // The provider reported success but the payload is unusable (for example
    // no consignment ID or tracking code): the parcel may well exist, so
    // this is UNKNOWN — reconcile by invoice, never auto-retry.
    return { invoice, success: false, outcome: 'UNKNOWN', message: error instanceof Error ? error.message : 'Could not read Steadfast booking result.', fieldErrors, responsePayload: row };
  }
}
