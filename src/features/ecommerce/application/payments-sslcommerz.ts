import 'server-only';

import { randomBytes } from 'node:crypto';
import type { EcommercePayment } from '@prisma/client';
import { prisma } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';
import { ConflictError, IntegrationError, NotFoundError, ValidationError } from '@/lib/errors';
import { dec } from '@/lib/money';
import { recordEcommerceOnlinePayment } from '@/features/orders/server';
import { enqueueEcommercePurchaseEventForSite } from '@/features/ecommerce/application/event-tracking';
import { placeEcommerceOrder, preorderMessageFor } from '@/features/ecommerce/application/workflows/place-order';
import { stableEcommercePurchaseEventId } from '@/features/ecommerce/domain/purchase-event';
import { decryptEcommerceSecret, encryptEcommerceSecret, sha256, type EcommerceApiContext } from '@/features/ecommerce/infrastructure/credentials';
import {
  createSslcommerzSession,
  validateSslcommerzPayment,
  querySslcommerzTransaction,
  type SslcommerzCredentials,
  type FetchLike,
} from '@/features/ecommerce/infrastructure/sslcommerz';
import { resolveEffectivePaymentConfig, resolveSslcommerzCredentials } from './store-payments';
import type { EcommerceSslcommerzCheckoutInput } from '@/features/ecommerce/schemas/ecommerce.schema';
import type { EcommerceCustomerIdentity } from './commands/cart';

/**
 * SSLCommerz hosted-checkout flow (§10), mirroring the existing bKash payment
 * lifecycle (EcommercePayment) so BMS payment records and accounting stay one
 * ledger:
 *
 *  1. POST /payments/sslcommerz       — server-side order placement + session
 *  2. Gateway redirects/IPN → /payments/sslcommerz/callback | /ipn
 *  3. EVERY completion re-validates with SSLCommerz's validation API and
 *     checks val_id ↔ tran_id ↔ amount ↔ currency ↔ status. Browser redirect
 *     parameters alone are NEVER accepted as proof of payment.
 *  4. Verification is idempotent and replay-safe: the payment row is settled
 *     exactly once inside a transaction; collections dedupe by sourceKey.
 */

const PAYMENT_TTL_MS = 30 * 60_000;
const PAYMENT_REFERENCE_PREFIX = 'ECZ-';

type PaymentRow = EcommercePayment;

function expectedStorefrontOrigin(context: EcommerceApiContext): string {
  if (!context.site.publicBaseUrl) throw new ValidationError('Configure the site HTTPS storefront URL before enabling SSLCommerz checkout.');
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
  catch { throw new ValidationError('The SSLCommerz return URL must be an absolute HTTPS URL.'); }
  const origin = expectedStorefrontOrigin(context);
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.hash || parsed.origin !== origin) {
    throw new ValidationError('The SSLCommerz return URL must use this site’s configured HTTPS storefront origin.');
  }
  const path = `${parsed.pathname}${parsed.search}`;
  if (path.length > 500 || !path.startsWith('/')) throw new ValidationError('The SSLCommerz return path is invalid.');
  return { origin, path };
}

function gatewayCallbackOrigin(requestUrl: string): string {
  let url: URL;
  try { url = new URL(requestUrl); }
  catch { throw new ValidationError('The payment callback host is invalid.'); }
  if (url.protocol !== 'https:' && url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') {
    throw new ValidationError('SSLCommerz callbacks require the public HTTPS API origin.');
  }
  return url.origin;
}

