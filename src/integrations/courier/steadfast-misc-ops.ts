import { isValidPhone, normalizePhone } from '@/lib/validation/phone';
import { CourierIntegrationError } from '@/integrations/courier/types';


/** Steadfast's versioned API root. Deployments may override this per account or by env. */
import { callJson, normalizePageOptions, POLICE_STATION_CACHE_MS } from './steadfast-transport';
import { parseFraudCheck } from './steadfast-normalize';
import type { SteadfastProvider } from './steadfast-transport';
import { PickupRequest, ReturnRequest, baseUrl } from './steadfast-transport';
import { policeStationCache } from './steadfast-normalize';

export const steadfastMiscOps: Pick<SteadfastProvider, 'getBalance' | 'getParcelStates' | 'getParcelsByState' | 'getStats' | 'createPickupRequest' | 'createReturnRequest' | 'getReturnRequests' | 'getReturnRequest' | 'getPoliceStations' | 'fraudCheck'> & ThisType<SteadfastProvider> = {
  async getBalance(credentials) {
    return callJson(credentials, '/get_balance', 'GET');
  },

  async getParcelStates(credentials) {
    return callJson(credentials, '/parcel_states', 'GET');
  },

  async getParcelsByState(credentials, state, options = {}) {
    const supported = new Set(['in_review', 'delivery_processing', 'cod_processing', 'return_requests']);
    if (!supported.has(state)) throw new CourierIntegrationError('steadfast', 'Choose a supported Steadfast parcel state.');
    return callJson(credentials, `/parcel_states/${encodeURIComponent(state)}`, 'GET', undefined, { query: normalizePageOptions(options) });
  },

  async getStats(credentials, query = {}) {
    return callJson(credentials, '/stats', 'GET', undefined, { query });
  },

  async createPickupRequest(credentials, request) {
    if (!request.address || !request.contactPhone || !request.addressId || !request.policeStationId) {
      throw new CourierIntegrationError('steadfast', 'Pickup requests need a saved address, police station, address text and contact number.');
    }
    if (request.address.length > 490 || request.note && request.note.length > 480 || request.contactPhone.length > 40) {
      throw new CourierIntegrationError('steadfast', 'Check pickup details: the address, note or contact number exceeds Steadfast limits.');
    }
    const payload: PickupRequest = {
      address_id: request.addressId,
      police_station_id: request.policeStationId,
      address: request.address,
      contact_number: request.contactPhone,
      ...(request.note ? { note: request.note } : {}),
      ...(request.estimatedQuantity !== undefined ? { estim_qty: request.estimatedQuantity } : {}),
    };
    return callJson(credentials, '/create_pickup_request', 'POST', payload);
  },

  async createReturnRequest(credentials, request) {
    if (!request.consignmentId && !request.invoice && !request.trackingCode) {
      throw new CourierIntegrationError('steadfast', 'Choose a consignment ID, invoice or tracking code for the return request.');
    }
    const payload: ReturnRequest = {
      ...(request.consignmentId ? { consignment_id: request.consignmentId } : {}),
      ...(request.invoice ? { invoice: request.invoice } : {}),
      ...(request.trackingCode ? { tracking_code: request.trackingCode } : {}),
      ...(request.reason ? { reason: request.reason } : {}),
    };
    return callJson(credentials, '/create_return_request', 'POST', payload);
  },

  async getReturnRequests(credentials, options = {}) {
    return callJson(credentials, '/get_return_requests', 'GET', undefined, { query: normalizePageOptions(options) });
  },

  async getReturnRequest(credentials, id) {
    return callJson(credentials, `/get_return_request/${encodeURIComponent(String(id))}`, 'GET');
  },

  async getPoliceStations(credentials, forceRefresh = false) {
    const key = baseUrl(credentials);
    const cached = policeStationCache.get(key);
    if (!forceRefresh && cached && cached.expiresAt > Date.now()) return cached.payload;
    const payload = await callJson(credentials, '/police_stations', 'GET');
    policeStationCache.set(key, { payload, expiresAt: Date.now() + POLICE_STATION_CACHE_MS });
    return payload;
  },

  async fraudCheck(credentials, phone) {
    // Always send the canonical national number (01XXXXXXXXX): the same
    // customer entered as +880…, 880… or with separators is one lookup.
    const canonical = normalizePhone(phone);
    if (!canonical || !isValidPhone(canonical)) throw new CourierIntegrationError('steadfast', 'Enter a valid Bangladeshi mobile number for the Steadfast fraud check.');
    const payload = await callJson(credentials, `/fraud_check/score/${encodeURIComponent(canonical)}`, 'GET');
    return parseFraudCheck(payload);
  },

};
