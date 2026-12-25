import type { ReactNode } from 'react';
import { PackageSearch } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import { LINE_STATUS_LABELS, LINE_STATUS_TONES, STATUS_TONE_CLASSES } from '@/features/orders/domain/policies/order-status.policy';
import { formatMoney } from '@/lib/money';
import type { OrderListCardRow } from '@/features/orders/application/queries/order-list';

const CHANNEL_LABELS: Record<string, string> = { FACEBOOK: 'Facebook', IN_STORE: 'In-store', OTHER: 'Other', WEBSITE: 'Website' };

/** Store/channel snapshot and line items for the expanded order card. */
export function OrderExpandedRow({ order }: { order: OrderListCardRow }) {
  const units = order.lines.reduce((total, line) => total + line.quantity, 0);
  const linesHeadingId = `order-lines-${order.id}`;
  const snapshotHeadingId = `order-snapshot-${order.id}`;

  return (
    <div className="grid min-w-0 grid-cols-1 gap-3 xl:grid-cols-2">
      {/* The mobile reading order is store/channel first; desktop reverses the
          columns. Sections sit directly on the tinted expanded background — no
          nested bordered cards inside the already-bounded expanded area. */}
      <section
        data-order-expanded-section="store-channel"
        aria-labelledby={snapshotHeadingId}
        className="order-1 min-w-0 xl:order-2"
      >
        <h3 id={snapshotHeadingId} className="sr-only">Store and Channel</h3>
        <dl className="grid min-w-0 grid-cols-2 gap-x-3 gap-y-1">
          <SnapshotField label="Store">{order.store.name}</SnapshotField>
          <SnapshotField label="Channel">{CHANNEL_LABELS[order.channel] ?? order.channel}</SnapshotField>
        </dl>
      </section>

      <section
        data-order-expanded-section="line-items"
        aria-labelledby={linesHeadingId}
        className="order-2 min-w-0 space-y-2 xl:order-1"
      >
        <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <h3 id={linesHeadingId} className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
            <PackageSearch className="size-4 text-muted-foreground" aria-hidden="true" /> Line items
          </h3>
          <p className="text-xs tabular-nums text-muted-foreground">
            {order.lines.length} {order.lines.length === 1 ? 'line' : 'lines'} · {units} {units === 1 ? 'unit' : 'units'}
          </p>
        </div>
        {order.lines.length === 0 ? (
          <p className="rounded-lg border px-3 py-2 text-sm text-muted-foreground">No line items</p>
        ) : (
          <ul className="divide-y rounded-lg border bg-background/60">
            {order.lines.map((line) => (
              <li key={line.id} className="flex min-w-0 items-start gap-2 px-2 py-2 sm:gap-2.5 sm:px-2.5">
                {line.stockItem?.imageUrl || line.stockItem?.product.primaryImage ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    loading="lazy"
                    decoding="async"
                    src={line.stockItem.imageUrl ?? line.stockItem.product.primaryImage ?? ''}
                    alt=""
                    className="size-8 shrink-0 rounded border object-cover sm:size-9"
                  />
                ) : (
                  <span className="flex size-8 shrink-0 items-center justify-center rounded border bg-muted text-muted-foreground sm:size-9">
                    <PackageSearch className="size-3.5" aria-hidden="true" />
                  </span>
                )}

                <div className="min-w-0 flex-1">
                  <p className="break-words text-sm font-medium leading-snug text-foreground">
                    {line.productTitle}
                    {line.variantLabel ? <span className="font-normal text-muted-foreground"> · {line.variantLabel}</span> : null}
                  </p>
                  <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
                    <span className="min-w-0 break-all font-mono text-xs leading-snug text-muted-foreground">{line.sku}</span>
                    <Badge
                      variant="outline"
                      className={cn(
                        'max-w-full whitespace-normal break-words px-1.5 py-0.5 text-xs leading-tight',
                        STATUS_TONE_CLASSES[LINE_STATUS_TONES[line.status]],
                      )}
                    >
                      {LINE_STATUS_LABELS[line.status]}
                    </Badge>
                  </div>
                </div>

                <div className="shrink-0 text-right text-xs leading-snug tabular-nums sm:text-xs">
                  <p className="text-muted-foreground">
                    {line.quantity} × {formatMoney(line.unitPrice)}
                  </p>
                  <p className="font-semibold text-foreground">{formatMoney(line.lineTotal)}</p>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function SnapshotField({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0 space-y-0.5">
      <dt className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words text-sm leading-snug text-foreground">{children}</dd>
    </div>
  );
}
