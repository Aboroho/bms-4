import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createStore, createUserContext, resetDatabase } from '../helpers/factories';
import { getCourierPayment, importCourierPayment, resyncCourierPayment } from '@/features/payments/server';
import { validatePaymentSnapshot } from '@/features/payments/application/commands/payment-sync-snapshot';
import { steadfastProvider } from '@/integrations/courier/steadfast';
import type { CourierCredentials } from '@/integrations/courier/types';
import { encryptCourierSecret } from '@/lib/courier-credentials';
// The stored Steadfast payment-detail response. It is the API reference for the
// documented payment-level fields (`amount`, `due_bills`, `paid_bills`,
// `charges`, `total`) and for how they must be stored.
import steadfastPaymentResponse from '../fixtures/steadfast-payment-response.json';

let prisma: PrismaClient;
let admin: Awaited<ReturnType<typeof createUserContext>>;
let storeId: string;

const PAYMENT_ID = 'SFC-33988829';

const credentials: CourierCredentials = {
  apiKey: 'steadfast-api-key',
  secretKey: 'steadfast-secret-key',
  webhookSecret: null,
  baseUrl: 'https://steadfast.example/api/v1',
  paymentApiPath: null,
};

const jsonResponse = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

/** Answers every Steadfast payment-detail request with a fresh copy of `body`. */
function stubSteadfastDetail(body: unknown = steadfastPaymentResponse): void {
  vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(body)));
}

function savedPayment() {
  return prisma.courierPayment.findFirstOrThrow({ where: { provider: 'steadfast' } });
}

async function ensureSteadfastCourierAccount(): Promise<void> {
  const apiKey = encryptCourierSecret('steadfast-api-key')!;
  const secretKey = encryptCourierSecret('steadfast-secret-key')!;
  await prisma.courierAccount.upsert({
    where: { storeId_provider: { storeId, provider: 'steadfast' } },
    create: { storeId, provider: 'steadfast', apiKey, secretKey, isActive: true, isDefault: true },
    update: { apiKey, secretKey, isActive: true, isDefault: true },
  });
}

beforeAll(async () => {
  prisma = await createTestClient();
});

