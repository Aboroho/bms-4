import type { PermissionKey } from '@/lib/permissions';

/**
 * Order channels and the per-channel creation capability each one needs.
 *
 * `orders.create` alone no longer opens every channel: a role must also hold
 * the channel's own capability (`orders.create.facebook`, …) in the target
 * store, and every channel capability in turn requires `orders.create` in the
 * same store (see the catalogue). The identifiers and labels here are the
 * existing database values — this module only names the permission each one
 * needs, so the server command, the creation page and the form all read the
 * same mapping instead of inventing their own.
 *
 * Pure and client-safe: no server-only imports.
 */
export const ORDER_CHANNELS = ['FACEBOOK', 'IN_STORE', 'OTHER', 'WEBSITE'] as const;

export type OrderChannel = (typeof ORDER_CHANNELS)[number];

export const ORDER_CHANNEL_LABELS: Record<OrderChannel, string> = {
  FACEBOOK: 'Facebook',
  IN_STORE: 'In store',
  OTHER: 'Other',
  WEBSITE: 'Website',
};

/** The store-scoped capability a manual creation through this channel requires. */
export const ORDER_CHANNEL_PERMISSIONS: Record<OrderChannel, PermissionKey> = {
  FACEBOOK: 'orders.create.facebook',
  IN_STORE: 'orders.create.in_store',
  OTHER: 'orders.create.other',
  WEBSITE: 'orders.create.website',
};

/**
 * The preferred channel when several are authorised: Facebook first preserves
 * the form's long-standing default, otherwise the first authorised channel in
 * catalogue order wins. Returns null when no channel is authorised.
 */
export function preferredOrderChannel(authorized: readonly OrderChannel[]): OrderChannel | null {
  if (authorized.length === 0) return null;
  if (authorized.includes('FACEBOOK')) return 'FACEBOOK';
  return authorized[0]!;
}
