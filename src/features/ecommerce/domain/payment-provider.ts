import 'server-only';

import {
  createBkashProviderPayment,
  executeBkashProviderPayment,
  queryBkashProviderPayment,
  testBkashCredentials,
} from '@/features/ecommerce/infrastructure/bkash';

/**
 * Online providers expose only the lifecycle operations Ecommerce needs.
 * Credentials/configuration and the provider's transport remain private to its
 * adapter module. Do not register a provider until its checkout and verification
 * paths are implemented and certified; COD is handled by the existing BMS order
 * collection workflow and is not an online provider.
 */
export type EcommercePaymentProviderAdapter = {
  id: 'BKASH';
  createPayment: typeof createBkashProviderPayment;
  executePayment: typeof executeBkashProviderPayment;
  queryPayment: typeof queryBkashProviderPayment;
  testCredentials: typeof testBkashCredentials;
};

const BKASH_ADAPTER: EcommercePaymentProviderAdapter = {
  id: 'BKASH',
  createPayment: createBkashProviderPayment,
  executePayment: executeBkashProviderPayment,
  queryPayment: queryBkashProviderPayment,
  testCredentials: testBkashCredentials,
};

const ONLINE_PAYMENT_ADAPTERS: Readonly<Record<string, EcommercePaymentProviderAdapter>> = {
  BKASH: BKASH_ADAPTER,
};

export function getEcommercePaymentProviderAdapter(providerId: string): EcommercePaymentProviderAdapter | null {
  return ONLINE_PAYMENT_ADAPTERS[providerId.toUpperCase()] ?? null;
}

export function listImplementedOnlinePaymentProviders(): readonly string[] {
  return Object.keys(ONLINE_PAYMENT_ADAPTERS);
}
