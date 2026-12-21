import 'server-only';
import type { Tx } from '@/lib/db';
import { ForbiddenError, ValidationError } from '@/lib/errors';
import { dec } from '@/lib/money';
import { hasPermission } from '@/lib/permissions';
import type { SessionUser } from '@/lib/auth/session';
import { loadStoreDeliveryConfig } from '@/features/store-delivery/server';
import {
  calculateStoreDeliveryCharge,
  DeliveryConfigurationError,
  MAX_DELIVERY_CHARGE,
} from '@/features/store-delivery/shared';

export type ResolvedOrderDelivery = {
  /** The amount the order is actually stored with. */
  charge: string;
  /** True only when a permitted user deliberately replaced the store's amount. */
  overridden: boolean;
  /** The store's own amount, kept so an override can be logged against it. */
  calculated: string;
};

/**
 * The delivery charge an order is created or edited with.
 *
 * The store the order is placed at owns the rules; the calculator is the same
 * pure function the Ecommerce checkout calls. A value submitted by the browser
 * is never used as-is: it is recomputed here, and the only way to deviate is an
 * explicit override by a user holding `orders.edit_price`.
 *
 * A counter sale is collected at the counter, so it never carries a delivery
 * charge regardless of what the form sent.
 */
export async function resolveOrderDeliveryCharge(
  tx: Pick<Tx, 'store'>,
  input: {
    user: SessionUser;
    storeId: string;
    district: string | null | undefined;
    channel: 'FACEBOOK' | 'IN_STORE' | 'OTHER' | 'WEBSITE';
    /** Submitted amount; only honoured for a permitted override. */
    submitted?: string | null;
    overrideRequested?: boolean;
    /** Website orders are priced by the Ecommerce quote; they cannot override. */
    ecommerce?: boolean;
  },
): Promise<ResolvedOrderDelivery> {
  if (input.channel === 'IN_STORE') return { charge: '0.00', overridden: false, calculated: '0.00' };

  if (input.overrideRequested && input.ecommerce) {
    throw new ValidationError('Ecommerce orders cannot override the delivery charge.');
  }
  if (input.overrideRequested && !input.user.isAdministrator && !hasPermission(input.user.permissions, 'orders.edit_price')) {
    throw new ForbiddenError('You do not have permission to override the delivery charge.');
  }

  const config = await loadStoreDeliveryConfig(tx, input.storeId);
  if (!config) {
    throw new ValidationError('The selected store has no delivery configuration yet.', {
      storeId: ['Configure delivery charges for this store first'],
    });
  }
  if (!config.isActive) {
    throw new ValidationError('The selected store is not active, so delivery cannot be calculated.', {
      storeId: ['Choose an active store'],
    });
  }

  let calculated: string;
  try {
    calculated = calculateStoreDeliveryCharge(config, input.district).deliveryCharge;
  } catch (error) {
    if (error instanceof DeliveryConfigurationError) {
      throw new ValidationError(
        error.message,
        { storeId: ['Fix the store delivery configuration'] },
      );
    }
    throw error;
  }

  if (!input.overrideRequested) return { charge: calculated, overridden: false, calculated };

  let amount;
  try {
    amount = dec(input.submitted ?? '0');
  } catch {
    throw new ValidationError('Enter a valid delivery charge.', { deliveryCharge: ['Enter a valid amount'] });
  }
  if (amount.isNegative()) {
    throw new ValidationError('The delivery charge cannot be negative.', { deliveryCharge: ['The delivery charge cannot be negative'] });
  }
  if (amount.greaterThan(dec(MAX_DELIVERY_CHARGE))) {
    throw new ValidationError(`The delivery charge cannot be more than ${MAX_DELIVERY_CHARGE}.`, {
      deliveryCharge: [`The maximum is ${MAX_DELIVERY_CHARGE}`],
    });
  }
  return { charge: amount.toFixed(2), overridden: true, calculated };
}
