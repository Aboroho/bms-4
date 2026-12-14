import { dec, discountAmount, lineAmount, money, type Decimal, type DiscountInput } from '@/lib/money';

/**
 * Order pricing, pure functions.
 *
 * Line amount = quantity × unitPrice − line discount. The order total adds the
 * delivery charge and subtracts the order-level discount. Everything is
 * computed server-side from submitted inputs; the client copy exists only so
 * the form can show a running total.
 */
export type LinePricingInput = {
  quantity: number;
  unitPrice: string | number;
  discountType?: 'FIXED' | 'PERCENT' | null;
  discountValue?: string | number | null;
};

export type OrderPricingInput = {
  lines: LinePricingInput[];
  deliveryCharge?: string | number | null;
  orderDiscountType?: 'FIXED' | 'PERCENT' | null;
  orderDiscountValue?: string | number | null;
};

export type OrderPricing = {
  grossAmount: Decimal;
  lineDiscountTotal: Decimal;
  orderDiscountAmount: Decimal;
  deliveryCharge: Decimal;
  customerCollectable: Decimal;
  lines: Array<{ gross: Decimal; discount: Decimal; total: Decimal; unitPrice: Decimal }>;
};

export function priceOrder(input: OrderPricingInput): OrderPricing {
  const lines = input.lines.map((line) => {
    const unitPrice = money(dec(line.unitPrice));
    const gross = lineAmount(line.quantity, unitPrice);
    const discount: Decimal = line.discountType && line.discountValue !== null && line.discountValue !== undefined
      ? discountAmount(gross, { type: line.discountType as DiscountInput['type'], value: line.discountValue })
      : dec(0);
    return { gross, discount, total: money(gross.minus(discount)), unitPrice };
  });
  const grossAmount = money(lines.reduce((sum, line) => sum.plus(line.gross), dec(0)));
  const lineDiscountTotal = money(lines.reduce((sum, line) => sum.plus(line.discount), dec(0)));
  const netLines = money(grossAmount.minus(lineDiscountTotal));
  const orderDiscountAmount = input.orderDiscountType
    ? discountAmount(netLines, { type: input.orderDiscountType, value: input.orderDiscountValue })
    : dec(0);
  const deliveryCharge = money(dec(input.deliveryCharge));
  const customerCollectable = money(netLines.minus(orderDiscountAmount).plus(deliveryCharge));
  return { grossAmount, lineDiscountTotal, orderDiscountAmount, deliveryCharge, customerCollectable, lines };
}

export function payableAfterAdvance(collectable: Decimal | string | number, amountPaid: Decimal | string | number | null | undefined): Decimal {
  return money(dec(collectable).minus(dec(amountPaid)));
}
