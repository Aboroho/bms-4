import { normalizePhone } from '@/lib/validation/phone';
import { CourierIntegrationError } from '@/integrations/courier/types';
import { SteadfastBody } from './steadfast-transport';
import { asFiniteNumber, asObject, asString, fieldErrorsFrom, messageFrom, normalizeSteadfastStatus, unwrapObject } from './steadfast-normalize';
import type {
  CourierBookingRequest,
  CourierBookingResult,
  CourierBulkBookingResult,
  CourierCredentials,
} from '@/integrations/courier/types';

/** Steadfast's versioned API root. Deployments may override this per account or by env. */
export function stableInvoice(request: CourierBookingRequest): string {
  return request.orderCode;
}

/** Steadfast-documented COD ceiling (BDT). Above this the provider rejects the parcel. */
export const MAX_STEADFAST_COD_AMOUNT = 1_000_000;

/**
 * The exact serialized phone form Steadfast accepts: 11 digits in Bangladesh
 * national format beginning "01". Validation runs against this serialized
 * value, never against a raw input that merely normalizes to something valid
 * (e.g. "+880…" or spaced/dashed variants serialize first, then validate).
 */
const STEADFAST_PHONE_PATTERN = /^01\d{9}$/;

export function serializeSteadfastPhone(value: string | null | undefined): string {
  if (!value) return '';
  return normalizePhone(value) ?? value.trim();
}

export function isSteadfastPhone(value: string | null | undefined): boolean {
  return STEADFAST_PHONE_PATTERN.test(serializeSteadfastPhone(value));
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Resolve the account's configured default delivery type ("0" home / "1"
 * point) from the store-scoped providerFields setting. Any missing or
 * unrecognized stored value falls back safely to home delivery ("0").
 */
export function steadfastDeliveryType(credentials?: CourierCredentials | null, explicit?: 0 | 1): 0 | 1 {
  if (explicit === 0 || explicit === 1) return explicit;
  return credentials?.fields?.defaultDeliveryType?.trim() === '1' ? 1 : 0;
}

/** Provider error code carried by a (bulk) response row, normalized for comparison. */
export function providerCodeFromRow(row: SteadfastBody): string | null {
  const code = asString(row.code) ?? asString(row.error_code);
  return code ? code.trim().toUpperCase() : null;
}

export function validateBookingRequest(request: CourierBookingRequest): Record<string, string[]> {
  const errors: Record<string, string[]> = {};
  const invoice = stableInvoice(request);
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(invoice)) errors.invoice = ['Use only letters, digits, hyphens, and underscores (maximum 100 characters).'];
  const recipientName = request.recipientName.trim();
  if (!recipientName) errors.recipient_name = ['Enter the recipient name.'];
  else if (recipientName.length > 100) errors.recipient_name = ['Maximum 100 characters.'];
  // Validate the final serialized value that will be sent, not the raw input.
  if (!isSteadfastPhone(request.recipientPhone)) errors.recipient_phone = ['Enter a valid Bangladeshi mobile number (01XXXXXXXXX) before booking.'];
  const recipientAddress = request.recipientAddress.trim();
  if (!recipientAddress) errors.recipient_address = ['Enter the delivery address.'];
  else if (recipientAddress.length > 490) errors.recipient_address = ['Maximum 490 characters.'];
  if (request.note?.trim() && request.note.trim().length > 480) errors.note = ['Maximum 480 characters.'];
  if (request.alternativePhone?.trim() && !isSteadfastPhone(request.alternativePhone)) {
    errors.alternative_phone = ['Enter a valid Bangladeshi mobile number (01XXXXXXXXX).'];
  }
  const recipientEmail = request.recipientEmail?.trim();
  if (recipientEmail) {
    if (recipientEmail.length > 191) errors.recipient_email = ['Maximum 191 characters.'];
    else if (!EMAIL_PATTERN.test(recipientEmail)) errors.recipient_email = ['Enter a valid email address.'];
  }
  if (request.itemDescription && request.itemDescription.length > 255) errors.item_description = ['Maximum 255 characters.'];
  if (request.totalLot !== undefined && (!Number.isInteger(request.totalLot) || request.totalLot < 1)) errors.total_lot = ['Must be a positive whole-number quantity.'];
  if (request.deliveryType !== undefined && request.deliveryType !== 0 && request.deliveryType !== 1) errors.delivery_type = ['Choose home delivery (0) or point delivery (1).'];
  const codAmount = Number(request.codAmount);
  if (!String(request.codAmount).trim() || !Number.isFinite(codAmount) || codAmount < 0) {
    errors.cod_amount = ['Enter a valid non-negative COD amount.'];
  } else if (codAmount > MAX_STEADFAST_COD_AMOUNT) {
    errors.cod_amount = [`COD amount must not exceed ${MAX_STEADFAST_COD_AMOUNT.toLocaleString('en-US')} BDT.`];
  }
  return errors;
}

