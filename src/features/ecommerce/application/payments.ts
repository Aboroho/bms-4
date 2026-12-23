import 'server-only';

import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { EcommercePayment, Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';
import { ConflictError, ForbiddenError, IntegrationError, NotFoundError, ValidationError } from '@/lib/errors';
import { dec, type DecimalValue } from '@/lib/money';
import { recordEcommerceOnlinePayment } from '@/features/orders/server';
import { enqueueEcommercePurchaseEventForSite } from '@/features/ecommerce/application/event-tracking';
import { placeEcommerceOrder } from '@/features/ecommerce/application/workflows/place-order';
import { stableEcommercePurchaseEventId } from '@/features/ecommerce/domain/purchase-event';
import type { EcommerceApiContext } from '@/features/ecommerce/infrastructure/credentials';
import type { EcommerceBkashCheckoutInput } from '@/features/ecommerce/schemas/ecommerce.schema';
import {
  BkashProviderError,
  bkashCredentialsConfigured,
  isValidBkashRedirectUrl,
  type BkashPaymentResponse,
} from '@/features/ecommerce/infrastructure/bkash';
import { decryptEcommerceSecret, encryptEcommerceSecret, sha256 } from '@/features/ecommerce/infrastructure/credentials';
import { resolveBkashConfigRefForSite, resolveEffectivePaymentConfig } from '@/features/ecommerce/application/store-payments';
import type { BkashConfigRef } from '@/features/ecommerce/infrastructure/bkash';

import { recordActivity } from '@/lib/activity';
import { getEcommercePaymentProviderAdapter } from '@/features/ecommerce/infrastructure/payment-provider';
import { can } from '@/lib/auth/authorize';
import type { SessionUser } from '@/lib/auth/session';

const PAYMENT_TTL_MS = 15 * 60_000;
const PAYMENT_REFERENCE_PREFIX = 'EC-';

function bkashProvider() {
  const provider = getEcommercePaymentProviderAdapter('BKASH');
  if (!provider) throw new IntegrationError('The configured online payment provider is not implemented.');
  return provider;
}

type CustomerIdentity = Parameters<typeof placeEcommerceOrder>[3];
type CheckoutPayload = EcommerceBkashCheckoutInput;
type PaymentSummary = Pick<EcommercePayment, 'id' | 'status' | 'providerPaymentId' | 'redirectUrlEncrypted' | 'returnOrigin' | 'returnPath' | 'expiresAt' | 'callbackSignatureHash' | 'merchantInvoiceNumber' | 'amount' | 'siteId' | 'orderId'>;

function expectedStorefrontOrigin(context: EcommerceApiContext): string {
  if (!context.site.publicBaseUrl) throw new ValidationError('Configure the site HTTPS storefront URL before enabling bKash checkout.');
  try {
    const url = new URL(context.site.publicBaseUrl);
    if (url.protocol !== 'https:' || url.username || url.password) throw new Error('invalid');
    return url.origin;
  } catch {
    throw new ValidationError('The configured storefront URL is invalid.');
  }
}

function safeReturnUrl(returnUrl: string, context: EcommerceApiContext): { origin: string; path: string } {
  let parsed: URL;
  try { parsed = new URL(returnUrl); }
  catch { throw new ValidationError('The bKash return URL must be an absolute HTTPS URL.'); }
  const origin = expectedStorefrontOrigin(context);
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.hash || parsed.origin !== origin) {
    throw new ValidationError('The bKash return URL must use this site’s configured HTTPS storefront origin and cannot contain credentials or a fragment.');
  }
  const path = `${parsed.pathname}${parsed.search}`;
  let resolved: URL;
  try { resolved = new URL(path, origin); }
  catch { throw new ValidationError('The bKash return path is invalid.'); }
  if (path.length > 500 || !path.startsWith('/') || resolved.origin !== origin) {
    throw new ValidationError('The bKash return path must remain on the configured storefront origin and be at most 500 characters.');
  }
  return { origin, path };
}

