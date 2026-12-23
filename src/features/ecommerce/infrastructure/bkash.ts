import 'server-only';

import { randomUUID } from 'node:crypto';
import type { EcommercePaymentConfig } from '@prisma/client';
import { prisma } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';
import { decryptEcommerceSecret, encryptEcommerceSecret, sha256 } from '@/features/ecommerce/infrastructure/credentials';

const TOKEN_LEASE_MS = 60_000;
const TOKEN_EARLY_REFRESH_MS = 2 * 60_000;
const TOKEN_WINDOW_MS = 60 * 60_000;
const MAX_TOKEN_CALLS_PER_WINDOW = 2;
const BKA_SH_TIMEOUT_MS = 30_000;

export class BkashProviderError extends Error {
  constructor(message: string, readonly httpStatus: number | null = null) {
    super(message);
    this.name = 'BkashProviderError';
  }
}

/**
 * Which stored credentials a bKash operation uses. A plain string is the
 * site id (legacy site-level configuration); `{ storeId }` selects the
 * store-scoped configuration owned by a store. Resolved server-side by
 * `resolveBkashConfigRefForSite` — never from a request.
 */
export type BkashConfigRef = string | { storeId: string };

type BkashConfig = Pick<
  EcommercePaymentConfig,
  | 'bkashEnabled'
  | 'bkashEnvironment'
  | 'bkashAppKeyEncrypted'
  | 'bkashAppSecretEncrypted'
  | 'bkashUsernameEncrypted'
  | 'bkashPasswordEncrypted'
  | 'bkashAccessTokenEncrypted'
  | 'bkashRefreshTokenEncrypted'
  | 'bkashAccessTokenExpiresAt'
  | 'bkashRefreshTokenExpiresAt'
  | 'bkashTokenLeaseToken'
  | 'bkashTokenLeaseExpiresAt'
> & { siteId?: string; storeId?: string };

type TokenResponse = {
  statusCode?: string;
  id_token?: string;
  refresh_token?: string;
  expires_in?: string | number;
};

export type BkashPaymentResponse = {
  paymentId?: string;
  paymentID?: string;
  bkashURL?: string;
  bKashURL?: string;
  amount?: string | number;
  currency?: string;
  intent?: string;
  transactionStatus?: string;
  merchantInvoiceNumber?: string;
  merchantInvoice?: string;
  signature?: string;
  trxId?: string;
  trxID?: string;
  verificationStatus?: string;
  externalCode?: string;
  errorMessageEn?: string;
  statusCode?: string;
  statusMessage?: string;
};

export function bkashCredentialsConfigured(config: Pick<BkashConfig, 'bkashAppKeyEncrypted' | 'bkashAppSecretEncrypted' | 'bkashUsernameEncrypted' | 'bkashPasswordEncrypted'>) {
  return Boolean(config.bkashAppKeyEncrypted && config.bkashAppSecretEncrypted && config.bkashUsernameEncrypted && config.bkashPasswordEncrypted);
}

function apiBase(environment: EcommercePaymentConfig['bkashEnvironment']): string {
  return environment === 'PRODUCTION'
    ? 'https://tokenized.pay.bka.sh/v2/tokenized-checkout'
    : 'https://tokenized.sandbox.bka.sh/v2/tokenized-checkout';
}

function clearTokenLease(ref: BkashConfigRef, leaseToken: string) {
  const data = { bkashTokenLeaseToken: null, bkashTokenLeaseExpiresAt: null };
  return typeof ref === 'string'
    ? prisma.ecommercePaymentConfig.updateMany({ where: { siteId: ref, bkashTokenLeaseToken: leaseToken }, data })
    : prisma.storePaymentConfig.updateMany({ where: { storeId: ref.storeId, bkashTokenLeaseToken: leaseToken }, data });
}

function decryptRequired(value: string | null, name: string): string {
  if (!value) throw new BkashProviderError(`bKash ${name} is not configured.`);
  try {
    return decryptEcommerceSecret(value);
  } catch {
    throw new BkashProviderError('bKash credentials could not be decrypted. Check the Ecommerce encryption key.');
  }
}

async function reserveTokenCall(applicationKeyHash: string, environment: EcommercePaymentConfig['bkashEnvironment']): Promise<void> {
  await withTransaction(async (tx) => {
    const now = new Date();
    const cutoff = new Date(now.getTime() - TOKEN_WINDOW_MS);
    const reserved = await tx.$queryRaw<Array<{ callsInWindow: number }>>`
      INSERT INTO "EcommerceBkashTokenBudget" (
        "applicationKeyHash", "environment", "windowStartedAt", "callsInWindow", "updatedAt"
      ) VALUES (
        ${applicationKeyHash}, ${environment}::"EcommercePaymentEnvironment", ${now}, 1, ${now}
      )
      ON CONFLICT ("applicationKeyHash", "environment") DO UPDATE SET
        "windowStartedAt" = CASE
          WHEN "EcommerceBkashTokenBudget"."windowStartedAt" <= ${cutoff}
          THEN EXCLUDED."windowStartedAt"
          ELSE "EcommerceBkashTokenBudget"."windowStartedAt"
        END,
        "callsInWindow" = CASE
          WHEN "EcommerceBkashTokenBudget"."windowStartedAt" <= ${cutoff}
          THEN 1
          ELSE "EcommerceBkashTokenBudget"."callsInWindow" + 1
        END,
        "updatedAt" = EXCLUDED."updatedAt"
      WHERE "EcommerceBkashTokenBudget"."windowStartedAt" <= ${cutoff}
         OR "EcommerceBkashTokenBudget"."callsInWindow" < ${MAX_TOKEN_CALLS_PER_WINDOW}
      RETURNING "callsInWindow"
    `;
    if (!reserved.length) {
      throw new BkashProviderError('The bKash token endpoint rate limit is reached. Retry after the current hour window.');
    }
  });
}

