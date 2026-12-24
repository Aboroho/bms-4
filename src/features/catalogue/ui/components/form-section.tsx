'use client';

import * as React from 'react';
import { ChevronDown } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { cn } from '@/lib/utils';

/**
 * The single collapsible section component used by the product form.
 *
 * Every form section renders through this one component so spacing, heading
 * and description rhythm stay identical across the form. It can run
 * uncontrolled (it owns its open state) or controlled (the form owns the open
 * map, which the desktop section navigation uses to open a section before
 * scrolling to it). Controlled and uncontrolled use share the same markup.
 *
 * Descriptions keep a clear bottom margin so the section text never sits
 * flush against the first field below it, and each section carries a stable
 * `id` so navigation and tests can target it.
 */
export function FormSection({
  title,
  description,
  defaultOpen = false,
  open: controlledOpen,
  onOpenChange,
  id,
  children,
  className,
  action,
}: {
  title: string;
  description?: React.ReactNode;
  defaultOpen?: boolean;
  /** Controlled open state (the section navigation drives this). */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Stable anchor id used by the form's section navigation. */
  id?: string;
  children: React.ReactNode;
  className?: string;
  action?: React.ReactNode;
}) {
  const [uncontrolledOpen, setUncontrolledOpen] = React.useState(defaultOpen);
  const isControlled = controlledOpen !== undefined;
  const open = isControlled ? controlledOpen : uncontrolledOpen;
  const setOpen = (next: boolean) => {
    if (!isControlled) setUncontrolledOpen(next);
    onOpenChange?.(next);
  };
  return (
    <Card id={id} className={cn('scroll-mt-24', className)} data-form-section={id ?? undefined}>
      <Collapsible open={open} onOpenChange={setOpen}>
        <CardHeader className="flex flex-row items-start justify-between gap-3 space-y-0">
          <div className="min-w-0 space-y-1.5">
            <CollapsibleTrigger className="flex w-full items-center gap-2 text-left">
              <ChevronDown className={cn('size-4 shrink-0 text-muted-foreground transition-transform', open ? '' : '-rotate-90')} />
              <CardTitle className="text-base">{title}</CardTitle>
            </CollapsibleTrigger>
            {description ? <CardDescription className="pb-1 pl-6">{description}</CardDescription> : null}
          </div>
          {action ? <div className="shrink-0">{action}</div> : null}
        </CardHeader>
        <CollapsibleContent>
          <CardContent className="space-y-4 pt-2">{children}</CardContent>
        </CollapsibleContent>
      </Collapsible>
    </Card>
  );
}
