
import { can } from '@/lib/auth/authorize';/**
 * Provider-independent courier contract.
 *
 * Application services use these types (which mirror the application's courier
 * and payment vocabulary). Each adapter owns its external API, credentials,
 * status translation, webhook parsing, response validation, redaction, and safe
 * error messages.
 */
export type CourierProviderId = string;
export type CourierCredentialKey = string;

export type CourierCapability =
  | 'booking'
  | 'bulkBooking'
  | 'cancellation'
  | 'tracking'
  | 'webhooks'
  | 'connectionTest'
  | 'payments'
  | 'fraudCheck'
  | 'balance'
  | 'parcelStates'
  | 'statistics'
  | 'pickups'
  | 'returns'
  | 'policeStations';

export type CourierCredentialField = {
  /** Stable key used by the adapter and the encrypted providerFields map. */
  key: CourierCredentialKey;
  label: string;
  hint?: string;
  placeholder?: string;
  secret?: boolean;
  required?: boolean;
  inputType?: 'text' | 'password' | 'url' | 'select';
  /** Declared choices for `inputType: 'select'`; the saved value must be one of these. */
  options?: Array<{ value: string; label: string }>;
  maxLength?: number;
};

export type CourierProviderInfo = {
  id: CourierProviderId;
  name: string;
  docsUrl: string | null;
  description: string;
  credentialFields: CourierCredentialField[];
  capabilities: CourierCapability[];
};

/**
 * Credential names already used by this application remain stable. Adapters may
 * declare additional fields; those values are available in `fields` and are
 * encrypted according to the provider's field declarations.
 */
export type CourierCredentials = {
  apiKey: string | null;
  secretKey: string | null;
  baseUrl: string | null;
  /** Separate from API credentials; for example, Steadfast's webhook HMAC key. */
  webhookSecret: string | null;
  /** Retained for older configured accounts. */
  paymentApiPath?: string | null;
  /** Provider-declared credentials that do not have a legacy CourierAccount column. */
  fields?: Record<string, string | null>;
};

export type CourierBookingRequest = {
  orderId: string;
  /** Internal order code; Steadfast uses it as the stable invoice for retries. */
  orderCode: string;
  /** Optional consignment ID supplied by staff when using the demo courier. */
  consignmentId?: string;
  recipientName: string;
  recipientPhone: string;
  recipientAddress: string;
  codAmount: string;
  note?: string | null;
  alternativePhone?: string | null;
  recipientEmail?: string | null;
  itemDescription?: string | null;
  totalLot?: number;
  /**
   * Explicit delivery choice (0 = home, 1 = point). When omitted, the adapter
   * applies its account-level default setting; callers must not hardcode a
   * provider value here.
   */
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
  /** Normalized status used by the application's courier-status dimension. */
  status: CourierProviderStatus;
  /** Exact external status value, retained for audit and staff review. */
  rawStatus: string;
  requestPayload: unknown;
  responsePayload: unknown;
  serviceAlert?: unknown;
};

