import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type {
  CourierBookingRequest,
  CourierBookingResult,
  CourierBulkBookingResult,
  CourierCancelResult,
  CourierCredentials,
  CourierPaymentSnapshot,
  CourierPaymentSummary,
  CourierProvider,
  CourierProviderStatus,
  CourierTrackingSnapshot,
  CourierWebhookEvent,
} from '@/integrations/courier/types';

/**
 * Demo courier — a deterministic simulator for development builds.
 *
 * It behaves like a courier API without a network call: booking returns a
 * tracking code, tracking advances through a scripted journey based on the
 * simulated clock, and webhooks are signed with an HMAC so the real verification
 * path is exercised. The journey is derived from the tracking code, so the same
 * parcel always takes the same route (about 60% delivered, 15% partial, 20%
 * returned, 5% stuck in transit), which keeps demos and tests repeatable.
 *
 * `isCourierDemoAllowed()` is the single gate: the provider is never offered in
 * a normal production deployment, whatever the database says. The one exception
 * is the explicit E2E opt-in (`E2E_DEMO_COURIER=1`, set only by the E2E
 * orchestrator for its disposable server) so the real-browser suite can exercise
 * booking against a production build instead of a `next dev` server — no
 * deployment sets `E2E_*` variables, so user-visible behaviour is unchanged.
 */

export const DEMO_PROVIDER_ID = 'demo';
const DEMO_SECRET = 'demo-courier-secret';
/** The simulated courier completes a delivery this many minutes after booking. */
export const DEMO_DELIVERY_MINUTES = 30;
const DEMO_TRANSIT_MINUTES = 5;

type DemoOutcome = CourierProviderStatus | 'stuck';

const DEMO_STATUSES = new Set<CourierProviderStatus>(['booked', 'in_transit', 'delivered', 'partial_delivered', 'returned', 'cancelled', 'unknown']);

function isDemoStatus(value: string): value is CourierProviderStatus {
  return DEMO_STATUSES.has(value as CourierProviderStatus);
}

// Weights: a realistic mix so demos see mostly deliveries, some returns.
const OUTCOMES: DemoOutcome[] = ['delivered', 'delivered', 'delivered', 'delivered', 'delivered', 'delivered', 'partial_delivered', 'returned', 'returned', 'stuck'];

export function isCourierDemoAllowed(): boolean {
  return process.env.NODE_ENV === 'development' || process.env.E2E_DEMO_COURIER === '1';
}

/** Stable 32-bit hash so a tracking code always maps to the same journey. */
function hashOf(value: string): number {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return Math.abs(hash);
}

function journeyFor(trackingCode: string): { outcome: DemoOutcome; totalMinutes: number } {
  const hash = hashOf(trackingCode);
  const outcome = OUTCOMES[hash % OUTCOMES.length];
  const totalMinutes = outcome === 'stuck' ? DEMO_DELIVERY_MINUTES * 10 : DEMO_DELIVERY_MINUTES;
  return { outcome, totalMinutes };
}

/**
 * Status of a parcel at a given elapsed time. Pure, so the UI can preview the
 * scripted journey and the track endpoint can replay it at any moment.
 */
export function demoTrackingAt(
  trackingCode: string,
  bookingIso: string,
  now: Date = new Date(),
): { status: CourierProviderStatus; note: string | null; events: Array<{ at: string; status: CourierProviderStatus; note: string | null }> } {
  const bookedAt = new Date(bookingIso);
  const elapsed = Math.max(0, (now.getTime() - bookedAt.getTime()) / 60_000);
  const { outcome, totalMinutes } = journeyFor(trackingCode);
  const events: Array<{ at: string; status: CourierProviderStatus; note: string | null }> = [
    { at: bookedAt.toISOString(), status: 'booked', note: 'Parcel accepted by the demo courier' },
  ];
  if (elapsed >= DEMO_TRANSIT_MINUTES) {
    events.push({ at: new Date(bookedAt.getTime() + DEMO_TRANSIT_MINUTES * 60_000).toISOString(), status: 'in_transit', note: 'Out of the hub, on the way' });
  }
  if (outcome === 'stuck') {
    return { status: elapsed >= DEMO_TRANSIT_MINUTES ? 'in_transit' : 'booked', note: 'Demo route is slow — no delivery event was generated', events };
  }
  if (elapsed >= totalMinutes) {
    const label = outcome === 'returned' ? 'Receiver refused the parcel' : outcome === 'partial_delivered' ? 'Part of the order delivered' : 'Delivered to the customer';
    events.push({ at: new Date(bookedAt.getTime() + totalMinutes * 60_000).toISOString(), status: outcome, note: label });
    return { status: outcome, note: label, events };
  }
  return {
    status: elapsed >= DEMO_TRANSIT_MINUTES ? 'in_transit' : 'booked',
    note: null,
    events,
  };
}