async function requestToken(config: BkashConfig, refreshToken?: string): Promise<{ accessToken: string; refreshToken: string; expiresAt: Date; refreshExpiresAt: Date }> {
  const appKey = decryptRequired(config.bkashAppKeyEncrypted, 'app key');
  const appSecret = decryptRequired(config.bkashAppSecretEncrypted, 'app secret');
  const username = decryptRequired(config.bkashUsernameEncrypted, 'username');
  const password = decryptRequired(config.bkashPasswordEncrypted, 'password');
  await reserveTokenCall(sha256(appKey), config.bkashEnvironment);
  const endpoint = refreshToken ? 'auth/refresh-token' : 'auth/grant-token';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), BKA_SH_TIMEOUT_MS);
  try {
    const response = await fetch(`${apiBase(config.bkashEnvironment)}/${endpoint}`, {
      method: 'POST',
      headers: { username, password, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ app_key: appKey, app_secret: appSecret, ...(refreshToken ? { refresh_token: refreshToken } : {}) }),
      cache: 'no-store',
      redirect: 'error',
      signal: controller.signal,
    });
    const payload = await response.json().catch(() => null) as TokenResponse | null;
    if (!response.ok || !payload || payload.statusCode !== '0000' || !payload.id_token || !payload.refresh_token) {
      throw new BkashProviderError(`bKash token authorization failed${response.status ? ` (HTTP ${response.status})` : ''}.`, response.status || null);
    }
    const seconds = Number(payload.expires_in ?? 3600);
    if (!Number.isFinite(seconds) || seconds < 60 || seconds > 24 * 60 * 60) throw new BkashProviderError('bKash returned an invalid token lifetime.');
    const now = Date.now();
    return {
      accessToken: payload.id_token,
      refreshToken: payload.refresh_token,
      expiresAt: new Date(now + seconds * 1000),
      // The bKash Developer Guide states refresh tokens expire after 30 days.
      refreshExpiresAt: new Date(now + 30 * 24 * 60 * 60_000),
    };
  } catch (error) {
    if (error instanceof BkashProviderError) throw error;
    throw new BkashProviderError('bKash token authorization timed out or could not connect.');
  } finally {
    clearTimeout(timer);
  }
}

async function freshConfig(ref: BkashConfigRef): Promise<BkashConfig> {
  if (typeof ref === 'string') {
    const config = await prisma.ecommercePaymentConfig.findUnique({ where: { siteId: ref } });
    if (!config || !bkashCredentialsConfigured(config)) throw new BkashProviderError('Complete all four bKash credentials before using the integration.');
    return config;
  }
  const config = await prisma.storePaymentConfig.findUnique({ where: { storeId: ref.storeId } });
  if (!config || !bkashCredentialsConfigured(config)) throw new BkashProviderError('Complete all four bKash credentials before using the integration.');
  return { ...config, bkashEnvironment: config.environment, storeId: ref.storeId };
}

