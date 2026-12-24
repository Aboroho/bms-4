import type { PermissionKey } from '@/lib/permissions';

/**
 * Permissions accepted by the delivery-attention resolution action and its UI.
 * Resolving a flag means confirming that the reported outcome has been
 * recorded, so any one of the granular line-outcome permissions (or the
 * dispatch permission) is enough — the resolver still has to be authorized for
 * the order's own store.
 */
export const DELIVERY_ATTENTION_PERMISSIONS = [
  'orders.mark_dispatched',
  'orders.lines.mark_delivered',
  'returns.lines.start_processing',
  'returns.lines.mark_returned',
  'returns.lines.mark_damaged',
  'returns.lines.mark_lost',
] as const satisfies readonly PermissionKey[];

export function canResolveDeliveryAttention(has: (key: PermissionKey) => boolean): boolean {
  return DELIVERY_ATTENTION_PERMISSIONS.some((permission) => has(permission));
}