export function demoBookingWindow(trackingCode: string): number {
  return journeyFor(trackingCode).totalMinutes;
}

/**
 * Builds the payload the demo webhook endpoint and the simulator both send.
 *
 * The demo courier identifies a parcel the same way a real one does — by its
 * consignment ID — so the production matching rules are exercised here too.
 * The tracking code stays as a cross-check.
 */
export function demoWebhookPayload(
  trackingCode: string,
  status: CourierProviderStatus,
  note: string | null,
  occurredAt: string,
  consignmentId: string | null = null,
) {
  return {
    trackingCode,
    ...(consignmentId ? { consignment_id: consignmentId } : {}),
    status,
    note,
    occurredAt,
    eventId: `${trackingCode}:${status}:${occurredAt}`,
  };
}

export function demoWebhookSignature(rawBody: string, secret = DEMO_SECRET): string {
  return createHmac('sha256', secret).update(rawBody).digest('hex');
}

/**
 * The demo provider implements the same contract as a real adapter. Its
 * credentials are not secrets: any non-empty key registers the account, and the
 * HMAC secret is the known demo constant so the webhook path can be tested.
 */
export const DEMO_WEBHOOK_SECRET = DEMO_SECRET;

/** The simulated booking for one parcel; shared by the single and bulk endpoints. */
async function bookDemoParcel(request: CourierBookingRequest): Promise<CourierBookingResult> {
  const serial = String(hashOf(request.orderCode + Date.now().toString())).padStart(8, '0').slice(0, 8);
  const trackingCode = `DEMO-${serial}`;
  const consignmentId = request.consignmentId?.trim() || `DEMO-C-${serial}`;
  return {
    consignmentId,
    invoice: request.orderCode,
    trackingCode,
    trackingUrl: `/courier/demo/track/${trackingCode}`,
    status: 'booked',
    rawStatus: 'in_review',
    requestPayload: { ...request, provider: DEMO_PROVIDER_ID },
    responsePayload: {
      trackingCode,
      consignmentId,
      invoice: request.orderCode,
      status: 'in_review',
      deliveryWindowMinutes: demoBookingWindow(trackingCode),
      message: 'Accepted by the demo courier',
    },
  };
}

