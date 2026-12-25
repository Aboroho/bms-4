import type { FieldErrors } from '@/lib/errors';

/**
 * Turning a rejected save into something the person in front of the screen can
 * actually act on.
 *
 * The action guards answer a schema failure with the generic "Please fix the
 * highlighted fields." plus a `fieldErrors` map keyed by the schema's field
 * names. That message is only true when every rejected field is on screen. A
 * focused form — the order line editor, a note dialog — submits a payload much
 * narrower than the schema it used to go through, so a rejection could name a
 * field that is nowhere in the visible form and leave the user hunting for a
 * highlight that does not exist.
 *
 * This module decides, for a given set of fields the form actually renders,
 * what to say instead. It is pure and has no React or server dependency, so
 * both client forms and tests can use it.
 */

export const GENERIC_FIELD_ERROR = 'Please fix the highlighted fields.';

/** Human labels for schema field names, for the fields a form may not show. */
const FIELD_LABELS: Record<string, string> = {
  customerName: 'Customer name',
  customerPhone: 'Customer phone',
  customerAltPhone: 'Alternate phone',
  deliveryAddress: 'Delivery address',
  deliveryDistrict: 'District',
  deliveryUpazila: 'Upazila',
  deliveryNote: 'Delivery note',
  internalNote: 'Internal note',
  courierNote: 'Courier note',
  holdUntil: 'Hold until',
  reason: 'Reason',
  lines: 'Order items',
  deliveryCharge: 'Delivery charge',
  orderDiscountValue: 'Order discount',
  orderId: 'Order',
  expectedVersion: 'Order version',
  idempotencyKey: 'Submission key',
};

/** A readable name for a schema field path (`lines.0.quantity` → "Order items"). */
export function labelForField(path: string): string {
  const root = path.split('.')[0] ?? path;
  return FIELD_LABELS[root] ?? root.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/^./, (character) => character.toUpperCase());
}

export type ActionFailure = {
  ok: false;
  error: string;
  code?: string;
  fieldErrors?: FieldErrors;
};

/**
 * Build the message a form should show for a failed action.
 *
 * @param failure      The `ok: false` result returned by the server action.
 * @param visibleFields Field names this form actually renders a control for.
 *                      A rejection naming anything else is a hidden-field or
 *                      form-level failure and must be spelled out.
 */
export function actionErrorMessage(failure: ActionFailure, visibleFields: readonly string[] = []): string {
  const entries = Object.entries(failure.fieldErrors ?? {});
  if (entries.length === 0) {
    // No field detail: the server's own sentence is the useful message. The
    // generic one on its own tells nobody anything.
    return failure.error === GENERIC_FIELD_ERROR
      ? 'Some of the submitted values were rejected. Check the details and try again.'
      : failure.error;
  }

  const visible = new Set(visibleFields);
  const hidden = entries.filter(([path]) => !visible.has(path.split('.')[0] ?? path));
  if (hidden.length === 0) {
    // Everything that was rejected is on screen, so pointing at the fields is
    // exactly right.
    return failure.error;
  }

  const detail = hidden
    .map(([path, messages]) => {
      const message = (Array.isArray(messages) ? messages[0] : messages) ?? 'is not valid';
      return `${labelForField(path)}: ${message}`;
    })
    .join('; ');

  /*
   * At least one rejected field is not part of this form. Say which one and
   * why, and do not pretend there is something highlighted to look at.
   */
  const formLevel = entries.find(([path]) => path === '_form');
  if (formLevel) {
    const message = (Array.isArray(formLevel[1]) ? formLevel[1][0] : formLevel[1]) ?? failure.error;
    return hidden.length === 1 ? message : `${message} (${detail})`;
  }
  return `This change could not be saved — ${detail}.`;
}
