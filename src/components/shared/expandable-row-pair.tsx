'use client';

import * as React from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { cn } from '@/lib/utils';
import { TableCell, TableRow } from '@/components/ui/table';
import { can } from '@/lib/auth/authorize';

/**
 * One table row that can open in place, plus the detail row it reveals.
 *
 * Only this pair is a client component; the table around it stays on the server.
 * That matters because `DataTable` receives `columns` whose cells are functions —
 * a function cannot be handed to a client component, so making the whole table
 * client is not an option. Here the cells arrive already rendered as nodes, and
 * the only thing that needs state is the open/closed flag.
 *
 * The state lives per row rather than in one set on the table: a re-render of the
 * server data keeps each pair mounted (keyed by the row id), so nothing someone
 * is reading collapses underneath them.
 */
export function ExpandableRowPair({
  cells,
  detail,
  label,
  expandedLabel,
  columnCount,
}: {
  /** The row's own cells, built by the server. */
  cells: React.ReactNode;
  /** The panel to reveal. */
  detail: React.ReactNode;
  /** Accessible name for the toggle, e.g. the order code. */
  label: string;
  /** Same, once open. */
  expandedLabel?: string;
  /** Cells plus the expander cell. */
  columnCount: number;
}) {
  const [open, setOpen] = React.useState(false);
  const panelId = React.useId();

  return (
    <>
      <TableRow data-state={open ? 'expanded' : 'collapsed'}>
        <TableCell className="sticky left-0 z-20 w-10 bg-card px-1.5">
          <button
            type="button"
            onClick={() => setOpen((current) => !current)}
            aria-expanded={open}
            aria-controls={open ? panelId : undefined}
            aria-label={open ? (expandedLabel ?? `Collapse ${label}`) : `Expand ${label}`}
            data-mobile-compact
            className="flex size-8 items-center justify-center rounded-lg border border-transparent text-muted-foreground transition-colors hover:border-border hover:bg-primary/5 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {open ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
          </button>
        </TableCell>
        {cells}
      </TableRow>
      {open ? (
        <TableRow id={panelId} className="bg-primary/[0.025] hover:bg-primary/[0.025]">
          <TableCell colSpan={columnCount} className="p-0">
            <div className="border-l-2 border-primary/50 px-4 py-4 sm:px-6">{detail}</div>
          </TableCell>
        </TableRow>
      ) : null}
    </>
  );
}

/**
 * A mobile card disclosure for the same detail shown by the desktop row expander.
 *
 * This must remain a client component: `DataTable` itself is a server component
 * because its columns are renderer functions. It can hand this control already
 * rendered card/detail nodes, but it cannot own the disclosure state itself.
 */
export function MobileDisclosure({
  detail,
  label,
  children,
  className,
  openClassName,
}: {
  detail: React.ReactNode;
  label: string;
  children: React.ReactNode;
  className?: string;
  openClassName?: string;
}) {
  const [open, setOpen] = React.useState(false);
  const panelId = React.useId();
  return (
    <div className={cn(className, open && openClassName)}>
      <div className="p-4">{children}</div>
      <button
        type="button"
        onClick={() => setOpen((current) => !current)}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        data-mobile-compact
        className="flex min-h-11 w-full items-center justify-between gap-2 border-t bg-muted/30 px-4 py-2.5 text-left text-xs font-semibold text-muted-foreground transition-colors hover:bg-primary/[0.04] hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <span>{open ? 'Hide details' : label}</span>
        <ChevronDown className={cn('size-4 shrink-0 transition-transform', open && 'rotate-180')} aria-hidden />
      </button>
      {open ? <div id={panelId} className="mobile-data-card border-t border-border/70 bg-muted/20 px-4 py-4">{detail}</div> : null}
    </div>
  );
}