export async function startEcommerceSslcommerzCheckout(
  context: EcommerceApiContext,
  requestUrl: string,
  input: EcommerceSslcommerzCheckoutInput,
  idempotencyKey: string,
  customer?: EcommerceCustomerIdentity | null,
  fetchImpl?: FetchLike,
) {
  if (context.isTest) throw new ValidationError('SSLCommerz checkout is unavailable for temporary playground credentials.');
  const effective = await resolveEffectivePaymentConfig(context);
  if (!effective.sslcommerz.enabled) throw new ValidationError('SSLCommerz checkout is not enabled and fully configured for this storefront.');
  const credentials = await resolveSslcommerzCredentials(context);
  if (!credentials) throw new ValidationError('SSLCommerz checkout is not enabled and fully configured for this storefront.');

  const { returnUrl, ...orderInput } = input;
  const { origin: returnOrigin, path: returnPath } = safeReturnUrl(returnUrl ?? `${context.site.publicBaseUrl}/`, context);
  const callbackOrigin = gatewayCallbackOrigin(requestUrl);
  const order = await placeEcommerceOrder(context, orderInput, idempotencyKey, customer, { allowPendingGateway: true, deferPurchaseTracking: true });

  const existing = await prisma.ecommercePayment.findUnique({ where: { siteId_orderId: { siteId: context.siteId, orderId: order.id } } });
  if (existing) {
    if (existing.provider !== 'SSLCOMMERZ') throw new ConflictError('This order already has a different payment attempt.');
    if (existing.status === 'PENDING' && existing.redirectUrlEncrypted) {
      const paymentToken = randomBytes(32).toString('base64url');
      const updated = await prisma.ecommercePayment.updateMany({ where: { id: existing.id, status: 'PENDING' }, data: { statusTokenHash: sha256(paymentToken) } });
      if (updated.count === 1) {
        return {
          order,
          payment: {
            id: existing.id,
            provider: 'SSLCOMMERZ' as const,
            status: 'PENDING' as const,
            redirectUrl: decryptEcommerceSecret(existing.redirectUrlEncrypted),
            paymentToken,
            expiresAt: existing.expiresAt.toISOString(),
          },
        };
      }
      throw new ConflictError('This payment is being updated. Retry shortly.');
    }
    if (existing.status === 'PAID') {
      return { order, payment: { id: existing.id, provider: 'SSLCOMMERZ' as const, status: 'PAID' as const, redirectUrl: null, paymentToken: null, expiresAt: existing.expiresAt.toISOString() } };
    }
    throw new ConflictError('This order already has an SSLCommerz payment attempt. Check its status before starting another checkout.');
  }

  const paymentToken = randomBytes(32).toString('base64url');
  const callbackState = randomBytes(32).toString('base64url');
  const invoice = `${PAYMENT_REFERENCE_PREFIX}${sha256(order.id).slice(0, 32)}`;
  const expiresAt = new Date(Date.now() + PAYMENT_TTL_MS);
  const callbackBase = new URL('/api/ecommerce/v1/payments/sslcommerz/callback', callbackOrigin);
  callbackBase.searchParams.set('state', callbackState);
  const ipnBase = new URL('/api/ecommerce/v1/payments/sslcommerz/ipn', callbackOrigin);
  ipnBase.searchParams.set('state', callbackState);

  let payment: PaymentRow;
  try {
    payment = await prisma.ecommercePayment.create({
      data: {
        siteId: context.siteId,
        orderId: order.id,
        provider: 'SSLCOMMERZ',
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
    if (raced?.status === 'PENDING' && raced.redirectUrlEncrypted) throw new ConflictError('An SSLCommerz checkout is already being created for this order. Retry shortly.');
    throw error;
  }

  const failBase = new URL(callbackBase.toString());
  const session = await createSslcommerzSession(credentials, {
    totalAmount: String(order.customerCollectable),
    currency: 'BDT',
    transactionId: invoice,
    successUrl: callbackBase.toString(),
    failUrl: failBase.toString(),
    cancelUrl: failBase.toString(),
    ipnUrl: ipnBase.toString(),
    customerName: customer?.name ?? input.customerName ?? 'Customer',
    customerEmail: customer?.email ?? null,
    customerPhone: customer?.phone ?? input.customerPhone,
    customerAddress: input.deliveryAddress ?? 'N/A',
    customerCity: input.deliveryDistrict ?? 'Dhaka',
    productName: `Order ${order.code}`,
  }, fetchImpl);

  if (!session.ok) {
    await prisma.ecommercePayment.updateMany({ where: { id: payment.id, status: 'INITIATING' }, data: { status: 'FAILED', lastError: session.reason.slice(0, 500) } });
    throw new IntegrationError('SSLCommerz could not start this checkout. Please try again.');
  }

  const saved = await prisma.ecommercePayment.updateMany({
    where: { id: payment.id, status: 'INITIATING' },
    data: {
      status: 'PENDING',
      providerPaymentId: invoice, // tran_id — unique per attempt; val_id arrives at verification
      redirectUrlEncrypted: encryptEcommerceSecret(session.gatewayPageUrl),
    },
  });
  if (saved.count !== 1) {
    throw new IntegrationError('SSLCommerz checkout could not be safely finalized. Check this order’s payment status before retrying.');
  }

  return {
    order,
    payment: { id: payment.id, provider: 'SSLCOMMERZ' as const, status: 'PENDING' as const, redirectUrl: session.gatewayPageUrl, paymentToken, expiresAt: expiresAt.toISOString() },
  };
}

function paymentRedirect(payment: Pick<PaymentRow, 'id' | 'returnOrigin' | 'returnPath'>, status: string): Response {
  try {
    const origin = new URL(payment.returnOrigin);
    if (origin.protocol !== 'https:' && origin.hostname !== '127.0.0.1' && origin.hostname !== 'localhost') throw new Error('unsafe');
    const destination = new URL(payment.returnPath, origin);
    destination.searchParams.set('ecommercePaymentId', payment.id);
    destination.searchParams.set('ecommercePaymentStatus', status.toLowerCase());
    const response = Response.redirect(destination, 303);
    response.headers.set('cache-control', 'no-store');
    response.headers.set('referrer-policy', 'no-referrer');
    return response;
  } catch {
    return Response.json({ paymentId: payment.id, status: status.toLowerCase() }, { status: status === 'PAID' ? 200 : 202, headers: { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } });
  }
}

async function siteCredentialsForPayment(payment: PaymentRow): Promise<SslcommerzCredentials | null> {
  const site = await prisma.ecommerceSite.findUnique({
    where: { id: payment.siteId },
    select: { id: true, name: true, slug: true, publicBaseUrl: true, isActive: true, configuration: true, stores: { include: { store: { select: { id: true, name: true, code: true, type: true, isActive: true } } } } },
  });
  if (!site?.configuration) return null;
  const context: EcommerceApiContext = { siteId: site.id, isTest: false, scopes: new Set(), site: site as never };
  return resolveSslcommerzCredentials(context).catch(() => null);
}

/**
 * Settles a verified SSLCommerz payment exactly once. The provider validation
 * result — not the redirect — is the proof. Amount, currency and tran_id must
 * match the stored payment row; accounting flows through the existing
 * recordEcommerceOnlinePayment ledger path (no parallel ledger).
 */
async function settleVerifiedSslcommerzPayment(
  payment: PaymentRow,
  validation: { valId: string | null; tranId: string | null; amount: string | null; currency: string | null; ok: boolean },
): Promise<boolean> {
  const mismatch = !validation.ok
    || validation.tranId !== payment.merchantInvoiceNumber
    || !validation.valId
    || String(validation.currency ?? '').toUpperCase() !== 'BDT'
    || (() => { try { return !dec(validation.amount ?? '0').equals(dec(payment.amount)); } catch { return true; } })();
  if (mismatch) {
    await prisma.ecommercePayment.updateMany({ where: { id: payment.id, status: { not: 'PAID' } }, data: { status: 'REVIEW', lastError: 'SSLCommerz validation did not match the stored invoice, amount and currency.' } });
    return false;
  }
  try {
    await withTransaction(async (tx) => {
      const current = await tx.ecommercePayment.findUnique({ where: { id: payment.id } });
      if (!current) throw new NotFoundError('Ecommerce payment');
      if (current.status === 'PAID') return; // replay-safe
      await recordEcommerceOnlinePayment(null, {
        siteId: current.siteId,
        orderId: current.orderId,
        amount: dec(current.amount).toFixed(2),
        provider: 'SSLCOMMERZ',
        transactionId: validation.valId!,
      }, tx);
      await tx.ecommercePayment.update({
        where: { id: current.id },
        data: { status: 'PAID', providerTransactionId: validation.valId, verifiedAt: new Date(), lastError: null },
      });
    });
  } catch (error) {
    if (error instanceof ConflictError || error instanceof ValidationError) {
      await prisma.ecommercePayment.updateMany({ where: { id: payment.id, status: { not: 'PAID' } }, data: { status: 'REVIEW', lastError: 'Provider reported completion, but BMS payment reconciliation needs review.' } });
      return false;
    }
    throw error;
  }
  try {
    await enqueueEcommercePurchaseEventForSite(payment.siteId, payment.orderId, stableEcommercePurchaseEventId(payment.orderId));
  } catch (error) {
    console.error('[ecommerce-tracking] Verified SSLCommerz Purchase enqueue failed', error instanceof Error ? error.name : 'UnknownError');
  }
  return true;
}

async function handleSslcommerzNotification(request: Request, mode: 'redirect' | 'ipn'): Promise<Response> {
  const badRequest = (message: string, status = 400) => Response.json({ error: message }, { status, headers: { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } });
  let params: URLSearchParams;
  if (request.method === 'POST') {
    const text = await request.text();
    params = new URLSearchParams(text);
  } else {
    params = new URL(request.url).searchParams;
  }
  const state = params.get('state') ?? new URL(request.url).searchParams.get('state') ?? '';
  const valId = params.get('val_id') ?? '';
  const tranId = params.get('tran_id') ?? '';
  const statusParam = (params.get('status') ?? '').toUpperCase();
  if (!/^[A-Za-z0-9_-]{40,64}$/.test(state)) return badRequest('Invalid callback state.');

  const payment = await prisma.ecommercePayment.findUnique({ where: { callbackStateHash: sha256(state) } });
  if (!payment || payment.provider !== 'SSLCOMMERZ' || (tranId && tranId !== payment.merchantInvoiceNumber)) {
    return badRequest('Payment callback not found.', 404);
  }
  if (payment.status === 'PAID') {
    return mode === 'ipn' ? Response.json({ received: true, status: 'PAID' }) : paymentRedirect(payment, 'PAID');
  }

  const credentials = await siteCredentialsForPayment(payment);
  if (!credentials) return badRequest('Payment configuration unavailable.', 409);

  // Cancel/fail redirects carry no val_id — record them without trusting any
  // amount claim; a late successful IPN can still settle the payment.
  if (!valId) {
    if (statusParam === 'CANCELLED' || statusParam === 'FAILED') {
      const status = statusParam === 'CANCELLED' ? 'CANCELLED' : 'FAILED';
      await prisma.ecommercePayment.updateMany({ where: { id: payment.id, status: { in: ['INITIATING', 'PENDING', 'VERIFYING'] } }, data: { status, lastError: null } });
      await prisma.ecommerceOrder.updateMany({ where: { orderId: payment.orderId, siteId: payment.siteId, paymentStatus: { not: 'PAID' } }, data: { paymentStatus: status } });
      return mode === 'ipn' ? Response.json({ received: true, status }) : paymentRedirect(payment, status);
    }
    return mode === 'ipn' ? Response.json({ received: true, status: 'PENDING' }) : paymentRedirect(payment, 'PENDING');
  }

  // Server-side validation — the ONLY accepted proof of payment.
  const validation = await validateSslcommerzPayment(credentials, valId);
  if (validation.ok) {
    const settled = await settleVerifiedSslcommerzPayment(payment, validation);
    const finalStatus = settled ? 'PAID' : 'REVIEW';
    return mode === 'ipn' ? Response.json({ received: true, status: finalStatus }) : paymentRedirect(payment, finalStatus);
  }
  if (validation.status === 'FAILED' || validation.status === 'CANCELLED' || validation.status === 'INVALID_TRANSACTION') {
    const status = validation.status === 'CANCELLED' ? 'CANCELLED' : 'FAILED';
    await prisma.ecommercePayment.updateMany({ where: { id: payment.id, status: { in: ['INITIATING', 'PENDING', 'VERIFYING', 'REVIEW'] } }, data: { status, lastError: null } });
    await prisma.ecommerceOrder.updateMany({ where: { orderId: payment.orderId, siteId: payment.siteId, paymentStatus: { not: 'PAID' } }, data: { paymentStatus: status } });
    return mode === 'ipn' ? Response.json({ received: true, status }) : paymentRedirect(payment, status);
  }
  await prisma.ecommercePayment.updateMany({ where: { id: payment.id, status: { not: 'PAID' } }, data: { status: 'REVIEW', lastError: 'SSLCommerz callback could not be reconciled with a final provider status.' } });
  return mode === 'ipn' ? Response.json({ received: true, status: 'REVIEW' }) : paymentRedirect(payment, 'REVIEW');
}

/** Browser redirect return from the SSLCommerz hosted page (never trusted alone). */
export async function completeEcommerceSslcommerzCallback(request: Request): Promise<Response> {
  return handleSslcommerzNotification(request, 'redirect');
}

/** Server-to-server IPN from SSLCommerz (authoritative settlement path). */
export async function handleEcommerceSslcommerzIpn(request: Request): Promise<Response> {
  return handleSslcommerzNotification(request, 'ipn');
}

/**
 * Status polling for storefronts. Re-queries the provider by our transaction
 * id when still pending, so a lost IPN can never strand a paid order.
 */
export async function getEcommerceSslcommerzPaymentStatus(
  context: EcommerceApiContext,
  input: { paymentId: string; paymentToken: string },
  fetchImpl?: FetchLike,
) {
  if (context.isTest) throw new ValidationError('SSLCommerz payment status is unavailable for temporary playground credentials.');
  const payment = await prisma.ecommercePayment.findFirst({
    where: { id: input.paymentId, siteId: context.siteId, statusTokenHash: sha256(input.paymentToken) },
    include: { order: { include: { order: { select: { code: true } } } } },
  });
  if (!payment || payment.provider !== 'SSLCOMMERZ') throw new NotFoundError('Ecommerce payment');

  let status = payment.status;
  if (['PENDING', 'VERIFYING', 'REVIEW'].includes(status) && payment.providerPaymentId) {
    const credentials = await resolveSslcommerzCredentials(context).catch(() => null);
    if (credentials) {
      const query = await querySslcommerzTransaction(credentials, payment.merchantInvoiceNumber, fetchImpl).catch(() => null);
      const element = (query?.element as Array<Record<string, unknown>> | undefined)?.[0] ?? null;
      const valId = element && typeof element.val_id === 'string' ? element.val_id : null;
      if (element && valId && (element.status === 'VALID' || element.status === 'VALIDATED')) {
        const validation = await validateSslcommerzPayment(credentials, valId, fetchImpl);
        if (validation.ok) {
          await settleVerifiedSslcommerzPayment(payment, validation);
          status = (await prisma.ecommercePayment.findUnique({ where: { id: payment.id }, select: { status: true } }))?.status ?? 'REVIEW';
        }
      }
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

export { preorderMessageFor as _preorderMessageFor };
