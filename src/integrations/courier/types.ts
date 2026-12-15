/**
 * Courier integration contract.
 *
 * Business services speak this provider-neutral vocabulary; adapters own the
 * request/response formats used by each courier. Credentials are server-only and
 * are never passed to client components.
 */
export type CourierProviderId = 'steadfast' | 'demo' | 'manual';

export type CourierProviderInfo = {
  id: CourierProviderId;
  name: string;
  docsUrl: string | null;
  description: string;
  credentialFields: Array<{ key: CourierCredentialKey; label: string; hint?: string; secret?: boolean }>;
};

export type CourierCredentialKey = 'apiKey' | 'secretKey' | 'baseUrl';

export type CourierCredentials = {
  apiKey: string | null;
  secretKey: string | null;
  baseUrl: string | null;
  /** Separate from API credentials: Steadfast uses this token as its webhook HMAC key. */
  webhookSecret: string | null;
  /** Retained for older provider accounts; Steadfast now uses the documented /payments route. */
  paymentApiPath?: string | null;
};

export type CourierBookingRequest = {
  orderId: string;
  /** Internal order code; it is also the stable Steadfast invoice for every retry. */
  orderCode: string;
  recipientName: string;
  recipientPhone: string;
  recipientAddress: string;
  codAmount: string;
  note?: string | null;
  alternativePhone?: string | null;
  recipientEmail?: string | null;
  itemDescription?: string | null;
  totalLot?: number;
  /** Steadfast: 0 home delivery, 1 point delivery. */
  deliveryType?: 0 | 1;
  exchange?: boolean;
  /** Pre-computed by the demo so its result can be replayed deterministically. */
  deliveryWindow?: number;
};

export type CourierBookingResult = {
  consignmentId: string | null;
  invoice: string;
  trackingCode: string | null;
  trackingUrl: string | null;
  /** Normalized status used by the internal courier workflow. */
  status: CourierProviderStatus;
  /** Exact provider status, retained for staff and audit. */
  rawStatus: string;
  requestPayload: unknown;
  responsePayload: unknown;
  serviceAlert?: unknown;
};

export type CourierBulkBookingResult = {
  invoice: string | null;
  success: boolean;
  booking?: CourierBookingResult;
  message?: string;
  fieldErrors?: Record<string, string[]>;
  responsePayload: unknown;
};

export type CourierCancelResult = {
  cancelled: boolean;
  detail: string | null;
  responsePayload: unknown;
};

export type CourierTrackingEvent = {
  at: string;
  status: CourierProviderStatus;
  rawStatus: string;
  note: string | null;
  payload?: unknown;
};

export type CourierTrackingSnapshot = {
  trackingCode: string | null;
  status: CourierProviderStatus;
  rawStatus: string;
  returnStatus: string | null;
  note: string | null;
  events: CourierTrackingEvent[];
  responsePayload: unknown;
};

/** Provider vocabulary, normalized into the application's courier-status dimension. */
export type CourierProviderStatus = 'booked' | 'in_transit' | 'delivered' | 'partial_delivered' | 'returned' | 'cancelled' | 'unknown';

/** All Steadfast webhook types are represented, even when no business action is required. */
export type CourierWebhookEvent = {
  providerEventId: string;
  eventType: string;
  consignmentId: string | null;
  invoice: string | null;
  trackingCode: string | null;
  /** Exact external status value; do not normalize or rewrite it in storage. */
  status: string | null;
  note: string | null;
  occurredAt: string | null;
  payload: unknown;
};

/** One parcel's slice of a courier payout. Invoice is the primary matching key. */
export type CourierPaymentConsignment = {
  /** Stable courier consignment ID; this is the only key eligible for automatic matching. */
  consignmentId: string | null;
  reference: string;
  invoice: string | null;
  trackingCode: string | null;
  collectedAmount: string | null;
  /** Courier-reported per-consignment delivery deduction, not the customer-billed order fee. */
  deliveryCharge: string | null;
  codCharge: string | null;
  otherCharge: string | null;
  returnCharge: string | null;
  responsePayload?: unknown;
};

export type CourierPaymentSnapshot = {
  paymentId: string;
  status: string;
  statusLabel?: string | null;
  method?: string | null;
  createdAt?: string | null;
  readyAt?: string | null;
  paidAt: string | null;
  /** Legacy provider amount field, normalized as total received. */
  amount: string;
  total?: string | null;
  totalCollected?: string | null;
  totalReceived?: string | null;
  totalOrderCount?: number | null;
  dueBills?: number | null;
  paidBills: number | null;
  /** Batch-level courier delivery deductions, separate from order delivery fees. */
  deliveryCharge: string | null;
  codCharge: string | null;
  otherCharge: string | null;
  returnCharge: string | null;
  consignments: CourierPaymentConsignment[];
  responsePayload: unknown;
};

export type CourierPaymentSummary = {
  paymentId: string;
  status: string;
  statusLabel?: string | null;
  method?: string | null;
  createdAt?: string | null;
  readyAt?: string | null;
  paidAt: string | null;
  amount: string | null;
  total?: string | null;
  totalCollected?: string | null;
  totalReceived?: string | null;
  totalOrderCount?: number | null;
  dueBills?: number | null;
  paidBills?: number | null;
  responsePayload?: unknown;
};

export type CourierPaymentListOptions = {
  startDate?: string;
  endDate?: string;
  page?: number;
  perPage?: number;
};

export interface CourierProvider {
  info: CourierProviderInfo;
  isConfigured(credentials: CourierCredentials): boolean;
  book(credentials: CourierCredentials, request: CourierBookingRequest): Promise<CourierBookingResult>;
  /** Providers with a documented bulk endpoint process each result independently. */
  bookBulk?(credentials: CourierCredentials, requests: CourierBookingRequest[]): Promise<CourierBulkBookingResult[]>;
  cancel(
    credentials: CourierCredentials,
    consignment: { consignmentId: string | null; trackingCode: string | null },
  ): Promise<CourierCancelResult>;
  track(
    credentials: CourierCredentials,
    consignment: { consignmentId: string | null; trackingCode: string | null; invoice?: string | null; bookedAt?: string },
  ): Promise<CourierTrackingSnapshot>;
  verifyWebhook(input: { headers: Headers; rawBody: string; credentials: CourierCredentials }): boolean;
  parseWebhook(payload: unknown): CourierWebhookEvent | null;
  listPayments?(credentials: CourierCredentials, options?: CourierPaymentListOptions): Promise<CourierPaymentSummary[]>;
  fetchPayment?(credentials: CourierCredentials, paymentId: string): Promise<CourierPaymentSnapshot>;
}
