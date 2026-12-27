import { describe, expect, it } from 'vitest';
import { isOrderReferenceMessage, parseOrderReference } from '@/features/communications/domain/order-reference';

/*
 * The "ordercode:<ORDER_CODE>" convention: parsed ONLY when the outgoing
 * message text BEGINS with the literal prefix (case-insensitive, leading
 * whitespace ignored); the first non-whitespace token after the colon is
 * the human-readable order code. The legacy "orderid:" alias still parses
 * (for flagging) but its token is an order CODE — never a database ID.
 * A reference mid-message, an empty token, or a missing colon is not a
 * reference.
 */

describe('ordercode: parsing', () => {
  it('parses the order code token at the start of the text', () => {
    expect(parseOrderReference('ordercode:ORD-000123')).toEqual({ orderCode: 'ORD-000123' });
    expect(parseOrderReference('ordercode:TSN-10245')).toEqual({ orderCode: 'TSN-10245' });
  });

  it('allows additional message text after the order code', () => {
    expect(parseOrderReference('ordercode:ORD-000123 Your parcel will be dispatched tomorrow.')).toEqual({
      orderCode: 'ORD-000123',
    });
  });

  it('ignores leading whitespace and whitespace after the colon', () => {
    expect(parseOrderReference('  ordercode:ORD-000123 rest')).toEqual({ orderCode: 'ORD-000123' });
    expect(parseOrderReference('ordercode:  ORD-000123')).toEqual({ orderCode: 'ORD-000123' });
    expect(parseOrderReference('\n\tordercode:ORD-000123')).toEqual({ orderCode: 'ORD-000123' });
  });

  it('is case-insensitive on the prefix but keeps the code exactly as written', () => {
    expect(parseOrderReference('OrderCode:ord-000123')).toEqual({ orderCode: 'ord-000123' });
    expect(parseOrderReference('ORDERCODE:ORD-1')).toEqual({ orderCode: 'ORD-1' });
  });

  it('rejects empty or malformed references', () => {
    expect(parseOrderReference('ordercode:')).toBeNull();
    expect(parseOrderReference('ordercode:   ')).toBeNull();
    expect(parseOrderReference('ordercode')).toBeNull();
    expect(parseOrderReference('ordercode ORD-000123')).toBeNull(); // missing colon
    expect(parseOrderReference('ordercodeORD-000123')).toBeNull(); // missing colon
    expect(parseOrderReference(':ORD-000123')).toBeNull();
    expect(parseOrderReference('')).toBeNull();
    expect(parseOrderReference(null)).toBeNull();
    expect(parseOrderReference(undefined)).toBeNull();
  });

  it('never extracts a reference from the middle of an ordinary message', () => {
    expect(parseOrderReference('please use ordercode:ORD-000123')).toBeNull();
    expect(parseOrderReference('the ordercode: is missing')).toBeNull();
    expect(parseOrderReference('Your ordercode:ORD-000123 ships today')).toBeNull();
    expect(parseOrderReference('Just a normal customer message')).toBeNull();
    expect(parseOrderReference('order:ORD-000123')).toBeNull(); // different word entirely
  });

  it('flags canonical reference messages so they can be hidden from conversation display', () => {
    expect(isOrderReferenceMessage('ordercode:ORD-000123')).toBe(true);
    expect(isOrderReferenceMessage('  ordercode:ORD-000123 dispatched')).toBe(true);
    expect(isOrderReferenceMessage('hello ordercode:ORD-000123')).toBe(false);
    expect(isOrderReferenceMessage('ordercode:')).toBe(false);
  });
});

describe('legacy orderid: alias', () => {
  it('still parses for flagging, with the token interpreted as an order code', () => {
    expect(parseOrderReference('orderid:ORD-000123')).toEqual({ orderCode: 'ORD-000123' });
    expect(parseOrderReference('OrderID:ORD-000123 please check')).toEqual({ orderCode: 'ORD-000123' });
    expect(isOrderReferenceMessage('orderid:abc')).toBe(true);
    expect(isOrderReferenceMessage('hello orderid:abc')).toBe(false);
  });

  it('parses a database-id-shaped token as a code (resolution will simply not match it)', () => {
    // The parser cannot know whether a token is a code or an internal id —
    // resolution only ever matches Order codes, so a cuid token matches
    // nothing. Parsing it still flags the message as a system reference.
    expect(parseOrderReference('orderid:clxyz12345')).toEqual({ orderCode: 'clxyz12345' });
  });
});
