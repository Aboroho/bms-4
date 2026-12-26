import { CourierIntegrationError } from '@/integrations/courier/types';
import type {
  CourierBookingRequest,
  CourierBookingResult,
  CourierBulkBookingResult,
} from '@/integrations/courier/types';

/** Steadfast's versioned API root. Deployments may override this per account or by env. */
import { callJson, type SteadfastBody } from './steadfast-transport';
import { asObject, asString, unwrapObject, responseRows } from './steadfast-normalize';
import { buildBookingBody, parseBooking, stableInvoice, validateOrThrow, bulkRowToResult } from './steadfast-booking';
import type { SteadfastProvider } from './steadfast-transport';
import { MAX_BULK_ORDERS } from './steadfast-transport';
import { validateBookingRequest } from './steadfast-booking';

export const steadfastBookingOps: Pick<SteadfastProvider, 'book' | 'bookBulk'> & ThisType<SteadfastProvider> = {
  async book(credentials, request: CourierBookingRequest): Promise<CourierBookingResult> {
    validateOrThrow(request);
    const payload = buildBookingBody(request, credentials);
    try {
      const response = await callJson(credentials, '/create_order', 'POST', payload);
      return parseBooking(response, request, payload);
    } catch (error) {
      if (!(error instanceof CourierIntegrationError) || error.code?.toUpperCase() !== 'THIS_INVOICE_ALREADY_EXISTS') throw error;
      // A lost response after a successful remote booking is reconciled by the
      // stable invoice. Never invent a second invoice on a retry.
      try {
        const existing = await this.statusByInvoice(credentials, stableInvoice(request));
        const candidate = unwrapObject(asObject(existing));
        if (asString(candidate?.consignment_id) || asString(candidate?.tracking_code)) {
          return parseBooking(asObject(existing), request, payload);
        }
      } catch {
        // Preserve the original duplicate-invoice error; it contains the safe
        // staff instruction and does not expose credentials.
      }
      throw error;
    }
  },

  async bookBulk(credentials, requests: CourierBookingRequest[]): Promise<CourierBulkBookingResult[]> {
    if (requests.length < 1 || requests.length > MAX_BULK_ORDERS) {
      throw new CourierIntegrationError('steadfast', `Steadfast bulk booking accepts 1 to ${MAX_BULK_ORDERS} parcels per request.`);
    }
    const validation = requests.map((request) => ({ request, errors: validateBookingRequest(request) })).filter((entry) => Object.keys(entry.errors).length > 0);
    if (validation.length > 0) {
      throw new CourierIntegrationError('steadfast', 'Correct the booking details before sending the bulk request.', null, null, {
        fieldErrors: Object.fromEntries(validation.flatMap(({ request, errors }) => Object.entries(errors).map(([field, messages]) => [`${request.orderId}.${field}`, messages]))),
      });
    }
    const response = await callJson(credentials, '/create_order/bulk-order/extended', 'POST', {
      data: requests.map((request) => buildBookingBody(request, credentials)),
    });
    const rows = responseRows(response, ['data', 'results']);
    /*
     * Results are matched to submissions by invoice identity, never by array
     * position: the response contract identifies every parcel by the invoice
     * we submitted (the immutable order code), and nothing here relies on
     * the provider returning rows in submission order. A missing row, or
     * duplicate rows for one invoice, prove nothing about that parcel —
     * they are UNKNOWN so the caller reconciles by invoice instead of
     * re-submitting.
     */
    const byInvoice = new Map<string, SteadfastBody[]>();
    for (const row of rows) {
      const nested = asObject(row.consignment) ?? asObject(row.data) ?? row;
      const invoice = asString(nested.invoice) ?? asString(row.invoice);
      if (!invoice) continue;
      byInvoice.set(invoice, [...(byInvoice.get(invoice) ?? []), row]);
    }
    const results: CourierBulkBookingResult[] = [];
    for (const request of requests) {
      const invoice = stableInvoice(request);
      const matches = byInvoice.get(invoice) ?? [];
      if (matches.length === 0) {
        results.push({ invoice, success: false, outcome: 'UNKNOWN', message: 'Steadfast returned no result for this invoice; the parcel outcome must be reconciled before retrying.', responsePayload: response });
        continue;
      }
      if (matches.length > 1) {
        results.push({ invoice, success: false, outcome: 'UNKNOWN', message: 'Steadfast returned duplicate results for this invoice; the parcel outcome must be reconciled before retrying.', responsePayload: response });
        continue;
      }
      results.push(bulkRowToResult(matches[0]!, request, credentials));
    }
    return results;
  },

};
