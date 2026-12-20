'use client';

import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import { LOW_STOCK } from '@/features/orders/ui/hooks/use-order-product-picker';

export function StockHint({
  available,
  inStore,
  requested = 1,
  className,
}: {
  available: number | undefined;
  inStore: boolean;
  requested?: number;
  className?: string;
}) {
  const badgeClassName = cn('ml-2 text-[10px]', className);
  if (available === undefined) {
    return (
      <Badge variant="muted" className={badgeClassName}>
        Checking…
      </Badge>
    );
  }
  const shortBy = requested - available;
  if (shortBy > 0) {
    if (inStore) {
      return (
        <Badge variant="destructive" className={badgeClassName}>
          {available <= 0 ? 'Out of stock' : `Only ${available} available`}
        </Badge>
      );
    }
    return (
      <Badge variant="info" className={badgeClassName}>
        {available <= 0 ? `Pre-order, short by ${requested}` : `Pre-order, short by ${shortBy}`}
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

