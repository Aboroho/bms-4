/**
 * Money helpers for decimal-string API values.
 *
 * Monetary fields arrive as decimal strings (Prisma Decimal JSON). All
 * arithmetic goes through integer paisa so no binary floating point touches a
 * financial figure; display matches the web app's `৳12,500.00` format.
 */

export const CURRENCY_SYMBOL = '৳';

export type MoneyInput = string | number | null | undefined;

/** Parse to integer paisa (2dp, half-up) — returns 0N for empty input. */
export function toPaisa(value: MoneyInput): bigint {
  if (value === null || value === undefined || value === '') return 0n;
  const text = String(value).trim();
  const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(text);
  if (!match) return 0n;
  const negative = match[1] === '-';
  const whole = BigInt(match[2]);
  const frac = match[3] ? BigInt(match[3].padEnd(2, '0')) : 0n;
  const paisa = whole * 100n + frac;
  return negative ? -paisa : paisa;
}

/** Round a paisa value half-up to whole taka when dividing (e.g. percentages). */
function divRound(numerator: bigint, denominator: bigint): bigint {
  if (denominator === 0n) return 0n;
  const negative = (numerator < 0n) !== (denominator < 0n);
  const n = numerator < 0n ? -numerator : numerator;
  const d = denominator < 0n ? -denominator : denominator;
  const quotient = n / d;
  const remainder = n % d;
  const rounded = remainder * 2n >= d ? quotient + 1n : quotient;
  return negative ? -rounded : rounded;
}

export function fromPaisa(paisa: bigint): string {
  const negative = paisa < 0n;
  const abs = negative ? -paisa : paisa;
  const whole = abs / 100n;
  const frac = abs % 100n;
  return `${negative ? '-' : ''}${whole}.${String(frac).padStart(2, '0')}`;
}

export function addMoney(...values: MoneyInput[]): string {
  return fromPaisa(values.reduce((sum, value) => sum + toPaisa(value), 0n));
}

export function subMoney(a: MoneyInput, b: MoneyInput): string {
  return fromPaisa(toPaisa(a) - toPaisa(b));
}

export function mulQty(quantity: number, unitPrice: MoneyInput): string {
  return fromPaisa(BigInt(Math.round(quantity)) * toPaisa(unitPrice));
}

export function isPositiveMoney(value: MoneyInput): boolean {
  return toPaisa(value) > 0n;
}

export function maxMoney(a: MoneyInput, b: MoneyInput): string {
  return toPaisa(a) >= toPaisa(b) ? String(a ?? '0') : String(b ?? '0');
}

export type DiscountType = 'FIXED' | 'PERCENT' | null | undefined;

/** Discount amount for an amount, clamped to [0, amount]; percent clamped 0–100. */
export function discountAmount(amount: MoneyInput, type: DiscountType, value: MoneyInput): string {
  if (!type || value === null || value === undefined || value === '') return '0.00';
  const base = toPaisa(amount);
  const raw = toPaisa(value);
  if (type === 'PERCENT') {
    const pct = raw < 0n ? 0n : raw > 10_000n ? 10_000n : raw; // hundredths of a percent
    const result = divRound(base * pct, 10_000n);
    return fromPaisa(result > base ? base : result);
  }
  const fixed = raw < 0n ? 0n : raw;
  return fromPaisa(fixed > base ? base : fixed);
}

/** Gross line total minus line discount (half-up, matching backend rounding). */
export function lineNet(quantity: number, unitPrice: MoneyInput, discountType?: DiscountType, discountValue?: MoneyInput): string {
  const gross = mulQty(quantity, unitPrice);
  const discount = discountAmount(gross, discountType, discountValue);
  return subMoney(gross, discount);
}

/** Order-level totals preview: sum of net lines + delivery charge − order discount. */
export function orderTotal(
  lines: Array<{ quantity: number; unitPrice: string; discountType?: DiscountType; discountValue?: string | null }>,
  deliveryCharge: MoneyInput,
  orderDiscountType?: DiscountType,
  orderDiscountValue?: MoneyInput,
): string {
  const net = lines.reduce((sum, line) => addMoney(sum, lineNet(line.quantity, line.unitPrice, line.discountType, line.discountValue)), '0');
  const withDelivery = addMoney(net, deliveryCharge);
  const discount = discountAmount(withDelivery, orderDiscountType, orderDiscountValue);
  return subMoney(withDelivery, discount);
}

function groupWhole(whole: string): string {
  return whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** Format as ৳12,500.00 (−৳… for negatives). */
export function formatMoney(value: MoneyInput): string {
  const paisa = toPaisa(value);
  const negative = paisa < 0n;
  const abs = negative ? -paisa : paisa;
  const whole = groupWhole((abs / 100n).toString());
  const frac = String(abs % 100n).padStart(2, '0');
  return `${negative ? '-' : ''}${CURRENCY_SYMBOL}${whole}.${frac}`;
}

/** Grouped number without the symbol (inputs, tables). */
export function formatAmount(value: MoneyInput): string {
  const paisa = toPaisa(value);
  const negative = paisa < 0n;
  const abs = negative ? -paisa : paisa;
  const whole = groupWhole((abs / 100n).toString());
  const frac = String(abs % 100n).padStart(2, '0');
  return `${negative ? '-' : ''}${whole}.${frac}`;
}

/** Plain fixed-point string for input defaults, e.g. "1250.5". */
export function moneyToInput(value: MoneyInput): string {
  if (value === null || value === undefined || value === '') return '';
  const text = String(value).trim();
  if (!/^-?\d+(\.\d+)?$/.test(text)) return '';
  return text;
}

/** True when the string parses as a non-negative amount with ≤2 decimals. */
export function isValidAmount(value: string, { required = false }: { required?: boolean } = {}): boolean {
  const text = value.trim();
  if (!text) return !required;
  return /^\d+(\.\d{1,2})?$/.test(text) && Number(text) >= 0;
}

/** Money helpers working on decimal strings (no float arithmetic). */

export function moneyAdd(a: string, b: string): string {
  const [ai, af = ''] = a.split('.');
  const [bi, bf = ''] = b.split('.');
  const scale = Math.max(af.length, bf.length);
  const av = BigInt((ai || '0') + af.padEnd(scale, '0').replace(/^$/, '')) * 0n + BigInt(((ai || '0') + '0'.repeat(scale - af.length) + af) || '0');
  const bv = BigInt(((bi || '0') + '0'.repeat(scale - bf.length) + bf) || '0');
  const sum = av + bv;
  const digits = sum.toString().padStart(scale + 1, '0');
  const head = digits.slice(0, digits.length - scale) || '0';
  const tail = scale ? digits.slice(digits.length - scale).replace(/0+$/, '') : '';
  return tail ? `${head}.${tail}` : head;
}

export function moneyMul(amount: string, qty: number): string {
  if (!qty) return '0';
  const negative = amount.startsWith('-') || qty < 0;
  const clean = amount.replace(/^-/, '');
  const [int, frac = ''] = clean.split('.');
  const product = BigInt((int || '0') + frac) * BigInt(Math.abs(qty));
  const scale = frac.length;
  const digits = product.toString().padStart(scale + 1, '0');
  const head = digits.slice(0, digits.length - scale) || '0';
  const tail = scale ? digits.slice(digits.length - scale).replace(/0+$/, '') : '';
  const value = tail ? `${head}.${tail}` : head;
  return negative && value !== '0' ? `-${value}` : value;
}

export function moneySub(a: string, b: string): string {
  const negated = b.startsWith('-') ? b.slice(1) : `-${b}`;
  return moneyAdd(a, negated);
}
