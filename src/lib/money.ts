import { Prisma } from '@prisma/client';

/**
 * Money helpers.
 *
 * Every monetary value in the system is a PostgreSQL NUMERIC(14,2) mapped to
 * Prisma.Decimal. We never do financial arithmetic with JavaScript floats.
 *
 * Rounding policy: half-up to two decimal places. Line amounts are computed
 * and rounded individually; when an amount must be split (partial returns,
 * exchanges, refunds against split lines) the rounding remainder is assigned to
 * the retained line so the split parts always sum to the original amount.
 */

const D = Prisma.Decimal;
export type Decimal = Prisma.Decimal;
/** Numeric input accepted by the money helpers (Decimal-like values). */
export type DecimalValue = string | number | Prisma.Decimal;

export const ZERO: Decimal = new D(0);
/** Decimal.js rounding mode for half-up rounding (the PostgreSQL NUMERIC rule). */
export const ROUND_HALF_UP = D.ROUND_HALF_UP;
export const CURRENCY_SYMBOL = '৳';

export function dec(value: DecimalValue | null | undefined): Decimal {
  if (value === null || value === undefined || value === '') return new D(0);
  return new D(value);
}

export function decOrNull(value: DecimalValue | null | undefined): Decimal | null {
  if (value === null || value === undefined || value === '') return null;
  return new D(value);
}

/** Round to 2 dp, half-up (the rounding semantics of PostgreSQL NUMERIC). */
export function money(value: DecimalValue): Decimal {
  return new D(value).toDecimalPlaces(2, D.ROUND_HALF_UP);
}

export function sum(values: Array<DecimalValue | null | undefined>): Decimal {
  return values.reduce<Decimal>((acc, v) => acc.plus(dec(v)), new D(0));
}

export function mul(a: DecimalValue, b: DecimalValue): Decimal {
  return new D(a).times(new D(b));
}

/** qty * unitPrice, rounded to 2dp. */
export function lineAmount(quantity: number, unitPrice: DecimalValue): Decimal {
  return money(new D(quantity).times(new D(unitPrice)));
}

export type DiscountType = 'FIXED' | 'PERCENT';

export type DiscountInput = {
  type?: DiscountType | null;
  value?: DecimalValue | null;
};

/**
 * Discount amount for an amount, clamped to [0, amount].
 * Percentage is clamped to 0..100 by definition.
 */
export function discountAmount(amount: DecimalValue, discount: DiscountInput): Decimal {
  const base = dec(amount);
  const value = dec(discount.value);
  if (!discount.type || discount.value === null || discount.value === undefined) return ZERO;
  if (discount.type === 'PERCENT') {
    const pct = D.min(D.max(value, 0), 100);
    return money(base.times(pct).dividedBy(100));
  }
  const fixed = D.max(value, 0);
  return money(D.min(fixed, base));
}

/**
 * Split `amount` into `parts` proportional to `weights`; any rounding remainder
 * goes to the retained part (index 0 by default) so the sum is exact.
 */
export function allocateProportionally(amount: DecimalValue, weights: number[]): Decimal[] {
  const total = weights.reduce((a, b) => a + b, 0);
  const target = money(amount);
  if (total <= 0 || weights.length === 0) return weights.map(() => ZERO);
  const parts = weights.map((w) => money(target.times(w).dividedBy(total)));
  const allocated = parts.reduce<Decimal>((acc, p) => acc.plus(p), ZERO);
  const remainder = target.minus(allocated);
  parts[0] = parts[0].plus(remainder);
  return parts;
}

/** Format as ৳12,500.00 (or ৳-12,500.00 for negatives, error style applied in UI). */
export function formatMoney(value: DecimalValue | null | undefined): string {
  const d = money(dec(value));
  const negative = d.isNegative();
  const abs = d.abs().toFixed(2);
  const [whole, frac] = abs.split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${negative ? '-' : ''}${CURRENCY_SYMBOL}${grouped}.${frac}`;
}

/** Format a money amount to whole takas for compact summaries, rounding half-up. */
export function formatMoneyInteger(value: DecimalValue | null | undefined): string {
  const d = dec(value).toDecimalPlaces(0, D.ROUND_HALF_UP);
  const grouped = d.abs().toFixed(0).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${d.isNegative() ? '-' : ''}${CURRENCY_SYMBOL}${grouped}`;
}

/** Plain grouped number without currency symbol, e.g. for inputs and CSV. */
export function formatAmount(value: DecimalValue | null | undefined): string {
  const d = money(dec(value));
  const [whole, frac] = d.abs().toFixed(2).split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${d.isNegative() ? '-' : ''}${grouped}.${frac}`;
}

export function toNumber(value: DecimalValue | null | undefined): number {
  return dec(value).toNumber();
}

export function isPositive(value: DecimalValue | null | undefined): boolean {
  return dec(value).greaterThan(0);
}

export function min0(value: DecimalValue): Decimal {
  return D.max(dec(value), ZERO);
}

export function pct(numerator: DecimalValue, denominator: DecimalValue): Decimal {
  const d = dec(denominator);
  if (d.isZero()) return ZERO;
  return money(dec(numerator).times(100).dividedBy(d));
}

export { Prisma as PrismaDecimal };
