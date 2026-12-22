import type { PermissionKey } from '@/lib/permissions';

/** Permissions accepted by the delivery-attention resolution action and its UI. */
export const DELIVERY_ATTENTION_PERMISSIONS = [
  'orders.mark_dispatched',
  'returns.delivery_result',
  'returns.process',
  'returns.outcome',
] as const satisfies readonly PermissionKey[];

export function canResolveDeliveryAttention(has: (key: PermissionKey) => boolean): boolean {
  return DELIVERY_ATTENTION_PERMISSIONS.some((permission) => has(permission));
}
