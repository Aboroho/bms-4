import { cn } from '@/lib/utils';

/** Horizontal, wrap-friendly container for filter forms. */
export function FiltersBar({ children, className, actions }: { children: React.ReactNode; className?: string; actions?: React.ReactNode }) {
  return (
    <div className={cn('flex flex-col gap-3 rounded-xl border bg-card p-3 sm:flex-row sm:flex-wrap sm:items-end', className)}>
      <div className="flex flex-1 flex-wrap items-end gap-2">{children}</div>
      {actions ? <div className="flex items-center gap-2">{actions}</div> : null}
    </div>
  );
}

const controlClass =
  'h-9 rounded-md border border-input bg-transparent px-2.5 text-sm shadow-xs focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none';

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