export type CourierBulkBookingResult = {
  invoice: string | null;
  success: boolean;
  /**
   * The adapter's per-parcel verdict. UNKNOWN means the provider may have
   * created the parcel but the response cannot prove it (missing, duplicate
   * or unmatchable result, success without booking identifiers) — callers
   * must reconcile by invoice before any retry, never treat it as failure.
   */
  outcome?: 'SUCCEEDED' | 'FAILED' | 'UNKNOWN';
  booking?: CourierBookingResult;
  message?: string;
  /** Provider error code for this parcel, when the provider supplied one. */
  code?: string | null;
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

/** Normalized provider status, mapped by the adapter into the application's workflow vocabulary. */
export type CourierProviderStatus = 'booked' | 'in_transit' | 'delivered' | 'partial_delivered' | 'returned' | 'cancelled' | 'unknown';

/** Provider-neutral webhook event. `status` stays verbatim; `normalizedStatus` is adapter-mapped. */
export type CourierWebhookEvent = {
  providerEventId: string;
  eventType: string;
  consignmentId: string | null;
  invoice: string | null;
  trackingCode: string | null;
  /** Exact external status value; do not normalize or rewrite it in the audit record. */
  status: string | null;
  normalizedStatus: CourierProviderStatus | null;
  note: string | null;
  occurredAt: string | null;
  /** Original provider event after adapter-owned credential redaction. */
  payload: unknown;
};

/** One parcel's slice of a courier payout. Consignment ID is the only auto-match key. */
export type CourierPaymentConsignment = {
  consignmentId: string | null;
  reference: string;
  invoice: string | null;
  trackingCode: string | null;
  trackingLink?: string | null;
  recipientName?: string | null;
  recipientPhone?: string | null;
  recipientAddress?: string | null;
  totalLot?: number | null;
  /** Courier-reported COD value for display only; matched-order financials use the system order. */
  codAmount?: string | null;
  exchange?: string | null;
  status?: string | null;
  note?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  /** Provider-reported per-consignment collection amount; null when no usable collection value is available. */
  collectedAmount: string | null;
  /** Courier-reported delivery deduction, not the customer's order delivery charge. */
  deliveryCharge: string | null;
  codCharge: string | null;
  otherCharge: string | null;
  returnCharge: string | null;
  responsePayload?: unknown;
};

/** Latest unmatched consignment detail saved with its courier payment. */
export type CourierPaymentUnmatchedRow = {
  invoice: string | null;
  consignmentId: string | null;
  customerName: string | null;
  customerPhone: string | null;
  codAmount: string | null;
  collectedAmount: string | null;
  deliveryCharge: string | null;
  codCharge: string | null;
  /** Collected amount less the per-consignment delivery and COD charges. */
  totalReceived: string | null;
  reason: string;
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
  /** Payment-level collection total; payment sync may sum complete row-level amounts when omitted. */
  totalCollected?: string | null;
  totalReceived?: string | null;
  totalOrderCount?: number | null;
  dueBills?: number | null;
  paidBills: number | null;
  /** Batch-level courier deductions, separate from order delivery fees. */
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
  /** Payment-level total reported by the API payment list. */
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

export type CourierPageOptions = { page?: number; perPage?: number; sort?: 'asc' | 'desc' };

/** Application-facing pickup fields; adapters translate them to provider request formats. */
export type CourierPickupRequest = {
  addressId: string;
  policeStationId: string;
  address: string;
  contactPhone: string;
  note?: string;
  estimatedQuantity?: number;
};

/** Application-facing return fields; adapters translate them to provider request formats. */
export type CourierReturnRequest = {
  consignmentId?: string | null;
  invoice?: string | null;
  trackingCode?: string | null;
  reason?: string | null;
};

/** One merchant-report category from a fraud check: a code and how often merchants reported it. */
export type CourierFraudCategory = {
  code: string;
  count: number;
};

export type CourierFraudCheck = {
  /** Whole percent of finished parcels delivered; null when nothing has finished. */
  deliveryRatio: number | null;
  /** Whole percent of finished parcels cancelled; null when nothing has finished. */
  cancellationRatio: number | null;
  volumeBand: string | null;
  volumeRange: string | null;
  deliveredCount: number | null;
  cancelledCount: number | null;
  totalReports: number | null;
  /**
   * Merchant-report categories, worst-first (descending count, stable for
   * ties). Null when the response carries none; category counts need not sum
   * to `totalReports` (older reports may have no category).
   */
  fraudCategories: CourierFraudCategory[] | null;
  /** This application does not infer a merchant-specific risk score. */
  score: null;
  level: null;
  reasons: [];
  scoringDisabled: true;
  /** Provider flag: reports against this number are doubtful. False is a real answer, never null-by-default. */
  doubtfulReports: boolean | null;
  raw: unknown;
};

/** Safe, normalized error contract for adapter failures. */
export class CourierIntegrationError extends Error {
  readonly provider: string;
  readonly status: number | null;
  readonly code: string | null;
  readonly retryable: boolean;
  readonly fieldErrors?: Record<string, string[]>;
  readonly detail: unknown;

  constructor(
    provider: string,
    message: string,
    status: number | null = null,
    detail: unknown = null,
    options: { code?: string | null; retryable?: boolean; fieldErrors?: Record<string, string[]> } = {},
  ) {
    super(message);
    this.name = 'CourierIntegrationError';
    this.provider = provider;
    this.status = status;
    this.code = options.code ?? null;
    this.retryable = options.retryable ?? false;
    this.fieldErrors = options.fieldErrors;
    this.detail = detail;
  }
}

/**
 * Optional operations are declared through `info.capabilities`. The shared
 * integration service verifies both the declaration and method presence before
 * invoking an adapter, so unsupported work fails consistently.
 */
export interface CourierProvider {
  info: CourierProviderInfo;
  isConfigured(credentials: CourierCredentials): boolean;
  /** Secure, server-only provider defaults/environment overrides. */
  environmentCredentials?(): Partial<CourierCredentials>;
  /** The provider validates the connection using its own documented API. */
  testConnection?(credentials: CourierCredentials): Promise<{ ok: boolean; message: string }>;
  book?(credentials: CourierCredentials, request: CourierBookingRequest): Promise<CourierBookingResult>;
  bookBulk?(credentials: CourierCredentials, requests: CourierBookingRequest[]): Promise<CourierBulkBookingResult[]>;
  cancel?(credentials: CourierCredentials, consignment: { consignmentId: string | null; trackingCode: string | null }): Promise<CourierCancelResult>;
  track?(credentials: CourierCredentials, consignment: { consignmentId: string | null; trackingCode: string | null; invoice?: string | null; bookedAt?: string }): Promise<CourierTrackingSnapshot>;
  verifyWebhook?(input: { headers: Headers; rawBody: string; credentials: CourierCredentials }): boolean;
  parseWebhook?(payload: unknown): CourierWebhookEvent | null;
  webhookConfigured?(credentials: CourierCredentials): boolean;
  sanitizeWebhookEvent?(event: CourierWebhookEvent, credentials: CourierCredentials): CourierWebhookEvent;
  listPayments?(credentials: CourierCredentials, options?: CourierPaymentListOptions): Promise<CourierPaymentSummary[]>;
  fetchPayment?(credentials: CourierCredentials, paymentId: string): Promise<CourierPaymentSnapshot>;
  normalizePaymentId?(paymentId: string): string;
  fraudCheck?(credentials: CourierCredentials, phone: string): Promise<CourierFraudCheck>;
  getBalance?(credentials: CourierCredentials): Promise<unknown>;
  getParcelStates?(credentials: CourierCredentials): Promise<unknown>;
  getParcelsByState?(credentials: CourierCredentials, state: string, options?: CourierPageOptions): Promise<unknown>;
  getStats?(credentials: CourierCredentials, query?: Record<string, string>): Promise<unknown>;
  createPickupRequest?(credentials: CourierCredentials, request: CourierPickupRequest): Promise<unknown>;
  createReturnRequest?(credentials: CourierCredentials, request: CourierReturnRequest): Promise<unknown>;
  getReturnRequests?(credentials: CourierCredentials, options?: CourierPageOptions): Promise<unknown>;
  getReturnRequest?(credentials: CourierCredentials, id: string | number): Promise<unknown>;
  getPoliceStations?(credentials: CourierCredentials, forceRefresh?: boolean): Promise<unknown>;
}
