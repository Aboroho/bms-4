'use client';

import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import { LOW_STOCK } from '@/features/orders/ui/hooks/use-order-product-picker';
import { can } from '@/lib/auth/authorize';

/**
 * Availability for one variant in the order picker: `selected store (visible
 * scope)`.
 *
 * The first figure is the store the order will be picked from — deliberately
 * not the sum of every order-creation store. The parenthesised figure is the
 * combined stock across the deduplicated order-creation and stock-visibility
 * stores. Only AVAILABLE counts, so booked, in-air and incoming transit never
 * make either number look better than it is.
 *
 * `undefined` means the figure has not arrived yet; that is not zero and is
 * never rendered as a shortage.
 */
export function StockHint({
  available,
  visible,
  inStore,
  requested = 1,
  className,
}: {
  available: number | undefined;
  /** Combined visible-scope AVAILABLE. Omitted for the in-store flow. */
  visible?: number | undefined;
  inStore: boolean;
  requested?: number;
  className?: string;
}) {
  const badgeClassName = cn('ml-2 text-xs', className);
  if (available === undefined || (!inStore && visible === undefined)) {
    return (
      <Badge variant="muted" className={badgeClassName}>
        Checking…
      </Badge>
    );
  }
  const figures = `${available} (${visible ?? available})`;

  if (inStore) {
    const shortBy = requested - available;
    if (shortBy > 0) {
      return (
        <Badge variant="destructive" className={badgeClassName}>
          {available <= 0 ? 'Out of stock' : `Only ${available} available`}
        </Badge>
      );
    }
    if (available <= LOW_STOCK) {
      return (
        <Badge variant="warning" className={badgeClassName}>
          Low ({available})
        </Badge>
      );
    }
    return (
      <Badge variant="success" className={badgeClassName}>
        In stock ({available})
      </Badge>
    );
  }

  const shortHere = requested > available;
  const shortEverywhere = requested > (visible ?? 0);
  if (!shortHere) {
    return (
      <Badge variant={available <= LOW_STOCK ? 'warning' : 'success'} className={badgeClassName}>
        {available <= LOW_STOCK ? 'Low' : 'In stock'} {figures}
      </Badge>
    );
  }
  if (!shortEverywhere) {
    // Case B: covered by another permitted store, so the order parks On hold.
    return (
      <Badge variant="info" className={badgeClassName}>
        {figures} · transfer possible
      </Badge>
    );
  }
  // Case C: not enough anywhere this user can see.
  return (
    <Badge variant="destructive" className={badgeClassName}>
      {figures} · pre-order
    </Badge>
  );
}

/**
 * The sentence that explains a shortage, kept small and directly beside the
 * variant it belongs to rather than in a panel across the dialog.
 */
export function StockScopeNote({
  sku,
  available,
  visible,
  requested,
  inStore,
}: {
  sku: string;
  available: number | undefined;
  visible?: number | undefined;
  requested: number;
  inStore: boolean;
}) {
  if (inStore || available === undefined || visible === undefined) return null;
  const shortHere = requested > available;
  if (!shortHere) return null;
  if (requested <= visible) {
    return (
      <p className="mt-1 text-xs leading-snug text-info-foreground">
        {sku}: the selected store has {available}, so it cannot cover {requested}. {visible} unit{visible === 1 ? '' : 's'} exist in
        other stores you can use — the order will start <span className="font-medium">On hold</span> with a{' '}
        <span className="font-medium">Store transfer requested</span> label until the stock moves here.
      </p>
    );
  }
  return (
    <p className="mt-1 text-xs leading-snug text-destructive">
      {sku}: only {visible} unit{visible === 1 ? '' : 's'} are available across every store you can use, so {requested} cannot be
      covered. The order will start as a <span className="font-medium">Pre-order</span>. Incoming transit and in-air stock are not
      counted here.
    </p>
  );
}