export const demoProvider: CourierProvider = {
  info: {
    id: DEMO_PROVIDER_ID,
    name: 'Demo courier (simulator)',
    docsUrl: null,
    description: 'Walks parcels through booked → in transit → delivered/returned on a scripted clock. Development builds only — never offered in production.',
    credentialFields: [
      { key: 'apiKey', label: 'Demo API key', hint: 'Anything, e.g. demo-key — it only marks the account as configured.', secret: true },
    ],
    capabilities: ['booking', 'bulkBooking', 'cancellation', 'tracking', 'webhooks', 'connectionTest', 'payments'],
  },

  isConfigured(credentials) {
    return Boolean(credentials.apiKey && credentials.apiKey.trim().length > 0);
  },

  environmentCredentials() {
    return isCourierDemoAllowed() ? { apiKey: 'demo-key', webhookSecret: DEMO_SECRET } : {};
  },

  async testConnection() {
    return { ok: true, message: 'The demo courier simulator is available.' };
  },

  webhookConfigured() {
    return isCourierDemoAllowed();
  },

  normalizePaymentId(paymentId) {
    return paymentId.trim();
  },

  async book(_credentials: CourierCredentials, request: CourierBookingRequest): Promise<CourierBookingResult> {
    return bookDemoParcel(request);
  },

  /*
   * The simulator implements the provider bulk endpoint with the same
   * per-parcel contract as a real adapter (one result per request, matched
   * back by invoice), so the status-wide "Send all" path exercises the true
   * bulk flow in development instead of a silent per-order fallback.
   */
  async bookBulk(_credentials: CourierCredentials, requests: CourierBookingRequest[]): Promise<CourierBulkBookingResult[]> {
    const results: CourierBulkBookingResult[] = [];
    for (const request of requests) {
      const booking = await bookDemoParcel(request);
      results.push({ invoice: request.orderCode, success: true, outcome: 'SUCCEEDED', booking, responsePayload: booking.responsePayload });
    }
    return results;
  },

  async cancel(_credentials, consignment): Promise<CourierCancelResult> {
    const trackingCode = consignment.trackingCode ?? consignment.consignmentId;
    if (!trackingCode) return { cancelled: false, detail: 'No tracking code to cancel', responsePayload: {} };
    return {
      cancelled: true,
      detail: `Demo consignment ${trackingCode} cancelled`,
      responsePayload: { trackingCode, status: 'cancelled' },
    };
  },

  /**
   * Replays the scripted journey from the real booking time. The service passes
   * `bookedAt` through `consignment.submittedAt`, so tracking is stable no matter
   * when it is polled.
   */
  async track(_credentials, consignment): Promise<CourierTrackingSnapshot> {
    const trackingCode = consignment.trackingCode ?? '';
    const snapshot = demoTrackingAt(trackingCode, consignment.bookedAt ?? new Date().toISOString());
    return {
      trackingCode: trackingCode || null,
      status: snapshot.status,
      rawStatus: snapshot.status === 'booked' ? 'in_review' : snapshot.status,
      returnStatus: snapshot.status === 'returned' ? 'cancelled_return_received' : null,
      note: snapshot.note,
      events: snapshot.events.map((event) => ({ ...event, rawStatus: event.status === 'booked' ? 'in_review' : event.status })),
      responsePayload: { trackingCode, events: snapshot.events },
    };
  },

  verifyWebhook({ headers, rawBody }) {
    const provided = headers.get('x-demo-signature');
    if (!provided) return false;
    const expected = demoWebhookSignature(rawBody);
    const left = Buffer.from(provided);
    const right = Buffer.from(expected);
    return left.length === right.length && timingSafeEqual(left, right);
  },

  parseWebhook(payload): CourierWebhookEvent | null {
    if (!payload || typeof payload !== 'object') return null;
    const body = payload as Record<string, unknown>;
    const trackingCode = typeof body.trackingCode === 'string' ? body.trackingCode : null;
    if (!trackingCode) return null;
    const rawStatus = typeof body.status === 'string' ? body.status : 'unknown';
    return {
      providerEventId: typeof body.eventId === 'string' ? body.eventId : createHash('sha256').update(JSON.stringify(payload)).digest('hex'),
      eventType: 'delivery_status',
      consignmentId: typeof body.consignment_id === 'string' ? body.consignment_id : null,
      invoice: typeof body.invoice === 'string' ? body.invoice : null,
      trackingCode,
      status: rawStatus,
      normalizedStatus: isDemoStatus(rawStatus) ? rawStatus : 'unknown',
      note: typeof body.note === 'string' ? body.note : null,
      occurredAt: typeof body.occurredAt === 'string' ? body.occurredAt : null,
      payload,
    };
  },

  sanitizeWebhookEvent(event, credentials) {
    const secrets = [credentials.apiKey, credentials.secretKey, credentials.baseUrl, credentials.webhookSecret, credentials.paymentApiPath, ...Object.values(credentials.fields ?? {})]
      .filter((value): value is string => Boolean(value));
    const redactString = (value: string | null) => value === null
      ? null
      : secrets.reduce((text, secret) => text.split(secret).join('[REDACTED]'), value);
    const redact = (value: unknown): unknown => {
      if (typeof value === 'string') return redactString(value);
      if (Array.isArray(value)) return value.map(redact);
      if (!value || typeof value !== 'object') return value;
      return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, entry]) => [
        redactString(key) ?? '[REDACTED]',
        /api[-_]?key|secret|authorization|token|password/i.test(key) ? '[REDACTED]' : redact(entry),
      ]));
    };
    const normalizedStatus = redactString(event.normalizedStatus);
    return {
      ...event,
      providerEventId: redactString(event.providerEventId) ?? 'unknown',
      eventType: redactString(event.eventType) ?? 'unknown',
      consignmentId: redactString(event.consignmentId),
      invoice: redactString(event.invoice),
      trackingCode: redactString(event.trackingCode),
      status: redactString(event.status),
      normalizedStatus: normalizedStatus === null ? null : isDemoStatus(normalizedStatus) ? normalizedStatus : 'unknown',
      note: redactString(event.note),
      occurredAt: redactString(event.occurredAt),
      payload: redact(event.payload),
    };
  },

  /**
   * Deterministic payment batches (spec 12). The set is derived from the payment
   * id, so syncing twice reports the same bills and the "updated, never
   * duplicated" rule is visible instead of theoretical.
   */
  async listPayments(): Promise<CourierPaymentSummary[]> {
    const now = Date.now();
    return Array.from({ length: 3 }, (_, index) => {
      const paymentId = `DEMO-PAY-${1001 + index}`;
      const cycle = 3 + (hashOf(paymentId) % 4);
      return {
        paymentId,
        status: index === 2 ? 'processing' : 'completed',
        paidAt: new Date(now - (index + 1) * cycle * 24 * 60 * 60_000).toISOString(),
        amount: demoPaymentFigure(paymentId, 'amount'),
        totalReceived: demoPaymentFigure(paymentId, 'amount'),
        totalOrderCount: Number(demoPaymentFigure(paymentId, 'bills')),
      };
    });
  },

  async fetchPayment(_credentials, paymentId): Promise<CourierPaymentSnapshot> {
    return demoPaymentSnapshot(paymentId);
  },
};

