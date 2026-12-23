import 'server-only';

/**
 * SSLCommerz session + validation client.
 *
 * Implements the documented SSLCommerz developer API against their sandbox /
 * production hosts:
 *   1. POST /gwprocess/v4/api.php            — create a hosted checkout session
 *   2. POST /validator/api/validationserverAPI.php — server-side validation
 *      of an IPN/callback (val_id) — the ONLY accepted proof of payment
 *   3. POST /validator/api/merchantTransIDvalidationAPI.php — transaction
 *      query used for verification/reconciliation.
 *
 * The fetch implementation is injectable so unit/integration tests can stub
 * the network. Browser redirect parameters are NEVER trusted as payment proof:
 * every completion path re-validates with the provider here, checking amount,
 * currency (BDT), transaction id and status.
 */

export type SslcommerzEnvironment = 'SANDBOX' | 'PRODUCTION';

export type SslcommerzCredentials = { storeId: string; storePassword: string; environment: SslcommerzEnvironment };

export type SslcommerzSessionRequest = {
  totalAmount: string; // e.g. "1250.00"
  currency: 'BDT';
  transactionId: string; // unique per attempt (our payment row id)
  successUrl: string;
  failUrl: string;
  cancelUrl: string;
  ipnUrl: string;
  customerName: string;
  customerEmail?: string | null;
  customerPhone: string;
  customerAddress: string;
  customerCity: string;
  customerPostcode?: string | null;
  productName: string;
};

export type SslcommerzSession = { ok: true; gatewayPageUrl: string; sessionKey: string } | { ok: false; reason: string };

export type SslcommerzValidation = {
  ok: boolean;
  status: string; // VALID | VALIDATED | INVALID_TRANSACTION | FAILED | CANCELLED ...
  tranId: string | null;
  valId: string | null;
  amount: string | null;
  currency: string | null;
  cardType: string | null;
  raw: Record<string, unknown>;
};

export type FetchLike = (input: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

export function sslcommerzBaseUrl(environment: SslcommerzEnvironment): string {
  return environment === 'PRODUCTION' ? 'https://securepay.sslcommerz.com' : 'https://sandbox.sslcommerz.com';
}

async function postForm(fetchImpl: FetchLike, url: string, fields: Record<string, string>): Promise<Record<string, unknown>> {
  const body = new URLSearchParams(fields).toString();
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  const text = await response.text();
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return { failedreason: `Unexpected gateway response (HTTP ${response.status})` };
  }
}

/** Creates a hosted checkout session; the browser is redirected to GatewayPageURL. */
export async function createSslcommerzSession(
  credentials: SslcommerzCredentials,
  request: SslcommerzSessionRequest,
  fetchImpl: FetchLike = fetch as unknown as FetchLike,
): Promise<SslcommerzSession> {
  const base = sslcommerzBaseUrl(credentials.environment);
  const result = await postForm(fetchImpl, `${base}/gwprocess/v4/api.php`, {
    store_id: credentials.storeId,
    store_passwd: credentials.storePassword,
    total_amount: request.totalAmount,
    currency: request.currency,
    tran_id: request.transactionId,
    success_url: request.successUrl,
    fail_url: request.failUrl,
    cancel_url: request.cancelUrl,
    ipn_url: request.ipnUrl,
    emi_option: '0',
    cus_name: request.customerName,
    cus_email: request.customerEmail || 'customer@example.com',
    cus_phone: request.customerPhone,
    cus_add1: request.customerAddress,
    cus_city: request.customerCity,
    ...(request.customerPostcode ? { cus_postcode: request.customerPostcode } : {}),
    cus_country: 'Bangladesh',
    shipping_method: 'NO',
    num_of_item: '1',
    product_name: request.productName,
    product_category: 'Ecommerce',
    product_profile: 'general',
  });
  const status = String(result.status ?? '').toUpperCase();
  if (status === 'SUCCESS' && typeof result.GatewayPageURL === 'string' && result.GatewayPageURL) {
    return { ok: true, gatewayPageUrl: result.GatewayPageURL, sessionKey: String(result.sessionkey ?? '') };
  }
  return { ok: false, reason: String(result.failedreason ?? 'The payment gateway rejected the session request.') };
}

/**
 * Server-side validation of an SSLCommerz payment (val_id from IPN/callback).
 * This is the authoritative proof — amount, currency, tran_id and status are
 * all returned so the caller can verify them against the stored payment.
 */
export async function validateSslcommerzPayment(
  credentials: SslcommerzCredentials,
  valId: string,
  fetchImpl: FetchLike = fetch as unknown as FetchLike,
): Promise<SslcommerzValidation> {
  const base = sslcommerzBaseUrl(credentials.environment);
  const query = new URLSearchParams({
    val_id: valId,
    store_id: credentials.storeId,
    store_passwd: credentials.storePassword,
    v: '1',
    format: 'json',
  });
  const response = await fetchImpl(`${base}/validator/api/validationserverAPI.php?${query.toString()}`, { method: 'GET' });
  const text = await response.text();
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(text) as Record<string, unknown>;
  } catch {
    raw = {};
  }
  return {
    ok: raw.status === 'VALID' || raw.status === 'VALIDATED',
    status: String(raw.status ?? 'UNKNOWN'),
    tranId: typeof raw.tran_id === 'string' ? raw.tran_id : null,
    valId: typeof raw.val_id === 'string' ? raw.val_id : valId,
    amount: raw.amount !== undefined && raw.amount !== null ? String(raw.amount) : null,
    currency: typeof raw.currency === 'string' ? raw.currency : null,
    cardType: typeof raw.card_type === 'string' ? raw.card_type : null,
    raw,
  };
}

/** Transaction-id query (reconciliation when the callback was lost). */
export async function querySslcommerzTransaction(
  credentials: SslcommerzCredentials,
  transactionId: string,
  fetchImpl: FetchLike = fetch as unknown as FetchLike,
): Promise<Record<string, unknown>> {
  const base = sslcommerzBaseUrl(credentials.environment);
  const query = new URLSearchParams({
    tran_id: transactionId,
    store_id: credentials.storeId,
    store_passwd: credentials.storePassword,
    format: 'json',
  });
  const response = await fetchImpl(`${base}/validator/api/merchantTransIDvalidationAPI.php?${query.toString()}`, { method: 'GET' });
  const text = await response.text();
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return {};
  }
}
