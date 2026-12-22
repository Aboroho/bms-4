import { dec, money, ROUND_HALF_UP, type Decimal, type DecimalValue } from '@/lib/money';
import { can } from '@/lib/auth/authorize';

/**
 * Courier-payment money domain.
 *
 * A courier payment is a provider reconciliation view, not an order statement.
 * Every figure here belongs to one consignment of one provider payment:
 *
 *   Courier collected = the consignment's own reported COD amount
 *   COD charge        = ROUND_HALF_UP((collected − delivery charge) × 1%)
 *   Net received      = collected − delivery charge − COD charge
 *
 * A missing delivery charge is *unknown*, never zero, so it makes the COD
 * charge and the net received amount unknown as well. Nothing here reads the
 * order's collectable amount, its pre-collected money or another payment.
 */

/** The courier keeps 1% of what it collected after deducting its delivery fee. */
export const COURIER_COD_RATE: Decimal = dec('0.01');

/** Provider statuses that mean the parcel never earned any money. */
const CANCELLED_STATUSES = new Set(['cancelled', 'canceled', 'cancel']);

/** Trim/case/separator fold used only for status interpretation, not storage. */
export function normalizeProviderStatus(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const normalized = value.trim().toLowerCase().replace(/[\s-]+/g, '_');
  return normalized.length > 0 ? normalized : null;
}

export function isCancelledProviderStatus(value: string | null | undefined): boolean {
  const normalized = normalizeProviderStatus(value);
  return normalized !== null && CANCELLED_STATUSES.has(normalized);
}

/**
 * The amount the courier reports it collected for one consignment.
 *
 * The value comes from the consignment's `cod_amount`. A cancelled consignment
 * collected nothing, so it is stored as an explicit zero rather than a stale
 * COD figure. A missing amount stays unknown.
 */
export function courierCollectedAmount(input: {
  providerStatus: string | null | undefined;
  codAmount: DecimalValue | null | undefined;
}): Decimal | null {
  if (isCancelledProviderStatus(input.providerStatus)) return money(dec(0));
  if (input.codAmount === null || input.codAmount === undefined) return null;
  return money(dec(input.codAmount));
}

/**
 * COD charge: 1% of what remains after the delivery fee, rounded half-up to a
 * whole currency unit (4.3 → 4, 4.5 → 5, 4.8 → 5). Returns null when either
 * input is unknown so a missing delivery charge can never read as a free COD
 * charge.
 */
export function courierCodCharge(
  collected: DecimalValue | null | undefined,
  deliveryCharge: DecimalValue | null | undefined,
): Decimal | null {
  if (collected === null || collected === undefined) return null;
  if (deliveryCharge === null || deliveryCharge === undefined) return null;
  const base = dec(collected).minus(dec(deliveryCharge));
  // A delivery fee larger than the collection leaves nothing to charge a
  // percentage on; the COD charge is zero rather than negative.
  if (base.lessThanOrEqualTo(0)) return money(dec(0));
  return money(base.times(COURIER_COD_RATE)).toDecimalPlaces(0, ROUND_HALF_UP);
}

/**
 * Net received for the consignment: collected − delivery − COD charge.
 * Null whenever any component is unknown.
 */
export function courierNetReceived(
  collected: DecimalValue | null | undefined,
  deliveryCharge: DecimalValue | null | undefined,
  codCharge: DecimalValue | null | undefined,
): Decimal | null {
  if (collected === null || collected === undefined) return null;
  if (deliveryCharge === null || deliveryCharge === undefined) return null;
  if (codCharge === null || codCharge === undefined) return null;
  return money(dec(collected).minus(dec(deliveryCharge)).minus(dec(codCharge)));
}

/** Full derived view of one consignment, used by the detail page. */
export type CourierConsignmentMoney = {
  collected: Decimal | null;
  deliveryCharge: Decimal | null;
  codCharge: Decimal | null;
  netReceived: Decimal | null;
  cancelled: boolean;
};

export function courierConsignmentMoney(input: {
  providerStatus: string | null | undefined;
  collected: DecimalValue | null | undefined;
  deliveryCharge: DecimalValue | null | undefined;
}): CourierConsignmentMoney {
  const cancelled = isCancelledProviderStatus(input.providerStatus);
  const collected = cancelled
    ? money(dec(0))
    : input.collected === null || input.collected === undefined
      ? null
      : money(dec(input.collected));
  const deliveryCharge = input.deliveryCharge === null || input.deliveryCharge === undefined
    ? null
    : money(dec(input.deliveryCharge));
  const codCharge = courierCodCharge(collected, deliveryCharge);
  return {
    collected,
    deliveryCharge,
    codCharge,
    netReceived: courierNetReceived(collected, deliveryCharge, codCharge),
    cancelled,
  };
}
