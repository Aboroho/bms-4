import { cn } from '@/lib/utils';
import { can } from '@/lib/auth/authorize';

/** Horizontal, wrap-friendly container for filter forms. */
/**
 * Filter surface.
 *
 * Below `sm` it is a single column: each control takes a full row instead of
 * four of them competing for 320px. From `sm` up the controls flow side by side
 * as before. `min-w-0` on the column is what allows a child control to shrink
 * below its intrinsic width rather than pushing the card wider than the screen.
 */
export function FiltersBar({ children, className, actions }: { children: React.ReactNode; className?: string; actions?: React.ReactNode }) {
  return (
    <div className={cn('flex flex-col gap-3 rounded-2xl border border-border/80 bg-card p-3 shadow-sm shadow-foreground/[0.02] sm:flex-row sm:flex-wrap sm:items-end', className)}>
      <div className="flex min-w-0 flex-1 flex-col items-stretch gap-2 sm:flex-row sm:flex-wrap sm:items-end">
        {children}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}

const controlClass =
  'h-10 min-h-11 w-full rounded-lg border border-input bg-background px-3 text-sm shadow-xs transition-[border-color,box-shadow] focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/40 focus-visible:outline-none sm:w-auto md:min-h-0';

/**
 * A filter control with a sensible width.
 *
 * Every filter started out as `w-[240px]` and so on: fine on a desktop, wider
 * than a phone's whole content area. Below `sm` these controls take the full
 * width of their row; from `sm` up they go back to their hand-picked width.
 *
 * The classes are written out rather than built from a number, because Tailwind
 * only generates a class it can find as a literal string in the source. `min-w-0`
 * is what lets a flex child actually shrink — without it an input's intrinsic
 * width wins and the row overflows anyway.
 */
const FILTER_WIDTHS = {
  160: 'w-full min-w-0 sm:w-[160px]',
  170: 'w-full min-w-0 sm:w-[170px]',
  200: 'w-full min-w-0 sm:w-[200px]',
  220: 'w-full min-w-0 sm:w-[220px]',
  230: 'w-full min-w-0 sm:w-[230px]',
  240: 'w-full min-w-0 sm:w-[240px]',
  260: 'w-full min-w-0 sm:w-[260px]',
} as const;

export function filterWidthClass(width: keyof typeof FILTER_WIDTHS): string {
  return FILTER_WIDTHS[width];
}

/** A plain GET form so filters work without JavaScript and share clean URLs. */
export function FilterForm({ action, children, className }: { action: string; children: React.ReactNode; className?: string }) {
  return (
    <form method="get" action={action} className={cn('contents', className)}>
      {children}
    </form>
  );
}

export function filterInputClass() {
  return controlClass;
}