/**
 * A payment's figures are a pure function of its id, so the same statement is
 * reported on every sync and tests can assert exact amounts.
 */
const demoPaymentFigure = (paymentId: string, field: 'amount' | 'delivery' | 'cod' | 'other' | 'bills'): string => {
  const seed = hashOf(`${paymentId}:${field}`);
  if (field === 'bills') return String(2 + (seed % 4));
  const base = field === 'amount' ? 5000 : field === 'delivery' ? 60 : field === 'cod' ? 15 : 25;
  return (base + (seed % 40) * (field === 'amount' ? 37 : 1)).toFixed(2);
};

export function demoPaymentSnapshot(paymentId: string): CourierPaymentSnapshot {
  const bills = Number(demoPaymentFigure(paymentId, 'bills'));
  // Consignment references are invoices the courier reported. Every second batch
  // carries one reference that matches no order, so unmatched records are
  // exercisable without hand-crafting data.
  const hasStray = hashOf(paymentId) % 2 === 1;
  const consignments = Array.from({ length: bills }, (_, index) => {
    const invoice = `ORD-${String(900000 + ((hashOf(paymentId) + index * 7) % 9000)).slice(0, 6)}`;
    // The courier statement reports one COD amount per consignment; that is the
    // figure courier payments treat as collected money.
    const codAmount = (900 + (hashOf(`${paymentId}:c:${index}`) % 600)).toFixed(2);
    return {
      consignmentId: null,
      reference: index === bills - 1 && hasStray ? `DEMO-UNMATCHED-${index + 1}` : invoice,
      invoice: index === bills - 1 && hasStray ? null : invoice,
      trackingCode: `DEMO-${String(hashOf(`${paymentId}:${index}`)).padStart(8, '0').slice(0, 8)}`,
      codAmount,
      collectedAmount: codAmount,
      deliveryCharge: '60.00',
      codCharge: '15.00',
      otherCharge: index === 0 ? '10.00' : null,
      returnCharge: null,
    };
  });
  return {
    paymentId,
    status: 'completed',
    paidAt: new Date().toISOString(),
    amount: demoPaymentFigure(paymentId, 'amount'),
    totalReceived: demoPaymentFigure(paymentId, 'amount'),
    totalCollected: (consignments.reduce((total, consignment) => total + Math.round(Number(consignment.collectedAmount ?? 0) * 100), 0) / 100).toFixed(2),
    totalOrderCount: consignments.length,
    deliveryCharge: (bills * 60).toFixed(2),
    codCharge: (bills * 15).toFixed(2),
    otherCharge: '10.00',
    returnCharge: null,
    paidBills: bills,
    consignments,
    responsePayload: { paymentId, simulated: true, consignments },
  };
}
