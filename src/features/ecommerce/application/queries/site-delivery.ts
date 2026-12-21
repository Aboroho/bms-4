import 'server-only';
import { prisma } from '@/lib/db';
import { dec } from '@/lib/money';
import {
  calculateStoreDeliveryCharge,
  DeliveryConfigurationError,
  type StoreDeliveryQuote,
} from '@/features/store-delivery/shared';
import { loadStoreDeliveryConfig, requireActiveStoreConfig, type StoreDeliveryDb } from '@/features/store-delivery/server';
import { type EcommerceApiContext } from '@/features/ecommerce/infrastructure/credentials';
import { requireSiteConfig, type EcommerceStoreBinding } from './public-catalogue';

/**
 * Ecommerce delivery charges come from the physical store the site is connected
 * to (`EcommerceSiteConfig.orderStoreId`) — never from the site's own record and
 * never from a store the client names.
 *
 * The store is resolved from the authenticated credential-bound site, then its
 * configuration is read fresh on every quote so a rate change applies
 * immediately. A missing, inactive or detached store is a configuration error
 * with a stable reason code; it is never papered over with another store's
 * rates or a global default.
 */
export function connectedOrderStore(context: EcommerceApiContext): EcommerceStoreBinding {
  const config = requireSiteConfig(context);
  if (!config.orderStoreId) {
    throw new DeliveryConfigurationError(
      'This storefront has no connected order store, so delivery charges cannot be calculated.',
      'NO_ORDER_STORE',
    );
  }
  const binding = context.site.stores.find((entry) => entry.storeId === config.orderStoreId);
  if (!binding) {
    throw new DeliveryConfigurationError(
      'The storefront’s connected order store is no longer associated with it, so delivery charges cannot be calculated.',
      'STORE_NOT_ASSOCIATED',
    );
  }
  if (!binding.store.isActive) {
    throw new DeliveryConfigurationError(
      'The storefront’s connected order store is not active, so delivery charges cannot be calculated.',
      'STORE_INACTIVE',
    );
  }
  return binding;
}

/** The connected store's current delivery charge for a district. */
export async function storeDeliveryQuoteForSite(
  context: EcommerceApiContext,
  district?: string | null,
  db: StoreDeliveryDb = prisma,
): Promise<StoreDeliveryQuote> {
  const store = connectedOrderStore(context);
  const config = requireActiveStoreConfig(await loadStoreDeliveryConfig(db, store.storeId), 'STORE_NOT_ASSOCIATED');
  return calculateStoreDeliveryCharge(config, district);
}

/** Public rate card of the connected store, without exposing its identity. */
export async function connectedStoreRateCard(context: EcommerceApiContext) {
  const store = connectedOrderStore(context);
  const config = requireActiveStoreConfig(await loadStoreDeliveryConfig(prisma, store.storeId), 'STORE_NOT_ASSOCIATED');
  return {
    defaultDeliveryCharge: dec(String(config.defaultDeliveryCharge)).toFixed(2),
    groups: config.groups
      .slice()
      .sort((a, b) => b.priority - a.priority)
      .map((group) => ({
        name: group.name,
        priority: group.priority,
        deliveryCharge: group.deliveryCharge,
        districts: group.districts,
      })),
  };
}

export function isDeliveryConfigurationError(error: unknown): error is DeliveryConfigurationError {
  return error instanceof DeliveryConfigurationError;
}
