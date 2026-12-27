

/** Steadfast's versioned API root. Deployments may override this per account or by env. */
export { CourierIntegrationError } from '@/integrations/courier/types';
export type { SteadfastProvider } from './steadfast-transport';
export { STEADFAST_DEFAULT_BASE_URL } from './steadfast-transport';
export { sanitizeSteadfastPayload, normalizeSteadfastStatus, normalizeSteadfastPaymentId, parseFraudCheck, parseFraudCategories } from './steadfast-normalize';
import type { SteadfastProvider } from './steadfast-transport';
import { steadfastBookingOps } from './steadfast-booking-ops';
import { steadfastTrackingOps } from './steadfast-tracking-ops';
import { steadfastPaymentOps } from './steadfast-payment-ops';
import { steadfastMiscOps } from './steadfast-misc-ops';
import { callJson } from './steadfast-transport';
import { messageFrom, normalizeSteadfastPaymentId } from './steadfast-normalize';

/** The Steadfast provider: core identity plus operation groups. */
export const steadfastProvider: SteadfastProvider = {

  info: {
    id: 'steadfast',
    name: 'Steadfast',
    docsUrl: 'https://portal.packzy.com/api/v1',
    description: 'Live Steadfast API. Configure the API key, secret key and separate webhook token. Credentials are sent server-side only.',
    credentialFields: [
      { key: 'apiKey', label: 'API key', secret: true, required: true },
      { key: 'secretKey', label: 'Secret key', secret: true, required: true },
      { key: 'baseUrl', label: 'API base URL', hint: 'Leave empty to use https://portal.packzy.com/api/v1.', inputType: 'url' },
      { key: 'webhookSecret', label: 'Webhook token', hint: 'Same token configured with Steadfast for signed webhooks.', secret: true },
      {
        key: 'defaultDeliveryType',
        label: 'Default delivery type',
        hint: 'Used for every Steadfast booking from this store unless a booking explicitly chooses otherwise.',
        inputType: 'select',
        options: [
          { value: '0', label: 'Home delivery' },
          { value: '1', label: 'Point delivery' },
        ],
      },
    ],
    capabilities: ['booking', 'bulkBooking', 'cancellation', 'tracking', 'webhooks', 'connectionTest', 'payments', 'fraudCheck', 'balance', 'parcelStates', 'statistics', 'pickups', 'returns', 'policeStations'],
  },

  isConfigured(credentials) {
    return Boolean(credentials.apiKey?.trim() && credentials.secretKey?.trim());
  },

  environmentCredentials() {
    return {
      apiKey: process.env.STEADFAST_API_KEY?.trim() || null,
      secretKey: process.env.STEADFAST_SECRET_KEY?.trim() || null,
      baseUrl: process.env.STEADFAST_API_BASE_URL?.trim() || null,
      webhookSecret: process.env.STEADFAST_WEBHOOK_TOKEN?.trim() || null,
    };
  },

  async ping(credentials) {
    // Steadfast documents GET /ping as public: deliberately send no API credentials.
    const response = await callJson(credentials, '/ping', 'GET', undefined, { authenticated: false });
    return { ok: true, message: messageFrom(response) ?? 'Steadfast API is reachable.', response };
  },

  async testConnection(credentials) {
    // The public /ping endpoint cannot confirm credentials. Use the authenticated
    // balance endpoint so this test verifies both reachability and API keys.
    await this.getBalance(credentials);
    return { ok: true, message: 'Steadfast credentials are valid and the account endpoint responded.' };
  },

  normalizePaymentId(paymentId) {
    return normalizeSteadfastPaymentId(paymentId);
  },
  ...steadfastBookingOps,
  ...steadfastTrackingOps,
  ...steadfastPaymentOps,
  ...steadfastMiscOps,
};
