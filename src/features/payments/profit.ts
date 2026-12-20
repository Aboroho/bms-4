import type { Prisma } from '@prisma/client';
import { dec, money, sum } from '@/lib/money';

export type CourierPaymentChargeFields = {
  apiCharges?: Prisma.Decimal | null;
  deliveryCharge?: Prisma.Decimal | null;
  codCharge?: Prisma.Decimal | null;
  otherCharge?: Prisma.Decimal | null;
  returnCharge?: Prisma.Decimal | null;
};

/**
 * Prefer the aggregate Payment ID API `charges` value. When it is absent (for
 * example, on a manually recorded payment), use the separately recorded
 * payment-level charge buckets. Never add the aggregate and its breakdown.
 */
export function courierPaymentChargeTotal(payment: CourierPaymentChargeFields): Prisma.Decimal {
  if (payment.apiCharges !== null && payment.apiCharges !== undefined) return money(dec(payment.apiCharges));
  return money(sum([payment.deliveryCharge, payment.codCharge, payment.otherCharge, payment.returnCharge]));
}

/** Payment P/L applies payment-level charges once, after summing included order P/L. */
export function computeCourierPaymentProfitLoss(
  orderProfitLossAmounts: Array<Prisma.Decimal | string | number>,
  payment: CourierPaymentChargeFields,
): Prisma.Decimal {
  return money(sum(orderProfitLossAmounts).minus(courierPaymentChargeTotal(payment)));
}