function getCallbackOrigin(requestUrl: string): string {
  let url: URL;
  try { url = new URL(requestUrl); }
  catch { throw new ValidationError('The payment callback host is invalid.'); }
  if (url.protocol !== 'https:' || url.username || url.password) {
    throw new ValidationError('bKash callbacks require the public HTTPS API origin.');
  }
  return url.origin;
}

function decryptRedirect(value: string | null): string | null {
  if (!value) return null;
  try { return decryptEcommerceSecret(value); }
  catch { throw new IntegrationError('The stored bKash redirect cannot be decrypted. Check the Ecommerce encryption key.'); }
}

function constantTimeHashMatch(expectedHash: string | null, candidate: string | null): boolean {
  if (!expectedHash || !candidate) return false;
  const expected = Buffer.from(expectedHash, 'hex');
  const actual = Buffer.from(sha256(candidate), 'hex');
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

function providerPaymentId(response: BkashPaymentResponse): string | null {
  const value = response.paymentId ?? response.paymentID;
  return typeof value === 'string' && value.length > 0 && value.length <= 120 ? value : null;
}

function providerInvoice(response: BkashPaymentResponse): string | null {
  const value = response.merchantInvoiceNumber ?? response.merchantInvoice;
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function providerTransactionId(response: BkashPaymentResponse): string | null {
  const value = response.trxId ?? response.trxID;
  return typeof value === 'string' && value.length > 0 && value.length <= 80 ? value : null;
}

function responseMatchesPayment(payment: { providerPaymentId: string | null; merchantInvoiceNumber: string; amount: DecimalValue }, response: BkashPaymentResponse): boolean {
  const id = providerPaymentId(response);
  const invoice = providerInvoice(response);
  const amount = response.amount;
  if (!id || id !== payment.providerPaymentId || invoice !== payment.merchantInvoiceNumber || amount === undefined) return false;
  if (String(response.currency ?? '').toUpperCase() !== 'BDT') return false;
  if (response.intent && response.intent.toLowerCase() !== 'sale') return false;
  try { return dec(String(amount)).equals(dec(payment.amount)); }
  catch { return false; }
}

function successfulResultMatchesPayment(payment: PaymentSummary, response: BkashPaymentResponse): response is BkashPaymentResponse & { transactionStatus: 'Completed' } {
  return response.transactionStatus === 'Completed' && responseMatchesPayment(payment, response) && Boolean(providerTransactionId(response));
}

function paymentStatusRedirect(payment: Pick<PaymentSummary, 'id' | 'returnOrigin' | 'returnPath'>, status: string): Response {
  try {
    const origin = new URL(payment.returnOrigin);
    const destination = new URL(payment.returnPath, origin);
    if (origin.protocol !== 'https:' || origin.origin !== payment.returnOrigin || destination.origin !== origin.origin) throw new Error('unsafe return URL');
    destination.searchParams.set('ecommercePaymentId', payment.id);
    destination.searchParams.set('ecommercePaymentStatus', status.toLowerCase());
    const response = Response.redirect(destination, 303);
    response.headers.set('cache-control', 'no-store');
    response.headers.set('referrer-policy', 'no-referrer');
    return response;
  } catch {
    // The safe JSON fallback below keeps callback failures from becoming an open redirect.
  }
  return Response.json({ paymentId: payment.id, status: status.toLowerCase() }, {
    status: status === 'PAID' ? 200 : 202,
    headers: { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' },
  });
}

async function markPaymentReview(paymentId: string, safeMessage: string): Promise<void> {
  await prisma.ecommercePayment.updateMany({
    where: { id: paymentId, status: { not: 'PAID' } },
    data: { status: 'REVIEW', lastError: safeMessage },
  });
}

async function saveVerifiedPayment(payment: PaymentSummary, response: BkashPaymentResponse): Promise<boolean> {
  if (!successfulResultMatchesPayment(payment, response)) {
    await markPaymentReview(payment.id, 'Provider verification details did not match the stored invoice, amount, currency, and payment ID.');
    return false;
  }

  const transactionId = providerTransactionId(response)!;
  try {
    await withTransaction(async (tx) => {
      const current = await tx.ecommercePayment.findUnique({
        where: { id: payment.id },
        select: { id: true, siteId: true, orderId: true, status: true, amount: true, providerPaymentId: true, merchantInvoiceNumber: true },
      });
      if (!current) throw new NotFoundError('Ecommerce payment');
      if (current.status === 'PAID') return;
      if (!responseMatchesPayment(current, response)) throw new ConflictError('The provider payment no longer matches this Ecommerce order.');

      await recordEcommerceOnlinePayment(null, {
        siteId: current.siteId,
        orderId: current.orderId,
        amount: String(response.amount),
        provider: 'BKASH',
        transactionId,
      }, tx);
      await tx.ecommercePayment.update({
        where: { id: current.id },
        data: { status: 'PAID', providerTransactionId: transactionId, verifiedAt: new Date(), lastError: null },
      });
    });
  } catch (error) {
    if (error instanceof ConflictError || error instanceof ValidationError) {
      await markPaymentReview(payment.id, 'Provider reported completion, but BMS payment reconciliation needs review.');
      return false;
    }
    throw error;
  }

  try {
    await enqueueEcommercePurchaseEventForSite(payment.siteId, payment.orderId, stableEcommercePurchaseEventId(payment.orderId));
  } catch (error) {
    console.error('[ecommerce-tracking] Verified bKash Purchase enqueue failed', error instanceof Error ? error.name : 'UnknownError');
  }
  return true;
}

async function queryProvider(payment: PaymentSummary): Promise<BkashPaymentResponse | null> {
  if (!payment.providerPaymentId) return null;
  try {
    const configRef = await resolveBkashConfigRefForSite(payment.siteId);
    return await bkashProvider().queryPayment(payment.siteId, payment.providerPaymentId, configRef);
  }
  catch { return null; }
}

export async function startEcommerceBkashCheckout(
  context: EcommerceApiContext,
  requestUrl: string,
  input: CheckoutPayload,
  idempotencyKey: string,
  customer?: CustomerIdentity | null,
) {
  if (context.isTest) throw new ValidationError('bKash checkout is unavailable for temporary playground credentials.');
  const { returnUrl, ...orderInput } = input;
  const { origin: returnOrigin, path: returnPath } = safeReturnUrl(returnUrl, context);
  // Store-scoped payment resolution: the site uses its order-creation store's
  // payment configuration, with the preserved legacy site config as fallback.
  const effective = await resolveEffectivePaymentConfig(context);
  if (!effective.bkash.enabled) {
    throw new ValidationError('bKash checkout is not enabled and fully configured for this storefront.');
  }
  const bkashEnvironment = effective.bkash.environment;
  const configRef: BkashConfigRef = effective.bkash.source === 'STORE' && effective.sourceStore ? { storeId: effective.sourceStore.id } : context.siteId;
  const callbackOrigin = getCallbackOrigin(requestUrl);
  const order = await placeEcommerceOrder(context, orderInput, idempotencyKey, customer, { allowPendingBkash: true, deferPurchaseTracking: true });

  const existing = await prisma.ecommercePayment.findUnique({ where: { siteId_orderId: { siteId: context.siteId, orderId: order.id } } });
  if (existing) {
    if (existing.status === 'PENDING' && existing.redirectUrlEncrypted) {
      const paymentToken = randomBytes(32).toString('base64url');
      const updated = await prisma.ecommercePayment.updateMany({
        where: { id: existing.id, status: 'PENDING' },
        data: { statusTokenHash: sha256(paymentToken) },
      });
      if (updated.count === 1) {
        return {
          order,
          payment: {
            id: existing.id,
            provider: 'BKASH' as const,
            status: 'PENDING' as const,
            redirectUrl: decryptRedirect(existing.redirectUrlEncrypted),
            paymentToken,
            expiresAt: existing.expiresAt.toISOString(),
          },
        };
      }
      throw new ConflictError('This payment is being updated. Retry shortly.');
    }
    if (existing.status === 'PAID') {
      return { order, payment: { id: existing.id, provider: 'BKASH' as const, status: 'PAID' as const, redirectUrl: null, paymentToken: null, expiresAt: existing.expiresAt.toISOString() } };
    }
    throw new ConflictError('This order already has a bKash payment attempt. Check its status before starting another checkout.');
  }

  const paymentToken = randomBytes(32).toString('base64url');
  const callbackState = randomBytes(32).toString('base64url');
  const invoice = `${PAYMENT_REFERENCE_PREFIX}${sha256(order.id).slice(0, 32)}`;
  const expiresAt = new Date(Date.now() + PAYMENT_TTL_MS);
  const callbackURL = new URL('/api/ecommerce/v1/payments/bkash/callback', callbackOrigin);
  callbackURL.searchParams.set('state', callbackState);

  let payment: PaymentSummary;
  try {
    payment = await prisma.ecommercePayment.create({
      data: {
        siteId: context.siteId,
        orderId: order.id,
        provider: 'BKASH',
        status: 'INITIATING',
        amount: order.customerCollectable,
        currency: 'BDT',
        merchantInvoiceNumber: invoice,
        callbackStateHash: sha256(callbackState),
        statusTokenHash: sha256(paymentToken),
        returnOrigin,
        returnPath,
        expiresAt,
      },
    });
  } catch (error) {
    const raced = await prisma.ecommercePayment.findUnique({ where: { siteId_orderId: { siteId: context.siteId, orderId: order.id } } });
    if (raced?.status === 'PENDING' && raced.redirectUrlEncrypted) {
      throw new ConflictError('A bKash checkout is already being created for this order. Retry shortly.');
    }
    throw error;
  }

  try {
    const provider = await bkashProvider().createPayment({
      siteId: context.siteId,
      configRef,
      payerReference: customer?.phone ?? input.customerPhone,
      callbackURL: callbackURL.toString(),
      amount: String(order.customerCollectable),
      merchantInvoiceNumber: invoice,
    });
    const paymentId = providerPaymentId(provider);
    const redirectUrl = provider.bkashURL ?? provider.bKashURL;
    if (
      !paymentId || !redirectUrl || !isValidBkashRedirectUrl(redirectUrl, bkashEnvironment) ||
      !provider.signature || !responseMatchesPayment({
        providerPaymentId: paymentId,
        merchantInvoiceNumber: invoice,
        amount: String(order.customerCollectable),
      }, provider) || provider.transactionStatus !== 'Initiated'
    ) {
      await markPaymentReview(payment.id, 'bKash returned an incomplete or mismatched payment initialization response.');
      throw new IntegrationError('bKash returned a payment response that could not be safely verified. Check this order’s payment status before retrying.');
    }

    const saved = await prisma.ecommercePayment.updateMany({
      where: { id: payment.id, status: 'INITIATING' },
      data: {
        status: 'PENDING',
        providerPaymentId: paymentId,
        callbackSignatureHash: sha256(provider.signature),
        redirectUrlEncrypted: encryptEcommerceSecret(redirectUrl),
      },
    });
    if (saved.count !== 1) {
      await markPaymentReview(payment.id, 'bKash payment state changed during checkout initialization.');
      throw new IntegrationError('bKash checkout could not be safely finalized. Check this order’s payment status before retrying.');
    }

    return {
      order,
      payment: { id: payment.id, provider: 'BKASH' as const, status: 'PENDING' as const, redirectUrl, paymentToken, expiresAt: expiresAt.toISOString() },
    };
  } catch (error) {
    if (!(error instanceof IntegrationError)) await markPaymentReview(payment.id, 'bKash initialization did not return a verifiable response. Do not retry this provider payment automatically.');
    if (error instanceof IntegrationError || error instanceof ValidationError) throw error;
    if (error instanceof BkashProviderError) throw new IntegrationError('bKash checkout could not be confirmed. Check payment status before retrying.');
    throw new IntegrationError('bKash checkout could not be confirmed. Check payment status before retrying.');
  }
}

export async function completeEcommerceBkashCallback(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const state = url.searchParams.get('state') ?? '';
  const paymentIdFromProvider = url.searchParams.get('paymentID') ?? url.searchParams.get('paymentId') ?? '';
  const callbackStatus = (url.searchParams.get('status') ?? '').toLowerCase();
  const signature = url.searchParams.get('signature');
  if (!/^[A-Za-z0-9_-]{40,64}$/.test(state)) return Response.json({ error: 'Invalid callback state.' }, { status: 400, headers: { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } });

  const payment = await prisma.ecommercePayment.findUnique({
    where: { callbackStateHash: sha256(state) },
  });
  if (!payment || !paymentIdFromProvider || payment.providerPaymentId !== paymentIdFromProvider) {
    return Response.json({ error: 'Payment callback not found.' }, { status: 404, headers: { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } });
  }
  const summary: PaymentSummary = payment;
  if (!constantTimeHashMatch(payment.callbackSignatureHash, signature)) {
    return paymentStatusRedirect(summary, 'PENDING');
  }
  if (payment.status === 'PAID') return paymentStatusRedirect(summary, 'PAID');

  let verified: BkashPaymentResponse | null = null;
  if (callbackStatus === 'success') {
    try {
      const configRef = await resolveBkashConfigRefForSite(payment.siteId);
      verified = await bkashProvider().executePayment(payment.siteId, paymentIdFromProvider, configRef);
    }
    catch { verified = null; }
    if (!successfulResultMatchesPayment(summary, verified ?? {})) verified = await queryProvider(summary);
  } else if (callbackStatus === 'failure' || callbackStatus === 'cancel') {
    verified = await queryProvider(summary);
  } else {
    return paymentStatusRedirect(summary, 'PENDING');
  }

  if (verified && successfulResultMatchesPayment(summary, verified)) {
    const settled = await saveVerifiedPayment(summary, verified);
    return paymentStatusRedirect(summary, settled ? 'PAID' : 'REVIEW');
  }

  if (
    verified && callbackStatus !== 'success' && responseMatchesPayment(summary, verified) &&
    verified.transactionStatus === 'Initiated'
  ) {
    const status = callbackStatus === 'cancel' ? 'CANCELLED' : 'FAILED';
    await prisma.ecommercePayment.updateMany({
      where: { id: payment.id, status: { in: ['INITIATING', 'PENDING', 'VERIFYING', 'REVIEW'] } },
      data: { status, lastError: null },
    });
    await prisma.ecommerceOrder.updateMany({ where: { orderId: payment.orderId, siteId: payment.siteId, paymentStatus: { not: 'PAID' } }, data: { paymentStatus: status } });
    return paymentStatusRedirect(summary, status);
  }

  await markPaymentReview(payment.id, 'bKash callback could not be reconciled with a final provider status.');
  return paymentStatusRedirect(summary, 'REVIEW');
}

export async function getEcommerceBkashPaymentStatus(
  context: EcommerceApiContext,
  input: { paymentId: string; paymentToken: string },
) {
  if (context.isTest) throw new ValidationError('bKash payment status is unavailable for temporary playground credentials.');
  const payment = await prisma.ecommercePayment.findFirst({
    where: { id: input.paymentId, siteId: context.siteId, statusTokenHash: sha256(input.paymentToken) },
    include: { order: { include: { order: { select: { code: true } } } } },
  });
  if (!payment) throw new NotFoundError('Ecommerce payment');

  let status = payment.status;
  if (['PENDING', 'VERIFYING', 'REVIEW'].includes(status) && payment.providerPaymentId) {
    const response = await queryProvider(payment);
    if (response && successfulResultMatchesPayment(payment, response)) {
      await saveVerifiedPayment(payment, response);
      status = (await prisma.ecommercePayment.findUnique({ where: { id: payment.id }, select: { status: true } }))?.status ?? 'REVIEW';
    } else if (response && response.transactionStatus === 'Initiated' && !responseMatchesPayment(payment, response)) {
      await markPaymentReview(payment.id, 'bKash status response did not match the stored invoice, amount, currency, and payment ID.');
      status = 'REVIEW';
    }
  }

  return {
    paymentId: payment.id,
    status,
    orderCode: payment.order.order.code,
    expiresAt: payment.expiresAt.toISOString(),
    verifiedAt: payment.verifiedAt?.toISOString() ?? null,
  };
}

export async function listEcommercePaymentMethods(context: EcommerceApiContext) {
  // Store-scoped (§10): methods come from the order-creation store's payment
  // configuration (legacy site config preserved as documented fallback).
  const effective = await resolveEffectivePaymentConfig(context);
  const methods: Array<{ id: 'COD' | 'BKASH' | 'SSLCOMMERZ'; name: string; enabled: true }> = [];
  if (effective.codEnabled) methods.push({ id: 'COD', name: 'Cash on delivery', enabled: true });
  if (effective.bkash.enabled) methods.push({ id: 'BKASH', name: 'bKash', enabled: true });
  if (effective.sslcommerz.enabled) methods.push({ id: 'SSLCOMMERZ', name: 'SSLCommerz (cards & mobile banking)', enabled: true });
  return { currency: 'BDT', methods };
}

export type EcommercePaymentSettingsView = {
  siteId: string;
  codEnabled: boolean;
  bkash: {
    enabled: boolean;
    environment: 'SANDBOX' | 'PRODUCTION';
    credentialsConfigured: boolean;
    appKeyConfigured: boolean;
    appSecretConfigured: boolean;
    usernameConfigured: boolean;
    passwordConfigured: boolean;
  };
};

export async function getEcommercePaymentSettings(user: SessionUser, siteId: string): Promise<EcommercePaymentSettingsView> {
  if (!user.isSuperAdmin && !can(user, 'ecommerce.manage')) throw new ForbiddenError('You do not have permission to view Ecommerce payment settings.');
  const site = await prisma.ecommerceSite.findUnique({
    where: { id: siteId },
    select: { id: true, configuration: { select: { codEnabled: true } }, paymentConfig: true },
  });
  if (!site) throw new NotFoundError('Ecommerce site');
  const config = site.paymentConfig;
  return {
    siteId,
    codEnabled: site.configuration?.codEnabled ?? true,
    bkash: {
      enabled: config?.bkashEnabled ?? false,
      environment: config?.bkashEnvironment ?? 'SANDBOX',
      credentialsConfigured: Boolean(config && bkashCredentialsConfigured(config)),
      appKeyConfigured: Boolean(config?.bkashAppKeyEncrypted),
      appSecretConfigured: Boolean(config?.bkashAppSecretEncrypted),
      usernameConfigured: Boolean(config?.bkashUsernameEncrypted),
      passwordConfigured: Boolean(config?.bkashPasswordEncrypted),
    },
  };
}

export async function updateEcommercePaymentSettings(
  user: SessionUser,
  input: {
    siteId: string;
    codEnabled: boolean;
    bkash: {
      enabled: boolean;
      environment: 'SANDBOX' | 'PRODUCTION';
      appKey?: string;
      appSecret?: string;
      username?: string;
      password?: string;
      clearCredentials?: boolean;
    };
  },
): Promise<EcommercePaymentSettingsView> {
  if (!user.isSuperAdmin && !can(user, 'ecommerce.manage')) throw new ForbiddenError('You do not have permission to update Ecommerce payment settings.');
  const result = await withTransaction(async (tx) => {
    const site = await tx.ecommerceSite.findUnique({
      where: { id: input.siteId },
      select: { id: true, name: true, configuration: { select: { codEnabled: true } }, paymentConfig: true },
    });
    if (!site) throw new NotFoundError('Ecommerce site');
    const existing = site.paymentConfig;
    if (input.bkash.clearCredentials && [input.bkash.appKey, input.bkash.appSecret, input.bkash.username, input.bkash.password].some(Boolean)) {
      throw new ValidationError('Clear saved credentials or enter replacements, but do not do both in one update.');
    }
    const resolveSecret = (value: string | undefined, current: string | null | undefined) => value?.trim() ? encryptEcommerceSecret(value.trim()) : current ?? null;
    const appKey = input.bkash.clearCredentials ? null : resolveSecret(input.bkash.appKey, existing?.bkashAppKeyEncrypted);
    const appSecret = input.bkash.clearCredentials ? null : resolveSecret(input.bkash.appSecret, existing?.bkashAppSecretEncrypted);
    const username = input.bkash.clearCredentials ? null : resolveSecret(input.bkash.username, existing?.bkashUsernameEncrypted);
    const password = input.bkash.clearCredentials ? null : resolveSecret(input.bkash.password, existing?.bkashPasswordEncrypted);
    const hasAllCredentials = Boolean(appKey && appSecret && username && password);
    if (input.bkash.enabled && !hasAllCredentials) throw new ValidationError('Enter all four bKash credentials before enabling bKash.');

    const changedCredentials = Boolean(
      input.bkash.clearCredentials || input.bkash.appKey?.trim() || input.bkash.appSecret || input.bkash.username?.trim() || input.bkash.password ||
      input.bkash.environment !== (existing?.bkashEnvironment ?? 'SANDBOX'),
    );
    const configData: Prisma.EcommercePaymentConfigUncheckedUpdateInput = {
      bkashEnabled: input.bkash.enabled,
      bkashEnvironment: input.bkash.environment,
      bkashAppKeyEncrypted: appKey,
      bkashAppSecretEncrypted: appSecret,
      bkashUsernameEncrypted: username,
      bkashPasswordEncrypted: password,
      version: { increment: 1 },
      ...(changedCredentials ? {
        bkashAccessTokenEncrypted: null,
        bkashRefreshTokenEncrypted: null,
        bkashAccessTokenExpiresAt: null,
        bkashRefreshTokenExpiresAt: null,
        bkashTokenLeaseToken: null,
        bkashTokenLeaseExpiresAt: null,
      } : {}),
    };
    const createData: Prisma.EcommercePaymentConfigUncheckedCreateInput = {
      siteId: input.siteId,
      bkashEnabled: input.bkash.enabled,
      bkashEnvironment: input.bkash.environment,
      bkashAppKeyEncrypted: appKey,
      bkashAppSecretEncrypted: appSecret,
      bkashUsernameEncrypted: username,
      bkashPasswordEncrypted: password,
    };
    await tx.ecommercePaymentConfig.upsert({ where: { siteId: input.siteId }, create: createData, update: configData });
    await tx.ecommerceSiteConfig.upsert({
      where: { siteId: input.siteId },
      create: { siteId: input.siteId, codEnabled: input.codEnabled },
      update: { codEnabled: input.codEnabled },
    });
    await recordActivity(tx, user, {
      module: 'ecommerce',
      action: 'PAYMENT_SETTINGS_UPDATE',
      entityType: 'EcommerceSite',
      entityId: input.siteId,
      beforeData: {
        codEnabled: site.configuration?.codEnabled ?? true,
        bkashEnabled: existing?.bkashEnabled ?? false,
        bkashEnvironment: existing?.bkashEnvironment ?? 'SANDBOX',
        bkashCredentialsConfigured: Boolean(existing && bkashCredentialsConfigured(existing)),
      },
      afterData: {
        codEnabled: input.codEnabled,
        bkashEnabled: input.bkash.enabled,
        bkashEnvironment: input.bkash.environment,
        bkashCredentialsConfigured: hasAllCredentials,
      },
      reason: 'Payment credential values are encrypted and excluded from the audit snapshot.',
    });
  });
  void result;
  return getEcommercePaymentSettings(user, input.siteId);
}

export async function testEcommerceBkashCredentials(user: SessionUser, siteId: string) {
  if (!user.isSuperAdmin && !can(user, 'ecommerce.manage')) throw new ForbiddenError('You do not have permission to test Ecommerce payment credentials.');
  const site = await prisma.ecommerceSite.findUnique({ where: { id: siteId }, select: { id: true } });
  if (!site) throw new NotFoundError('Ecommerce site');
  try {
    return await bkashProvider().testCredentials(siteId);
  } catch (error) {
    if (error instanceof BkashProviderError) throw new IntegrationError(error.message);
    throw error;
  }
}
