/**
 * The "orderid:<order_id>" convention — pure parsing rules.
 *
 * Staff send a message through Meta Business Suite whose text begins with the
 * literal prefix `orderid:` (case-insensitive). The webhook receives the
 * outgoing Page message echo and uses the first non-whitespace token after
 * the colon as the BMS order ID. Nothing else is guessed: Meta's message ID is
 * never an order ID, and order codes are not accepted unless the token is an
 * actual order ID that the server can resolve.
 */

const ORDER_REFERENCE_PATTERN = /^orderid:\s*(\S+)/i;

export type ParsedOrderReference = {
  /** The raw token following `orderid:` — an actual BMS order id, never a code. */
  orderId: string;
};

/**
 * Parses an order reference from outgoing message text. Returns null unless
 * the text BEGINS with the literal prefix `orderid:` (case-insensitive) and a
 * non-empty token follows.
 */
export function parseOrderReference(text: string | null | undefined): ParsedOrderReference | null {
  if (!text) return null;
  const match = ORDER_REFERENCE_PATTERN.exec(text.trimStart());
  if (!match) return null;
  const orderId = match[1]?.trim() ?? '';
  if (!orderId) return null;
  return { orderId };
}

/** True for any text that is an order reference and therefore a system/reference message. */
export function isOrderReferenceMessage(text: string | null | undefined): boolean {
  return parseOrderReference(text) !== null;
}