beforeEach(async () => {
  await resetDatabase(prisma);
  admin = await createUserContext(prisma, { isSuperAdmin: true, storeIds: [] });
  storeId = (await createStore(prisma)).id;
  await ensureSteadfastCourierAccount();
  stubSteadfastDetail();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Steadfast payment-level charge mapping', () => {
  it('maps the stored response and passes snapshot validation', async () => {
    const snapshot = await steadfastProvider.fetchPayment(credentials, PAYMENT_ID);

    expect(snapshot).toMatchObject({
      method: 'Bank',
      statusLabel: 'paid',
      totalCollected: '74570.00',
      totalReceived: '68790.00',
      deliveryCharge: '5085.00',
      codCharge: '695.00',
      // The monetary `due_bills` must never become the integer bill count;
      // `paid_bills` stays a valid count of zero.
      dueBills: null,
      paidBills: 0,
      totalOrderCount: 1,
    });

    const validated = validatePaymentSnapshot('steadfast', snapshot, PAYMENT_ID);
    expect(validated.paymentId).toContain('33988829');
    expect(validated).toMatchObject({
      totalCollected: '74570.00',
      totalReceived: '68790.00',
      deliveryCharge: '5085.00',
      codCharge: '695.00',
      dueBills: null,
      paidBills: 0,
      totalOrderCount: 1,
    });
  });

  it('persists the payment-level charges and reports them with their source', async () => {
    const result = await importCourierPayment(admin, { provider: 'steadfast', paymentId: PAYMENT_ID, storeId });
    expect(result.verified).toBe(true);

    const payment = await savedPayment();
    expect(payment.paymentId).toContain('33988829');
    expect(payment.apiTotalCollected?.toFixed(2)).toBe('74570.00');
    expect(payment.apiTotalReceived?.toFixed(2)).toBe('68790.00');
    expect(payment.deliveryCharge?.toFixed(2)).toBe('5085.00');
    expect(payment.codCharge?.toFixed(2)).toBe('695.00');
    expect(payment.dueBills).toBeNull();
    expect(payment.paidBills).toBe(0);
    expect(payment.totalOrderCount).toBe(1);
    // Payment-level charges are never summed from the matched orders.
    expect(payment.metadata).toMatchObject({
      paymentLevelSources: {
        collected: 'PAYMENT_API',
        received: 'PAYMENT_API',
        deliveryCharge: 'PAYMENT_API',
        codCharge: 'PAYMENT_API',
      },
    });

    const detail = await getCourierPayment(payment.id);
    expect(detail.paymentLevel.collected).toMatchObject({
      source: 'PAYMENT_API',
      sourceLabel: 'Courier payment API',
    });
    expect(detail.paymentLevel.collected.amount?.toFixed(2)).toBe('74570.00');
    expect(detail.paymentLevel.received.amount?.toFixed(2)).toBe('68790.00');
    expect(detail.paymentLevel.deliveryCharge.amount?.toFixed(2)).toBe('5085.00');
    expect(detail.paymentLevel.deliveryCharge.source).toBe('PAYMENT_API');
    expect(detail.paymentLevel.codCharge.amount?.toFixed(2)).toBe('695.00');
    expect(detail.paymentLevel.codCharge.source).toBe('PAYMENT_API');
    // Order-level money stays separate: nothing matched, so nothing to compare.
    expect(detail.financialSummary.ordersCollected.toFixed(2)).toBe('0.00');
    expect(detail.financialSummary.ordersReceived.toFixed(2)).toBe('0.00');
    expect(detail.matchedOrderCount).toBe(0);
    expect(detail.unmatchedOrderCount).toBe(1);
  });

  it('resyncs updated charges, keeps an omitted charge and preserves an explicit zero', async () => {
    await importCourierPayment(admin, { provider: 'steadfast', paymentId: PAYMENT_ID, storeId });
    const payment = await savedPayment();

    // (5) A later response reports different payment-level charges.
    stubSteadfastDetail({
      ...steadfastPaymentResponse,
      payment: { ...steadfastPaymentResponse.payment, due_bills: 6000, charges: 700, total: 68000 },
    });
    await resyncCourierPayment(admin, payment.id);
    const updated = await savedPayment();
    expect(updated.deliveryCharge?.toFixed(2)).toBe('6000.00');
    expect(updated.codCharge?.toFixed(2)).toBe('700.00');
    expect(updated.apiTotalReceived?.toFixed(2)).toBe('68000.00');

    // (6) A thinner response that omits the charges must not erase them.
    const omittedCharges = Object.fromEntries(
      Object.entries(steadfastPaymentResponse.payment).filter(([key]) => key !== 'due_bills' && key !== 'charges'),
    );
    stubSteadfastDetail({ ...steadfastPaymentResponse, payment: omittedCharges });
    await resyncCourierPayment(admin, payment.id);
    const carried = await savedPayment();
    expect(carried.deliveryCharge?.toFixed(2)).toBe('6000.00');
    expect(carried.codCharge?.toFixed(2)).toBe('700.00');
    expect(carried.metadata).toMatchObject({
      paymentLevelSources: { deliveryCharge: 'CARRIED_FORWARD', codCharge: 'CARRIED_FORWARD' },
    });
    const carriedDetail = await getCourierPayment(carried.id);
    expect(carriedDetail.paymentLevel.deliveryCharge).toMatchObject({
      source: 'CARRIED_FORWARD',
      sourceLabel: 'Last reported by the courier (not in the latest response)',
    });

    // (7) A reported zero is a real value and must survive the sync.
    stubSteadfastDetail({
      ...steadfastPaymentResponse,
      payment: { ...steadfastPaymentResponse.payment, due_bills: 0, charges: 0 },
    });
    await resyncCourierPayment(admin, payment.id);
    const zeroed = await savedPayment();
    expect(zeroed.deliveryCharge?.toFixed(2)).toBe('0.00');
    expect(zeroed.codCharge?.toFixed(2)).toBe('0.00');
    expect(zeroed.metadata).toMatchObject({
      paymentLevelSources: { deliveryCharge: 'PAYMENT_API', codCharge: 'PAYMENT_API' },
    });
    const zeroedDetail = await getCourierPayment(zeroed.id);
    expect(zeroedDetail.paymentLevel.deliveryCharge.amount?.toFixed(2)).toBe('0.00');
    expect(zeroedDetail.paymentLevel.codCharge.sourceLabel).toBe('Courier payment API');
  });
});
