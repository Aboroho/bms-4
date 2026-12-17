"use client";

import * as React from "react";
import Link from "next/link";
import { SlidersHorizontal, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { DraggableBottomSheet } from "@/components/shared/draggable-bottom-sheet";
import { useIsMobile } from "@/components/shared/responsive-dialog";
import { cn } from "@/lib/utils";

/**
 * Shared list filter surface. On phones, the search field and icon-only filter
 * trigger stay in one compact row; every filter and both actions live in a
 * Draggable Bottom Sheet. Desktop keeps its right-side sheet.
 */
export function ResponsiveFilters({
  action,
  activeCount = 0,
  clearHref,
  title = "Filters",
  description = "Narrow the list. Apply to update results.",
  children,
  className,
  triggerLabel = "Filters",
  defaultHeight,
  search,
}: {
  action: string;
  activeCount?: number;
  clearHref?: string;
  title?: string;
  description?: string;
  children: React.ReactNode;
  className?: string;
  triggerLabel?: string;
  /** Manually selected viewport-height ratio for this filter sheet. */
  defaultHeight: number;
  /** Search remains visible beside the filter icon for fast access. */
  search?: React.ReactNode;
}) {
  const [open, setOpen] = React.useState(false);
  const isMobile = useIsMobile();
  const hasActive = activeCount > 0;
  const resetHref = clearHref ?? action;

  const renderTrigger = (onClick?: React.MouseEventHandler<HTMLButtonElement>) => (
    <Button
      type="button"
      variant={hasActive ? "soft" : "outline"}
      aria-label={`${triggerLabel}${hasActive ? `, ${activeCount} active` : ""}`}
      className="h-11 w-11 min-w-11 shrink-0 rounded-xl p-0 md:h-9 md:w-auto md:min-w-0 md:gap-2 md:px-3"
      onClick={onClick}
    >
      <SlidersHorizontal className="size-4" aria-hidden="true" />
      <span className="sr-only md:not-sr-only">{triggerLabel}</span>
      {hasActive ? (
        <Badge variant="secondary" className="ml-0.5 hidden min-w-5 justify-center px-1.5 py-0 text-[10px] md:inline-flex">
          {activeCount}
        </Badge>
      ) : null}
    </Button>
  );

  return (
    <div className={cn("flex min-w-0 items-center gap-2 rounded-xl border border-border/80 bg-card/95 p-2 shadow-sm shadow-foreground/[0.02] sm:rounded-2xl sm:p-3", className)}>
      {search ? (
        <div className="responsive-filter-search min-w-0 flex-1">{search}</div>
      ) : (
        <p className="min-w-0 flex-1 text-sm text-muted-foreground">Use filters to narrow the list.</p>
      )}

      {hasActive && clearHref ? (
        <Button asChild type="button" variant="ghost" size="sm" className="hidden shrink-0 gap-1.5 text-muted-foreground md:inline-flex">
          <Link href={clearHref}>
            <X className="size-4" />
            Clear
          </Link>
        </Button>
      ) : null}

      {isMobile ? (
        <>
          {renderTrigger(() => setOpen(true))}
          <DraggableBottomSheet
            open={open}
            onOpenChange={setOpen}
            title={title}
            description={description}
            defaultHeight={defaultHeight}
          >
            <form method="get" action={action} className="space-y-4" onSubmit={() => setOpen(false)}>
              {children}
              <div className="flex flex-col-reverse gap-2 border-t border-border/80 pt-4">
                <Button asChild type="button" variant="outline" className="w-full">
                  <Link href={resetHref} onClick={() => setOpen(false)}>Reset filters</Link>
                </Button>
                <Button type="submit" className="w-full">Apply filters</Button>
              </div>
            </form>
          </DraggableBottomSheet>
        </>
      ) : (
        <Sheet open={open} onOpenChange={setOpen}>
          <SheetTrigger asChild>{renderTrigger()}</SheetTrigger>
          <SheetContent side="right" className="flex w-full max-w-full flex-col gap-0 overflow-hidden p-0 sm:max-w-md">
            <SheetHeader className="shrink-0 border-b pr-12">
              <SheetTitle>{title}</SheetTitle>
              <SheetDescription>{description}</SheetDescription>
            </SheetHeader>
            <form method="get" action={action} className="flex min-h-0 flex-1 flex-col" onSubmit={() => setOpen(false)}>
              <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">{children}</div>
              <SheetFooter className="shrink-0 border-t bg-background p-4">
                <div className="flex w-full flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                  <Button asChild type="button" variant="outline" className="w-full sm:w-auto">
                    <Link href={resetHref} onClick={() => setOpen(false)}>Reset filters</Link>
                  </Button>
                  <Button type="submit" className="w-full sm:w-auto">Apply filters</Button>
                </div>
              </SheetFooter>
            </form>
          </SheetContent>
        </Sheet>
      )}
    </div>
  );
}

/** Labeled field wrapper for use inside ResponsiveFilters. */
export function FilterField({ label, children, className }: { label: string; children: React.ReactNode; className?: string }) {
  const controlId = React.isValidElement<{ id?: string }>(children) ? children.props.id : undefined;
  return (
    <div className={cn("space-y-1.5", className)}>
      {controlId ? (
        <label htmlFor={controlId} className="text-xs font-medium text-muted-foreground">{label}</label>
      ) : (
        <span className="text-xs font-medium text-muted-foreground">{label}</span>
      )}
      {children}
    </div>
  );
}
