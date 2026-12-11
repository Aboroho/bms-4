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
import { cn } from "@/lib/utils";

/**
 * Responsive filter surface used by list pages.
 *
 * Filters are no longer dumped inline as a row of cramped controls. The trigger
 * shows how many filters are active; the actual controls live in a Sheet that is
 * full-screen on phones and a right-side drawer on desktop. The form is a plain
 * GET form so filtering keeps working as a shareable URL with no client state.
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
  // Optional quick search rendered outside the sheet (kept visible for fast access).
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
  search?: React.ReactNode;
}) {
  const [open, setOpen] = React.useState(false);
  const hasActive = activeCount > 0;

  return (
    <div className={cn("flex flex-col gap-2 rounded-xl border bg-card p-3 sm:flex-row sm:items-center sm:justify-between", className)}>
      <div className="flex min-w-0 flex-1 items-center gap-2">
        {search ? <div className="min-w-0 flex-1">{search}</div> : <p className="text-sm text-muted-foreground">Use filters to narrow the list.</p>}
      </div>
      <div className="flex items-center gap-2">
        {hasActive && clearHref ? (
          <Button asChild type="button" variant="ghost" size="sm" className="gap-1.5 text-muted-foreground">
            <Link href={clearHref}>
              <X className="size-4" />
              Clear
            </Link>
          </Button>
        ) : null}
        <Sheet open={open} onOpenChange={setOpen}>
          <SheetTrigger asChild>
            <Button type="button" variant={hasActive ? "default" : "outline"} className="gap-2">
              <SlidersHorizontal className="size-4" />
              {triggerLabel}
              {hasActive ? (
                <Badge variant="secondary" className="ml-0.5 min-w-5 justify-center px-1.5 py-0 text-[10px]">
                  {activeCount}
                </Badge>
              ) : null}
            </Button>
          </SheetTrigger>
          <SheetContent side="right" className="w-full max-w-full gap-0 p-0 sm:max-w-md">
            <SheetHeader className="border-b pr-12">
              <SheetTitle>{title}</SheetTitle>
              <SheetDescription>{description}</SheetDescription>
            </SheetHeader>
            <form method="get" action={action} className="flex min-h-0 flex-1 flex-col">
              <div className="flex-1 space-y-4 overflow-y-auto p-4">
                {children}
              </div>
              <SheetFooter className="border-t bg-background p-4">
                <div className="flex w-full flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                  {hasActive && clearHref ? (
                    <Button asChild type="button" variant="outline" className="w-full sm:w-auto">
                      <Link href={clearHref}>Reset filters</Link>
                    </Button>
                  ) : null}
                  <Button type="submit" className="w-full sm:w-auto" onClick={() => setOpen(false)}>
                    Apply filters
                  </Button>
                </div>
              </SheetFooter>
            </form>
          </SheetContent>
        </Sheet>
      </div>
    </div>
  );
}

/** Labeled field wrapper for use inside ResponsiveFilters. */
export function FilterField({ label, children, className }: { label: string; children: React.ReactNode; className?: string }) {
  return (
    <div className={cn("space-y-1.5", className)}>
      <label className="text-xs font-medium text-muted-foreground">{label}</label>
      {children}
    </div>
  );
}
