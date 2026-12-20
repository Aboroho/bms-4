import type { OrderDetailTabProps } from './order-detail-tab-props';

export type { OrderDetailTabProps };

/** A labelled money/text row shared by the courier and financial panels. */
export function Row({ label, value, strong = false }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={`flex justify-between gap-2 ${strong ? 'font-semibold' : ''}`}>
      <span className={strong ? '' : 'text-muted-foreground'}>{label}</span>
      <span className="tabular-nums">{value}</span>
    </div>
  );
}
