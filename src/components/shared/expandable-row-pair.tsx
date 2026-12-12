'use client';

import * as React from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { cn } from '@/lib/utils';
import { TableCell, TableRow } from '@/components/ui/table';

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

  return (
    <>
      <TableRow data-state={open ? 'expanded' : 'collapsed'}>
        <TableCell className="sticky left-0 z-20 w-9 bg-card pr-0">
          <button
            type="button"
            onClick={() => setOpen((current) => !current)}
            aria-expanded={open}
            aria-label={open ? (expandedLabel ?? `Collapse ${label}`) : `Expand ${label}`}
            className="flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {open ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
          </button>
        </TableCell>
        {cells}
      </TableRow>
      {open ? (
        <TableRow className="bg-muted/20 hover:bg-muted/20">
          <TableCell colSpan={columnCount} className="p-0">
            <div className="border-l-2 border-primary/40 px-4 py-3 sm:px-6">{detail}</div>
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
  return (
    <div className={cn(className, open && openClassName)}>
      <div className="p-4">{children}</div>
      <button
        type="button"
        onClick={() => setOpen((current) => !current)}
        aria-expanded={open}
        className="flex w-full items-center justify-center gap-1.5 border-t bg-muted/30 px-4 py-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <ChevronDown className={cn('size-3.5 transition-transform', open && 'rotate-180')} aria-hidden />
        {open ? 'Hide details' : label}
      </button>
      {open ? <div className="mobile-data-card border-t bg-muted/20 px-4 py-3">{detail}</div> : null}
    </div>
  );
}
