import { createHmac } from 'node:crypto';
import { CourierIntegrationError } from '@/integrations/courier/types';
import type {
  CourierCancelResult,
  CourierProviderStatus,
  CourierTrackingSnapshot,
  CourierWebhookEvent,
} from '@/integrations/courier/types';

/** Steadfast's versioned API root. Deployments may override this per account or by env. */
import { callJson } from './steadfast-transport';
import { asObject, unwrapObject, eventFromTrackingRow, extractStatus, extractReturnStatus, safeWebhookKey, compareText, normalizeSteadfastStatus, messageFrom, timestampMillis } from './steadfast-normalize';
import type { SteadfastProvider } from './steadfast-transport';
import { SteadfastBody } from './steadfast-transport';
import { asRows, asString, responseRows, sanitizeSteadfastPayload } from './steadfast-normalize';

export const steadfastTrackingOps: Pick<SteadfastProvider, 'cancel' | 'track' | 'webhookConfigured' | 'verifyWebhook' | 'parseWebhook' | 'sanitizeWebhookEvent' | 'statusByConsignmentId' | 'statusWithReturnByConsignmentId' | 'statusByInvoice' | 'statusByTrackingCode' | 'trackingsByInvoice'> & ThisType<SteadfastProvider> = {
  async cancel(credentials, consignment): Promise<CourierCancelResult> {
    if (!consignment.consignmentId) {
      return { cancelled: false, detail: 'No Steadfast consignment ID is stored on this order.', responsePayload: null };
    }
    // Keep the existing cancellation capability for merchants whose Steadfast
    // account exposes it; the webhook remains the authoritative external result.
    const response = await callJson(credentials, `/cancel_order/${encodeURIComponent(consignment.consignmentId)}`, 'POST', {});
    return {
      cancelled: Boolean(response?.status === 200 || response?.status === 202 || response?.data),
      detail: messageFrom(response),
      responsePayload: response,
    };
  },

  async track(credentials, consignment): Promise<CourierTrackingSnapshot> {
    let current: SteadfastBody | null = null;
    if (consignment.consignmentId) {
      current = unwrapObject(asObject(await this.statusWithReturnByConsignmentId(credentials, consignment.consignmentId)));
    } else if (consignment.invoice) {
      current = unwrapObject(asObject(await this.statusByInvoice(credentials, consignment.invoice)));
    } else if (consignment.trackingCode) {
      current = unwrapObject(asObject(await this.statusByTrackingCode(credentials, consignment.trackingCode)));
    } else {
      throw new CourierIntegrationError('steadfast', 'This order has no Steadfast consignment ID, invoice or tracking code yet.');
    }

    let historyPayload: unknown = current;
    if (consignment.invoice) {
      historyPayload = await this.trackingsByInvoice(credentials, consignment.invoice);
    }
    const historyBody = asObject(historyPayload);
    let historyRows = responseRows(historyBody, ['data', 'trackings', 'history', 'events']);
    if (historyRows.length === 0 && Array.isArray(historyPayload)) historyRows = asRows(historyPayload);
    const events = historyRows.map(eventFromTrackingRow).sort((a, b) => timestampMillis(a.at) - timestampMillis(b.at));
    const rawStatus = extractStatus(current) ?? events.at(-1)?.rawStatus ?? 'in_review';
    const trackingCode = asString(current?.tracking_code) ?? asString(current?.trackingCode) ?? consignment.trackingCode;
    return {
      trackingCode,
      status: normalizeSteadfastStatus(rawStatus),
      rawStatus,
      returnStatus: extractReturnStatus(current),
      note: asString(current?.tracking_message) ?? asString(current?.message) ?? events.at(-1)?.note ?? null,
      events,
      responsePayload: { status: current, history: historyPayload },
    };
  },

  webhookConfigured(credentials) {
    return Boolean(credentials.webhookSecret?.trim() || process.env.STEADFAST_WEBHOOK_TOKEN?.trim());
  },

  verifyWebhook({ headers, rawBody, credentials }) {
    const token = credentials.webhookSecret?.trim() || process.env.STEADFAST_WEBHOOK_TOKEN?.trim();
    if (!token) return false;
    const authorization = headers.get('authorization')?.trim() ?? '';
    const match = /^Bearer\s+(.+)$/i.exec(authorization);
    if (!match || !compareText(match[1]!, token)) return false;
    const signature = headers.get('x-signature')?.trim() ?? '';
    if (!/^[a-f\d]{64}$/i.test(signature)) return false;
    const expected = createHmac('sha256', token).update(rawBody, 'utf8').digest('hex');
    return compareText(signature.toLowerCase(), expected);
  },

  parseWebhook(payload): CourierWebhookEvent | null {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
    const body = payload as SteadfastBody;
    const eventType = asString(body.notification_type) ?? 'unknown';
    const trackingCode = asString(body.tracking_code);
    const consignmentId = asString(body.consignment_id);
    const invoice = asString(body.invoice);
    const status = asString(body.status) ?? asString(body.delivery_status);
    const eventId = asString(body.event_id);
    return {
      providerEventId: eventId ?? safeWebhookKey(JSON.stringify(payload)),
      eventType,
      consignmentId,
      invoice,
      trackingCode,
      status,
      normalizedStatus: normalizeSteadfastStatus(status),
      note: asString(body.tracking_message) ?? asString(body.message) ?? asString(body.note),
      occurredAt: asString(body.updated_at) ?? asString(body.created_at),
      payload,
    };
  },

  sanitizeWebhookEvent(event, credentials) {
    const clean = (value: string | null) => {
      if (value === null) return null;
      return sanitizeSteadfastPayload(value, credentials) as string;
    };
    const normalizedStatus = clean(event.normalizedStatus);
    const safeNormalizedStatus = normalizedStatus === null
      ? null
      : (['booked', 'in_transit', 'delivered', 'partial_delivered', 'returned', 'cancelled', 'unknown'].includes(normalizedStatus)
        ? normalizedStatus as CourierProviderStatus
        : 'unknown');
    return {
      ...event,
      providerEventId: clean(event.providerEventId) ?? 'unknown',
      eventType: clean(event.eventType) ?? 'unknown',
      consignmentId: clean(event.consignmentId),
      invoice: clean(event.invoice),
      trackingCode: clean(event.trackingCode),
      status: clean(event.status),
      normalizedStatus: safeNormalizedStatus,
      note: clean(event.note),
      occurredAt: clean(event.occurredAt),
      payload: sanitizeSteadfastPayload(event.payload, credentials),
    };
  },

  // Steadfast payout routes are `/payments` and `/payments/{payment_id}`.
  async statusByConsignmentId(credentials, id) {
    return callJson(credentials, `/status_by_cid/${encodeURIComponent(String(id))}`, 'GET');
  },

  async statusWithReturnByConsignmentId(credentials, id) {
    return callJson(credentials, `/status_with_return_status_by_cid/${encodeURIComponent(String(id))}`, 'GET');
  },

  async statusByInvoice(credentials, invoice) {
    return callJson(credentials, `/status_by_invoice/${encodeURIComponent(invoice)}`, 'GET');
  },

  async statusByTrackingCode(credentials, trackingCode) {
    return callJson(credentials, `/status_by_trackingcode/${encodeURIComponent(trackingCode)}`, 'GET');
  },

  async trackingsByInvoice(credentials, invoice) {
    return callJson(credentials, `/trackings_by_invoice/${encodeURIComponent(invoice)}`, 'GET');
  },
};
