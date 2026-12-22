import type { ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { cn } from '@/lib/utils';
import { formatMoney, type Decimal } from '@/lib/money';

/**
 * Presentational pieces of the courier-payment detail page.
 *
 * The page owns every number and where it came from; these components only
 * render them, so the summary, the count indicators and the "more details"
 * disclosure stay free of data access and of permission logic.
 */

type FigureValue = Decimal | null;

type SummaryKey = 'received' | 'collected' | 'deliveryCharge' | 'codCharge';

const SUMMARY_BLOCKS: Array<{ key: SummaryKey; label: string; hint: string; emphasis?: boolean }> = [
  { key: 'received', label: 'Courier received', hint: 'Net payout for this payment', emphasis: true },
  { key: 'collected', label: 'Courier collected', hint: 'Collected for this payment' },
  { key: 'deliveryCharge', label: 'Delivery charge', hint: 'Payment-level courier charge' },
  { key: 'codCharge', label: 'COD charge', hint: 'Payment-level courier COD charge' },
];

/**
 * One compact block per payment-level figure: value first, then the label that
 * says where the number came from. A figure the courier never reported reads
 * "Not reported" — it is never rendered as zero.
 */
export function PaymentSummarySection({
  figures,
  sources,
  className,
}: {
  figures: Record<SummaryKey, FigureValue>;
  sources: Record<SummaryKey, string>;
  className?: string;
}) {
  return (
    <section aria-label="Courier payment figures" className={cn('grid grid-cols-2 gap-3 xl:grid-cols-4', className)}>
      {SUMMARY_BLOCKS.map((block) => {
        const value = figures[block.key];
        return (
          <div
            key={block.key}
            className={cn('flex min-w-0 flex-col rounded-lg border border-border/70 bg-card p-3', block.emphasis && 'border-primary/40 bg-primary/5')}
          >
            <p className="text-xs font-medium text-muted-foreground">{block.label}</p>
            <p
              className={cn(
                'mt-1.5 break-words tabular-nums',
                // Sized to stay on one line inside a two-column phone grid.
                value === null
                  ? 'text-sm font-normal text-muted-foreground'
                  : block.emphasis
                    ? 'text-xl font-semibold leading-tight sm:text-2xl'
                    : 'text-lg font-semibold leading-tight sm:text-xl',
              )}
            >
              {value === null ? 'Not reported' : formatMoney(value)}
            </p>
            <p className="mt-auto pt-1.5 text-[11px] leading-snug text-muted-foreground">{sources[block.key]}</p>
            <p className="text-[11px] leading-snug text-muted-foreground/80">{block.hint}</p>
          </div>
        );
      })}
    </section>
  );
}

/** Compact consignment counters with a warning tone while anything is unmatched. */
export function ConsignmentCountCard({
  total,
  matched,
  removed,
  unmatched,
  note,
}: {
  total: number;
  matched: number;
  removed: number;
  unmatched: number;
  note?: ReactNode;
}) {
  const chips = [
    { label: 'Total reported', value: total, warn: false },
    { label: 'Matched + included', value: matched, warn: false },
    { label: 'Removed', value: removed, warn: false },
    { label: 'Unmatched', value: unmatched, warn: unmatched > 0 },
  ];
  return (
    <Card className="h-full">
      <CardHeader className="pb-2">
        <CardTitle className="text-xs font-medium uppercase text-muted-foreground">Consignments</CardTitle>
      </CardHeader>
      <CardContent className="space-y-2">
        <div className="flex flex-wrap gap-2">
          {chips.map((chip) => (
            <span
              key={chip.label}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs',
                chip.warn ? 'border-warning/50 bg-warning/10 text-warning' : 'border-border/70 bg-muted/40',
              )}
            >
              <span className="text-muted-foreground">{chip.label}</span>
              <span className={cn('font-semibold tabular-nums', chip.warn && 'text-warning')}>{chip.value}</span>
            </span>
          ))}
        </div>
        {note ? <p className="text-xs leading-snug text-muted-foreground">{note}</p> : null}
      </CardContent>
    </Card>
  );
}

export type PaymentSourceRow = {
  figure: string;
  origin: string;
  reportedAs: string;
  value: FigureValue;
};

