import { afterEach, describe, expect, it } from 'vitest';
import { getProvider, hasCourierCapability, providerCredentials } from '@/integrations/courier';
import { encryptCourierSecret } from '@/lib/courier-credentials';
import {
  bookWithCourier,
  listCourierPaymentSummaries,
  requireCourierCapability,
} from '@/integrations/courier/service';
import type { CourierCredentials, CourierProvider } from '@/integrations/courier/types';
import { steadfastProvider } from '@/integrations/courier/steadfast';

const emptyCredentials: CourierCredentials = {
  apiKey: null,
  secretKey: null,
  baseUrl: null,
  webhookSecret: null,
};

const environment = process.env as Record<string, string | undefined>;
const originalNodeEnv = process.env.NODE_ENV;
const originalSteadfastApiKey = process.env.STEADFAST_API_KEY;
const originalSteadfastSecretKey = process.env.STEADFAST_SECRET_KEY;

afterEach(() => {
  if (originalNodeEnv === undefined) delete environment.NODE_ENV;
  else environment.NODE_ENV = originalNodeEnv;
  if (originalSteadfastApiKey === undefined) delete environment.STEADFAST_API_KEY;
  else environment.STEADFAST_API_KEY = originalSteadfastApiKey;
  if (originalSteadfastSecretKey === undefined) delete environment.STEADFAST_SECRET_KEY;
  else environment.STEADFAST_SECRET_KEY = originalSteadfastSecretKey;
});

const bookingRequest = {
  orderId: 'order-1',
  orderCode: 'ORD-1',
  recipientName: 'Receiver',
  recipientPhone: '01712345678',
  recipientAddress: 'Test address',
  codAmount: '100.00',
};

describe('courier provider registry and capabilities', () => {
  it('exposes declared operations only when the adapter implements every required method', () => {
    const manual = getProvider('manual');
    expect(hasCourierCapability(steadfastProvider, 'booking')).toBe(true);
    expect(hasCourierCapability(steadfastProvider, 'webhooks')).toBe(true);
    expect(hasCourierCapability(manual, 'booking')).toBe(false);

    const partialPaymentAdapter: CourierProvider = {
      info: {
        id: 'partial',
        name: 'Partial adapter',
        docsUrl: null,
        description: 'Missing its detail method',
        credentialFields: [],
        capabilities: ['payments'],
      },
      isConfigured: () => true,
      listPayments: async () => [],
    };
    expect(hasCourierCapability(partialPaymentAdapter, 'payments')).toBe(false);
  });

  it('decrypts persisted credentials server-side and rejects legacy plaintext in production', () => {
    environment.NODE_ENV = 'production';
    delete environment.STEADFAST_API_KEY;
    delete environment.STEADFAST_SECRET_KEY;
    const row = {
      provider: 'steadfast',
      apiKey: encryptCourierSecret('stored-api-key'),
      secretKey: encryptCourierSecret('stored-secret-key'),
      baseUrl: null,
      webhookSecret: null,
      paymentApiPath: null,
      providerFields: null,
    };

    expect(providerCredentials(row, 'steadfast')).toMatchObject({
      apiKey: 'stored-api-key',
      secretKey: 'stored-secret-key',
    });
    expect(() => providerCredentials({ ...row, apiKey: 'legacy-plaintext' }, 'steadfast')).toThrowError(
      expect.objectContaining({ code: 'COURIER_CREDENTIALS_MIGRATION_REQUIRED' }),
    );
  });

  it('refuses to attach a booking when an adapter changes the stable order invoice', async () => {
    const mismatchedAdapter: CourierProvider = {
      info: {
        id: 'mismatched-invoice',
        name: 'Mismatched adapter',
        docsUrl: null,
        description: 'Returns the wrong invoice',
        credentialFields: [],
        capabilities: ['booking'],
      },
      isConfigured: () => true,
      book: async () => ({
        consignmentId: 'consignment-1',
        invoice: 'ORD-WRONG',
        trackingCode: 'TRACK-1',
        trackingUrl: null,
        status: 'booked',
        rawStatus: 'booked',
        requestPayload: {},
        responsePayload: {},
      }),
    };

    await expect(bookWithCourier(mismatchedAdapter, emptyCredentials, bookingRequest)).rejects.toMatchObject({
      code: 'COURIER_BOOKING_INVOICE_MISMATCH',
    });
  });

  it('returns the same stable unsupported-capability error from wrappers', async () => {
    const manual = getProvider('manual');
    expect(() => requireCourierCapability(manual, 'booking')).toThrowError(
      expect.objectContaining({ code: 'COURIER_CAPABILITY_UNSUPPORTED' }),
    );
    await expect(bookWithCourier(manual, emptyCredentials, bookingRequest)).rejects.toMatchObject({
      name: 'CourierIntegrationError',
      code: 'COURIER_CAPABILITY_UNSUPPORTED',
    });
    await expect(listCourierPaymentSummaries(manual, emptyCredentials)).rejects.toMatchObject({
      code: 'COURIER_CAPABILITY_UNSUPPORTED',
    });
  });
});
