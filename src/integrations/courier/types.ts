/**
 * Courier integration contract.
 *
 * Business services never contain a courier's payload shapes: they call a
 * `CourierProvider`, and each adapter is responsible for translating to and from
 * that courier's API. Three providers ship:
 *
 *   ste_steadfast  — live Steadfast adapter (needs credentials in settings)
 *   demo           — the built-in simulator, development builds only
 *   manual         — book by hand, enter the courier's tracking code yourself
 *
 * The demo provider exists so the whole order → courier → webhook → settlement
 * loop can be exercised without an account. It must never touch production data:
 * `isCourierDemoAllowed()` is the single gate for that.
 */

export type CourierProviderId = 'steadfast' | 'demo' | 'manual';

export type CourierProviderInfo = {
  id: CourierProviderId;
  name: string;
  /** Where to get credentials. */
  docsUrl: string | null;
  description: string;
  /** Credential fields this adapter needs, in display order. */
  credentialFields: Array<{ key: CourierCredentialKey; label: string; hint?: string; secret?: boolean }>;
};

export type CourierCredentialKey = 'apiKey' | 'secretKey' | 'baseUrl';

export type CourierCredentials = {
  apiKey: string | null;
  secretKey: string | null;
  baseUrl: string | null;
  webhookSecret: string | null;
  /** Provider-relative payment-report endpoint set in courier settings (spec 12.2). */
  paymentApiPath?: string | null;
};

export type CourierBookingRequest = {
  orderId: string;
  orderCode: string;
  recipientName: string;
  recipientPhone: string;
  recipientAddress: string;
  codAmount: string;
  note?: string | null;
  /** Pre-computed by the mock so the result can be replayed deterministically. */
  deliveryWindow?: number;
};

export type CourierBookingResult = {
  consignmentId: string;
  trackingCode: string;
  trackingUrl: string | null;
  /** Status the courier reports immediately after accepting the parcel. */
  status: CourierProviderStatus;
  requestPayload: unknown;
  responsePayload: unknown;
};

export type CourierCancelResult = {
  cancelled: boolean;
  detail: string | null;
  responsePayload: unknown;
};

export type CourierTrackingSnapshot = {
  trackingCode: string;
  status: CourierProviderStatus;
  note: string | null;
  events: Array<{ at: string; status: CourierProviderStatus; note: string | null }>;
  responsePayload: unknown;
};

/** Provider vocabulary, normalised into our courier status dimension. */
export type CourierProviderStatus = 'booked' | 'in_transit' | 'delivered' | 'partial_delivered' | 'returned' | 'cancelled' | 'unknown';

export type CourierWebhookEvent = {
  providerEventId: string;
  trackingCode: string;
  status: CourierProviderStatus;
  note: string | null;
  occurredAt: string;
  payload: unknown;
};

/**
 * One consignment's slice of a courier payment (spec 12).
 *
 * `reference` is whatever the courier prints on the statement — the consignment
 * id when there is one, otherwise the invoice (order) code. Automatic matching
 * uses it as-is, so adapters must not invent a value they cannot verify.
 */
export type CourierPaymentConsignment = {
  reference: string;
  trackingCode: string | null;
  /** What the courier paid for this consignment, after its own deductions. */
  collectedAmount: string | null;
  deliveryCharge: string | null;
  codCharge: string | null;
  otherCharge: string | null;
  returnCharge: string | null;
};

export type CourierPaymentSnapshot = {
  paymentId: string;
  /** Provider vocabulary; the service normalises it to PaymentStatus. */
  status: string;
  paidAt: string | null;
  amount: string;
  deliveryCharge: string | null;
  codCharge: string | null;
  otherCharge: string | null;
  returnCharge: string | null;
  paidBills: number | null;
  consignments: CourierPaymentConsignment[];
  responsePayload: unknown;
};

/** A payment the courier reports but which has not been imported yet. */
export type CourierPaymentSummary = {
  paymentId: string;
  status: string;
  paidAt: string | null;
  amount: string;
};

export interface CourierProvider {
  info: CourierProviderInfo;
  /** Whether the adapter has everything it needs to talk to the courier. */
  isConfigured(credentials: CourierCredentials): boolean;
  book(credentials: CourierCredentials, request: CourierBookingRequest): Promise<CourierBookingResult>;
  cancel(
    credentials: CourierCredentials,
    consignment: { consignmentId: string | null; trackingCode: string | null },
  ): Promise<CourierCancelResult>;
  track(
    credentials: CourierCredentials,
    consignment: { consignmentId: string | null; trackingCode: string | null; bookedAt?: string },
  ): Promise<CourierTrackingSnapshot>;
  /**
   * Verifies an incoming webhook. Real couriers either sign the body or expect a
   * shared secret; the demo provider signs with HMAC-SHA256 over the raw body.
   */
  verifyWebhook(input: { headers: Headers; rawBody: string; credentials: CourierCredentials }): boolean;
  parseWebhook(payload: unknown): CourierWebhookEvent | null;
  /**
   * Payments this courier is prepared to report (spec 12.2). Adapters that have
   * no payment API leave this undefined and the UI says so plainly rather than
   * pretending to sync.
   */
  listPayments?(credentials: CourierCredentials): Promise<CourierPaymentSummary[]>;
  /** Retrieves one payment with its per-consignment breakdown (spec 12.3/12.5). */
  fetchPayment?(credentials: CourierCredentials, paymentId: string): Promise<CourierPaymentSnapshot>;
}
