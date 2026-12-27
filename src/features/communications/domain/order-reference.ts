/**
 * The "ordercode:<ORDER_CODE>" convention — pure parsing rules.
 *
 * Staff send a message (from Meta Business Suite, or from the in-app
 * composer) whose text begins with the literal prefix `ordercode:`
 * (case-insensitive). The first non-whitespace token after the colon is the
 * HUMAN-READABLE order code exactly as displayed in BMS (`Order.code`, e.g.
 * `ORD-000123`) — NEVER the internal database `Order.id`. Additional message
 * text may follow the code. Nothing else is guessed: a reference appearing
 * mid-message is not a reference, and Meta's message ID is never an order
 * identifier.
 *
 * Legacy compatibility: the old `orderid:` prefix is still RECOGNISED (so
 * historical reference messages keep being flagged as system references),
 * but its token is resolved as an order CODE only — the former database-ID
 * lookup was removed. A token that is an internal id simply matches no
 * order code. New guidance always uses `ordercode:`.
 */

const ORDER_REFERENCE_PATTERN = /^(?:ordercode|orderid):\s*(\S+)/i;

export type ParsedOrderReference = {
  /** The human-readable order code token (`Order.code`) as written by staff. */
  orderCode: string;
};

/**
 * Parses an order reference from outgoing message text. Returns null unless
 * the text BEGINS (after optional leading whitespace) with the literal
 * prefix `ordercode:` — or the legacy alias `orderid:` — (case-insensitive)
 * and a non-empty token follows the colon. The token is returned verbatim;
 * case/normalization rules are applied at resolution time.
 */
export function parseOrderReference(text: string | null | undefined): ParsedOrderReference | null {
  if (!text) return null;
  const match = ORDER_REFERENCE_PATTERN.exec(text.trimStart());
  if (!match) return null;
  const orderCode = match[1]?.trim() ?? '';
  if (!orderCode) return null;
  return { orderCode };
}

/** True for any text that is an order reference and therefore a system/reference message. */
export function isOrderReferenceMessage(text: string | null | undefined): boolean {
  return parseOrderReference(text) !== null;
}
