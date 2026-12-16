import { describe, expect, it } from 'vitest';
import { bookConsignmentSchema, courierAccountSchema, manualTrackingSchema } from '@/features/courier/schemas';
import { createReturnSchema, markReturnedSchema, recordRefundSchema } from '@/features/returns/schemas';
import { changeOrderStatusSchema, createOrderSchema, recordLineStatusChangesSchema } from '@/features/orders/schemas';
import { addOrderToPaymentSchema, recordCourierPaymentSchema, unallocatePaymentSchema, updatePaymentTotalsSchema } from '@/features/payments/schemas';
import { createUserSchema } from '@/features/admin/schemas';

/**
 * Forms submit the whole dialog, including the fields the user left blank, and a
 * cleared input arrives as `null` rather than being omitted. These tests pin that
 * contract: a valid payload with null optional fields parses, and the parsed value
 * is null/undefined rather than a validation error.
 */
describe('form schemas accept cleared fields', () => {
  it('parses a courier consignment with null optional fields', () => {
    const parsed = bookConsignmentSchema.safeParse({
      orderId: 'order-1',
      recipientName: 'Demo Buyer',
      recipientPhone: '01712345678',
      recipientAddress: '12 Demo Road',
      codAmount: '1160.00',
      note: null,
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.note).toBeNull();
  });

  it('parses courier credentials with cleared secrets and a manual tracking entry without a consignment id', () => {
    expect(
      courierAccountSchema.safeParse({
        provider: 'steadfast',
        isActive: false,
        isDefault: false,
        apiKey: null,
        secretKey: null,
        baseUrl: null,
        webhookUrl: null,
        webhookSecret: null,
      }).success,
    ).toBe(true);
    const settings = courierAccountSchema.parse({ provider: 'steadfast', isActive: false, isDefault: false });
    expect(settings.apiKey).toBeUndefined();
    expect(settings.providerFields).toEqual({});
    expect(courierAccountSchema.parse({ provider: 'steadfast', apiKey: '' }).apiKey).toBeNull();

    const manual = manualTrackingSchema.safeParse({ orderId: 'order-1', trackingCode: 'TRK-1', consignmentId: null, note: null, reason: 'Carrier issued this tracking code' });
    expect(manual.success).toBe(true);
  });

  it('keeps a non-empty secret and trims it', () => {
    const parsed = courierAccountSchema.parse({
      provider: 'steadfast',
      apiKey: '  api-key  ',
      secretKey: '••••1234',
    });
    expect(parsed.apiKey).toBe('api-key');
    expect(parsed.secretKey).toBe('••••1234');
  });

  it('parses a return request, a line-status return outcome, and refund payloads with null notes', () => {
    const returned = createReturnSchema.safeParse({
      orderId: 'order-1',
      lines: [{ orderLineId: 'line-1', quantity: 1 }],
      reasonKind: 'WRONG_SIZE',
      note: null,
    });
    expect(returned.success).toBe(true);

    // The return outcome is a set of (line, quantity, target status) changes — there
    // is no receipt sub-table and therefore no disposition field (policy §8–§12).
    const receipt = markReturnedSchema.safeParse({
      orderId: 'order-1',
      storeId: 'store-1',
      changes: [{ lineId: 'line-1', quantity: 1, targetStatus: 'RETURNED' }],
      reason: 'Customer returned the parcel',
    });
    expect(receipt.success).toBe(true);

    const refund = recordRefundSchema.safeParse({
      orderId: 'order-1',
      amount: '500.00',
      method: 'BKASH',
      reasonKind: 'RETURNED_ITEM',
      refundDate: null,
      note: null,
      orderLineId: null,
      overrideReason: null,
    });
    expect(refund.success).toBe(true);
    if (refund.success) expect(refund.data.orderLineId).toBeNull();

    const exchangeRefund = recordRefundSchema.safeParse({
      orderId: 'order-1',
      amount: '500.00',
      method: 'CASH',
      reasonKind: 'EXCHANGE_GOODS_NOT_RETURNED',
      refundDate: null,
      note: null,
      orderLineId: null,
      overrideReason: null,
    });
    expect(exchangeRefund.success).toBe(true);
  });

  it('keeps delivery, return, and exchange-derived statuses out of generic status changes', () => {
    for (const status of ['DELIVERED', 'PARTIALLY_DELIVERED', 'RETURN_PROCESSING', 'RETURNED', 'DAMAGED', 'EXCHANGE_PROCESSING', 'PARTIALLY_EXCHANGED', 'EXCHANGED', 'MIXED']) {
      expect(changeOrderStatusSchema.safeParse({ orderId: 'order-1', status }).success).toBe(false);
    }

    const base = {
      orderId: 'order-1',
      expectedVersion: 2,
      idempotencyKey: 'status-change-1',
      reason: 'Customer received the parcel',
      reasonKind: 'OTHER',
    };
    for (const status of ['EXCHANGE_PROCESSING', 'EXCHANGED']) {
      expect(recordLineStatusChangesSchema.safeParse({
        ...base,
        changes: [{ orderLineId: 'line-1', quantity: 1, status }],
      }).success).toBe(false);
    }
  });

  it('requires a positive quantity on every return outcome change', () => {
    const parsed = markReturnedSchema.safeParse({
      orderId: 'order-1',
      storeId: 'store-1',
      changes: [{ lineId: 'line-1', quantity: 0, targetStatus: 'RETURNED' }],
      reason: 'Customer returned the parcel',
    });
    expect(parsed.success).toBe(false);
  });
});

describe('order, payment and admin form schemas accept cleared fields', () => {
  it('parses a create-order payload where the optional inputs were left blank', () => {
    const parsed = createOrderSchema.safeParse({
      storeId: 'store-1',
      channel: 'FACEBOOK',
      orderDate: '',
      customerId: null,
      customerName: 'Walk-in Buyer',
      customerPhone: '01712345678',
      customerAltPhone: null,
      saveCustomer: true,
      internalNote: null,
      deliveryAddress: '12 Demo Road',
      deliveryDistrict: 'Bogura',
      deliveryUpazila: null,
      deliveryNote: null,
      lines: [{ stockItemId: 'item-1', quantity: 1, unitPrice: '1100.00', discountType: null, discountValue: null }],
      deliveryCharge: null,
      orderDiscountType: null,
      orderDiscountValue: null,
      amountPaid: null,
    });
    expect(parsed.success).toBe(true);
  });

  it('parses a courier payment with no charges and no date', () => {
    const parsed = recordCourierPaymentSchema.safeParse({
      provider: 'Steadfast',
      paymentId: 'PAY-1',
      paidAt: null,
      amount: '5000.00',
      deliveryCharge: null,
      codCharge: null,
      otherCharge: null,
      returnCharge: null,
      note: null,
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.deliveryCharge).toBeNull();
  });

  it('requires confirmation and a reason for manual association changes and total overrides', () => {
    const addOrder = {
      paymentId: 'payment-1',
      orderId: 'order-1',
      unmatchedReference: null,
      collectedAmount: '100.00',
      deliveryCharge: null,
      codCharge: null,
      otherCharge: null,
      returnCharge: null,
      reason: 'Statement line correction',
      confirmed: true,
    };
    expect(addOrderToPaymentSchema.safeParse(addOrder).success).toBe(true);
    expect(addOrderToPaymentSchema.safeParse({ ...addOrder, confirmed: false }).success).toBe(false);
    expect(addOrderToPaymentSchema.safeParse({ ...addOrder, reason: 'no' }).success).toBe(false);

    const remove = { paymentId: 'payment-1', associationId: 'association-1', reason: 'Wrong batch entry', confirmed: true };
    expect(unallocatePaymentSchema.safeParse(remove).success).toBe(true);
    expect(unallocatePaymentSchema.safeParse({ ...remove, confirmed: false }).success).toBe(false);

    const totals = {
      paymentId: 'payment-1',
      totalCollectedOverride: '500.00',
      totalReceivedOverride: null,
      reason: 'Courier statement correction',
      confirmed: true,
    };
    expect(updatePaymentTotalsSchema.safeParse(totals).success).toBe(true);
    expect(updatePaymentTotalsSchema.safeParse({ ...totals, totalReceivedOverride: '-1.00' }).success).toBe(false);
  });

  it('parses staff and role forms with blank optional fields', () => {
    const parsed = createUserSchema.safeParse({
      name: 'New Clerk',
      email: 'clerk@bms.local',
      username: 'clerk.one',
      phone: null,
      roleId: 'role-1',
      storeIds: ['store-1'],
      primaryStoreId: null,
      password: 'Passw0rd1',
      mustChangePassword: true,
    });
    expect(parsed.success).toBe(true);
  });

  it('still requires a valid phone number and blocks an invalid one', () => {
    const parsed = createOrderSchema.safeParse({
      storeId: 'store-1',
      channel: 'FACEBOOK',
      orderDate: '',
      customerId: null,
      customerName: 'Walk-in Buyer',
      customerPhone: '12345',
      customerAltPhone: null,
      saveCustomer: true,
      internalNote: null,
      deliveryAddress: '12 Demo Road',
      deliveryDistrict: 'Bogura',
      deliveryUpazila: null,
      deliveryNote: null,
      lines: [{ stockItemId: 'item-1', quantity: 1, unitPrice: '1100.00', discountType: null, discountValue: null }],
      deliveryCharge: null,
      orderDiscountType: null,
      orderDiscountValue: null,
      amountPaid: null,
    });
    expect(parsed.success).toBe(false);
  });
});
