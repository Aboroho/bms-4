import { describe, expect, it } from 'vitest';
import { isOrderReferenceMessage, parseOrderReference } from '@/features/communications/domain/order-reference';

/*
 * The "orderid:<order_id>" convention: parsed ONLY when the outgoing message
 * text begins with the literal prefix (case-insensitive); the first
 * non-whitespace token after the colon is the actual BMS order ID. Everything
 * else — a prefix appearing mid-text, an empty token — is not a reference.
 */

describe('orderid: parsing', () => {
  it('parses the first token after the prefix at the start of the text', () => {
    expect(parseOrderReference('orderid:clxyz12345')).toEqual({ orderId: 'clxyz12345' });
    expect(parseOrderReference('orderid:clxyz12345 please check')).toEqual({ orderId: 'clxyz12345' });
    expect(parseOrderReference('  orderid:abc-123 rest')).toEqual({ orderId: 'abc-123' });
  });

  it('is case-insensitive on the prefix but keeps the id exactly as written', () => {
    expect(parseOrderReference('OrderID:CLXYZ999')).toEqual({ orderId: 'CLXYZ999' });
    expect(parseOrderReference('ORDERID:abc')).toEqual({ orderId: 'abc' });
  });

  it('rejects text that does not begin with the literal prefix', () => {
    expect(parseOrderReference('please use orderid:abc123')).toBeNull();
    expect(parseOrderReference('the orderid: is missing')).toBeNull();
    expect(parseOrderReference('orderid:')).toBeNull();
    expect(parseOrderReference('orderid:   ')).toBeNull();
    expect(parseOrderReference('')).toBeNull();
    expect(parseOrderReference(null)).toBeNull();
    expect(parseOrderReference(undefined)).toBeNull();
    expect(parseOrderReference('order:abc123')).toBeNull();
  });

  it('flags reference messages so they can be hidden from conversation display', () => {
    expect(isOrderReferenceMessage('orderid:abc')).toBe(true);
    expect(isOrderReferenceMessage('hello orderid:abc')).toBe(false);
  });
});
