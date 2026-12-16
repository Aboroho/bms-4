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
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
  DrawerTrigger,
} from "@/components/ui/drawer";
import { useIsMobile } from "@/components/shared/responsive-dialog";
import { cn } from "@/lib/utils";

/**
 * Responsive filter surface used by list pages.
 *
 * Filters are no longer dumped inline as a row of cramped controls. The trigger
 * shows how many filters are active; the actual controls live in a drawer/sheet
 * that is a bottom snap drawer on phones and a right-side drawer on desktop.
 * The form is a plain GET form so filtering keeps working as a shareable URL
 * with no client state.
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
  const isMobile = useIsMobile();
  const hasActive = activeCount > 0;
  const snapPoints: (number | string)[] = [0.55, 0.92];
  const [snap, setSnap] = React.useState<number | string | null>(snapPoints[1]);

  React.useEffect(() => {
    if (open) setSnap(snapPoints[1]);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const trigger = (
    <Button type="button" variant={hasActive ? "soft" : "outline"} className="gap-2 rounded-xl">
      <SlidersHorizontal className="size-4" />
      {triggerLabel}
      {hasActive ? (
        <Badge variant="secondary" className="ml-0.5 min-w-5 justify-center px-1.5 py-0 text-[10px]">
          {activeCount}
        </Badge>
      ) : null}
    </Button>
  );

  return (
    <div className={cn("flex flex-col gap-2 rounded-2xl border border-border/80 bg-card/95 p-3 shadow-sm shadow-foreground/[0.02] sm:flex-row sm:items-center sm:justify-between", className)}>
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

        {isMobile ? (
          <Drawer
            open={open}
            onOpenChange={(next) => {
              setOpen(next);
              if (next) setSnap(snapPoints[1]);
            }}
            snapPoints={snapPoints}
            activeSnapPoint={snap}
            setActiveSnapPoint={setSnap}
            fadeFromIndex={0}
          >
            <DrawerTrigger asChild>{trigger}</DrawerTrigger>
            <DrawerContent className="max-h-[96dvh]">
              <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                <DrawerHeader className="shrink-0 border-b pr-4 pb-3 text-left">
                  <DrawerTitle>{title}</DrawerTitle>
                  <DrawerDescription>{description}</DrawerDescription>
                </DrawerHeader>
                <form method="get" action={action} className="flex min-h-0 flex-1 flex-col overflow-hidden">
                  <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain p-4">
                    {children}
                  </div>
                  <DrawerFooter className="shrink-0 border-t bg-background p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
                    <div className="flex w-full flex-col-reverse gap-2">
                      {hasActive && clearHref ? (
                        <Button asChild type="button" variant="outline" className="w-full">
                          <Link href={clearHref}>Reset filters</Link>
                        </Button>
                      ) : null}
                      <Button type="submit" className="w-full" onClick={() => setOpen(false)}>
                        Apply filters
                      </Button>
                    </div>
                  </DrawerFooter>
                </form>
              </div>
            </DrawerContent>
          </Drawer>
        ) : (
          <Sheet open={open} onOpenChange={setOpen}>
            <SheetTrigger asChild>{trigger}</SheetTrigger>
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
        )}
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
