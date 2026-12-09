import { describe, expect, it } from 'vitest';
import { bookConsignmentSchema, courierAccountSchema, manualTrackingSchema } from '@/features/courier/schemas';
import { createReturnSchema, inspectReturnSchema, recordRefundSchema } from '@/features/returns/schemas';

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

    const manual = manualTrackingSchema.safeParse({ orderId: 'order-1', trackingCode: 'TRK-1', consignmentId: null, note: null });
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

  it('parses a return, inspection and refund payload with null notes', () => {
    const returned = createReturnSchema.safeParse({
      orderId: 'order-1',
      lines: [{ orderLineId: 'line-1', quantity: 1, damagedQuantity: 0 }],
      reasonKind: 'WRONG_SIZE',
      note: null,
      receiveNow: true,
    });
    expect(returned.success).toBe(true);

    expect(inspectReturnSchema.safeParse({ returnEntryId: 'ret-1', restocked: 1, damaged: 0, note: null }).success).toBe(true);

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
  });

  it('still rejects a return where damaged units exceed returned units', () => {
    const parsed = createReturnSchema.safeParse({
      orderId: 'order-1',
      lines: [{ orderLineId: 'line-1', quantity: 1, damagedQuantity: 2 }],
      reasonKind: 'DEFECTIVE',
      note: null,
      receiveNow: true,
    });
    expect(parsed.success).toBe(false);
  });
});