async function acquireToken(ref: BkashConfigRef, waitCount = 0, forceRefresh = false): Promise<{ config: BkashConfig; accessToken: string }> {
  const current = await freshConfig(ref);
  const now = Date.now();
  if (!forceRefresh && current.bkashAccessTokenEncrypted && current.bkashAccessTokenExpiresAt && current.bkashAccessTokenExpiresAt.getTime() > now + TOKEN_EARLY_REFRESH_MS) {
    return { config: current, accessToken: decryptRequired(current.bkashAccessTokenEncrypted, 'access token') };
  }

  const leaseToken = randomUUID();
  const leaseWhere = { OR: [{ bkashTokenLeaseExpiresAt: null }, { bkashTokenLeaseExpiresAt: { lte: new Date() } }] };
  const leaseData = { bkashTokenLeaseToken: leaseToken, bkashTokenLeaseExpiresAt: new Date(now + TOKEN_LEASE_MS) };
  const locked = typeof ref === 'string'
    ? await prisma.ecommercePaymentConfig.updateMany({ where: { siteId: ref, ...leaseWhere }, data: leaseData })
    : await prisma.storePaymentConfig.updateMany({ where: { storeId: ref.storeId, ...leaseWhere }, data: leaseData });
  if (!locked.count) {
    if (waitCount >= 20) throw new BkashProviderError('bKash authorization is being refreshed. Retry shortly.');
    await new Promise((resolve) => setTimeout(resolve, 200));
    return acquireToken(ref, waitCount + 1, forceRefresh);
  }

  try {
    const latest = await freshConfig(ref);
    const latestNow = Date.now();
    if (!forceRefresh && latest.bkashAccessTokenEncrypted && latest.bkashAccessTokenExpiresAt && latest.bkashAccessTokenExpiresAt.getTime() > latestNow + TOKEN_EARLY_REFRESH_MS) {
      return { config: latest, accessToken: decryptRequired(latest.bkashAccessTokenEncrypted, 'access token') };
    }
    const refreshToken = latest.bkashRefreshTokenEncrypted && latest.bkashRefreshTokenExpiresAt && latest.bkashRefreshTokenExpiresAt.getTime() > latestNow
      ? decryptRequired(latest.bkashRefreshTokenEncrypted, 'refresh token')
      : undefined;
    const issued = await requestToken(latest, refreshToken);
    const tokenData = {
      bkashAccessTokenEncrypted: encryptEcommerceSecret(issued.accessToken),
      bkashRefreshTokenEncrypted: encryptEcommerceSecret(issued.refreshToken),
      bkashAccessTokenExpiresAt: issued.expiresAt,
      bkashRefreshTokenExpiresAt: issued.refreshExpiresAt,
      bkashTokenLeaseToken: null,
      bkashTokenLeaseExpiresAt: null,
    };
    const saved = typeof ref === 'string'
      ? await prisma.ecommercePaymentConfig.updateMany({ where: { siteId: ref, bkashTokenLeaseToken: leaseToken }, data: tokenData })
      : await prisma.storePaymentConfig.updateMany({ where: { storeId: ref.storeId, bkashTokenLeaseToken: leaseToken }, data: tokenData });
    if (saved.count !== 1) throw new BkashProviderError('bKash authorization state changed while refreshing. Retry shortly.');
    return { config: latest, accessToken: issued.accessToken };
  } catch (error) {
    await clearTokenLease(ref, leaseToken).catch(() => undefined);
    throw error;
  } finally {
    await clearTokenLease(ref, leaseToken).catch(() => undefined);
  }
}

async function paymentRequest(config: BkashConfig, accessToken: string, path: string, body: Record<string, unknown>): Promise<BkashPaymentResponse> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), BKA_SH_TIMEOUT_MS);
  try {
    const appKey = decryptRequired(config.bkashAppKeyEncrypted, 'app key');
    const response = await fetch(`${apiBase(config.bkashEnvironment)}/${path}`, {
      method: 'POST',
      headers: { authorization: accessToken, 'x-app-key': appKey, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(body),
      cache: 'no-store',
      redirect: 'error',
      signal: controller.signal,
    });
    const payload = await response.json().catch(() => null) as BkashPaymentResponse | null;
    if (!response.ok || !payload) throw new BkashProviderError(`bKash payment API failed${response.status ? ` (HTTP ${response.status})` : ''}.`, response.status || null);
    if (payload.externalCode || payload.statusCode && payload.statusCode !== '0000') {
      throw new BkashProviderError('bKash did not accept the payment request.', response.status || null);
    }
    return payload;
  } catch (error) {
    if (error instanceof BkashProviderError) throw error;
    throw new BkashProviderError('bKash payment API timed out or could not connect.');
  } finally {
    clearTimeout(timer);
  }
}

export async function testBkashCredentials(ref: BkashConfigRef) {
  await acquireToken(ref, 0, true);
  return { authenticated: true, test: true, paymentCreated: false, message: 'bKash credentials verified with a token grant or refresh. No payment was created or charged.' };
}

export async function createBkashProviderPayment(input: {
  siteId: string;
  configRef?: BkashConfigRef;
  payerReference: string;
  callbackURL: string;
  amount: string;
  merchantInvoiceNumber: string;
}) {
  const { config, accessToken } = await acquireToken(input.configRef ?? input.siteId);
  return paymentRequest(config, accessToken, 'payment/create', {
    payerReference: input.payerReference,
    callbackURL: input.callbackURL,
    amount: input.amount,
    currency: 'BDT',
    intent: 'sale',
    merchantInvoiceNumber: input.merchantInvoiceNumber,
  });
}

export async function executeBkashProviderPayment(siteId: string, paymentId: string, configRef?: BkashConfigRef) {
  const { config, accessToken } = await acquireToken(configRef ?? siteId);
  return paymentRequest(config, accessToken, 'payment/execute', { paymentId });
}

export async function queryBkashProviderPayment(siteId: string, paymentId: string, configRef?: BkashConfigRef) {
  const { config, accessToken } = await acquireToken(configRef ?? siteId);
  return paymentRequest(config, accessToken, 'query/payment', { paymentId });
}

export function isValidBkashRedirectUrl(value: string, environment: EcommercePaymentConfig['bkashEnvironment']): boolean {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.hash) return false;
    const expectedHost = environment === 'SANDBOX' ? 'sandbox.payment.bkash.com' : 'payment.bkash.com';
    return url.hostname.toLowerCase() === expectedHost;
  } catch {
    return false;
  }
}