/**
 * "More payment details": the charges that do not get their own block, the
 * provenance of every figure and the detailed courier-versus-orders difference.
 * The page's full-width source table was removed; the same information lives
 * here instead of being shown twice.
 */
export function PaymentDetailsDisclosure({
  title,
  sourceTitle,
  charges,
  sourceRows,
  chargeTotal,
  chargesIncomplete,
  children,
}: {
  title: string;
  sourceTitle: string;
  charges: Array<{ label: string; sourceLabel: string; amount: FigureValue }>;
  sourceRows: PaymentSourceRow[];
  chargeTotal: Decimal | null;
  chargesIncomplete: boolean;
  children?: ReactNode;
}) {
  return (
    <Card>
      <Collapsible>
        <CardHeader className="pb-3">
          <CollapsibleTrigger className="group flex w-full items-center justify-between gap-3 text-left">
            <span className="flex min-w-0 items-center gap-2">
              <ChevronDown
                aria-hidden
                className="size-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-180"
              />
              <CardTitle className="text-base">{title}</CardTitle>
            </span>
            <span className="hidden shrink-0 text-xs font-normal text-muted-foreground sm:inline">Charges, sources &amp; difference</span>
          </CollapsibleTrigger>
        </CardHeader>
        <CollapsibleContent>
          <CardContent className="space-y-4 pt-0">
            <div className="space-y-1.5">
              <h3 className="text-xs font-medium uppercase text-muted-foreground">Other courier charges</h3>
              {charges.map((charge) => (
                <p key={charge.label} className="flex items-baseline justify-between gap-3 text-sm">
                  <span className="min-w-0">
                    <span className="text-foreground">{charge.label}</span>
                    <span className="block text-[11px] leading-snug text-muted-foreground">{charge.sourceLabel}</span>
                  </span>
                  <span className="shrink-0 tabular-nums">
                    {charge.amount === null ? <span className="text-muted-foreground">Not reported</span> : formatMoney(charge.amount)}
                  </span>
                </p>
              ))}
              <p className="flex items-baseline justify-between gap-3 border-t pt-1.5 text-sm font-medium">
                <span>Total reported</span>
                <span className="tabular-nums">
                  {chargeTotal === null ? <span className="font-normal text-muted-foreground">Not reported</span> : `${chargesIncomplete ? '≥ ' : ''}${formatMoney(chargeTotal)}`}
                </span>
              </p>
              <p className="text-xs leading-snug text-muted-foreground">
                These are the payment&apos;s own charges as the courier reported them, not a sum of matched orders; a missing fee is never treated as zero.
              </p>
            </div>

            <div className="space-y-1.5">
              <h3 className="text-xs font-medium uppercase text-muted-foreground">{sourceTitle}</h3>
              <div className="overflow-hidden rounded-md border border-border/70">
                <table className="w-full table-fixed text-left">
                  <thead>
                    <tr className="bg-muted/40 text-[11px] uppercase text-muted-foreground">
                      <th scope="col" className="w-[34%] px-3 py-1.5 font-medium">Figure</th>
                      <th scope="col" className="px-3 py-1.5 font-medium">Source</th>
                      <th scope="col" className="px-3 py-1.5 text-right font-medium">Value</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sourceRows.map((row) => (
                      <tr key={row.figure} className="border-t border-border/60 align-top">
                        <td className="px-3 py-2 text-sm font-medium">{row.figure}</td>
                        <td className="px-3 py-2 text-[11px] leading-snug text-muted-foreground">
                          <span className="block">{row.origin}</span>
                          <span className="block">{row.reportedAs}</span>
                        </td>
                        <td className="px-3 py-2 text-right text-sm tabular-nums">
                          {row.value === null ? <span className="text-muted-foreground">Not reported</span> : formatMoney(row.value)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="text-xs leading-snug text-muted-foreground">
                Payment-level figures are stored with the payment exactly as the courier reported them and never mixed with order totals. Order-level figures stay zero when nothing is matched, even if the courier reported a payment total.
              </p>
            </div>

            {children}
          </CardContent>
        </CollapsibleContent>
      </Collapsible>
    </Card>
  );
}