export function buildBookingBody(request: CourierBookingRequest, credentials?: CourierCredentials | null): SteadfastBody {
  const body: SteadfastBody = {
    invoice: stableInvoice(request),
    recipient_name: request.recipientName.trim(),
    recipient_phone: serializeSteadfastPhone(request.recipientPhone),
    recipient_address: request.recipientAddress.trim(),
    cod_amount: Number(request.codAmount),
    delivery_type: steadfastDeliveryType(credentials, request.deliveryType),
    exchange: request.exchange ?? false,
  };
  // Optional fields are omitted entirely when genuinely absent or blank —
  // never sent as empty strings or invented values.
  if (request.note?.trim()) body.note = request.note.trim();
  if (request.alternativePhone?.trim()) body.alternative_phone = serializeSteadfastPhone(request.alternativePhone);
  if (request.recipientEmail?.trim()) body.recipient_email = request.recipientEmail.trim();
  if (request.itemDescription?.trim()) body.item_description = request.itemDescription.trim();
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
  // The extended bulk endpoint returns readable per-parcel sentences in
  // `error` (string or string array) — preserve them verbatim for staff.
  if (Array.isArray(row.error)) {
    const sentences = row.error.map(asString).filter((entry): entry is string => Boolean(entry));
    if (sentences.length > 0) return sentences.join(' ');
  }
  const errors = fieldErrorsFrom(row.errors ?? row.validation_errors);
  if (errors) return Object.entries(errors).map(([field, values]) => `${field}: ${values.join(', ')}`).join('; ');
  const code = providerCodeFromRow(row);
  if (code) return `Steadfast rejected this parcel (${code}).`;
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

export function bulkRowToResult(row: SteadfastBody, request: CourierBookingRequest, credentials?: CourierCredentials | null): CourierBulkBookingResult {
  const nested = asObject(row.consignment) ?? asObject(row.data) ?? row;
  const invoice = asString(nested.invoice) ?? asString(row.invoice);
  const fieldErrors = fieldErrorsFrom(row.errors ?? row.validation_errors);
  const code = providerCodeFromRow(row) ?? providerCodeFromRow(nested);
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
      code,
      fieldErrors,
      responsePayload: row,
    };
  }
  try {
    // A service alert may sit on the row itself rather than the nested
    // consignment object; carry it into the parsed booking either way.
    const bookingSource = nested.service_alert !== undefined ? nested : { ...nested, service_alert: row.service_alert };
    return {
      invoice,
      success: true,
      outcome: 'SUCCEEDED',
      booking: parseBooking(bookingSource, request, { ...buildBookingBody(request, credentials), response: row }),
      responsePayload: row,
    };
  } catch (error) {
    // The provider reported success but the payload is unusable (for example
    // no consignment ID or tracking code): the parcel may well exist, so
    // this is UNKNOWN — reconcile by invoice, never auto-retry.
    return { invoice, success: false, outcome: 'UNKNOWN', message: error instanceof Error ? error.message : 'Could not read Steadfast booking result.', code, fieldErrors, responsePayload: row };
  }
}
