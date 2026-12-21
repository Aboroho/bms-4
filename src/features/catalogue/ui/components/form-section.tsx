'use client';

import * as React from 'react';
import { ChevronDown } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { cn } from '@/lib/utils';

/**
 * A collapsible card used by the product form.
 *
 * The catalogue form has eight groups; open at once it was a two-metre scroll on
 * a phone. Collapsed groups keep their summary visible and remember nothing —
 * every group starts from the same state, so two people looking at the same
 * product see the same form.
 */
export function FormSection({
  title,
  description,
  defaultOpen = false,
  children,
  className,
  action,
}: {
  title: string;
  description?: React.ReactNode;
  defaultOpen?: boolean;
  children: React.ReactNode;
  className?: string;
  action?: React.ReactNode;
}) {
  const [open, setOpen] = React.useState(defaultOpen);
  return (
    <Card className={className}>
      <Collapsible open={open} onOpenChange={setOpen}>
        <CardHeader className="flex flex-row items-start justify-between gap-3 space-y-0">
          <div className="min-w-0 space-y-1">
            <CollapsibleTrigger className="flex w-full items-center gap-2 text-left">
              <ChevronDown className={cn('size-4 shrink-0 text-muted-foreground transition-transform', open ? '' : '-rotate-90')} />
              <CardTitle className="text-base">{title}</CardTitle>
            </CollapsibleTrigger>
            {description ? <CardDescription className="pl-6">{description}</CardDescription> : null}
          </div>
          {action ? <div className="shrink-0">{action}</div> : null}
        </CardHeader>
        <CollapsibleContent>
          <CardContent className="space-y-4">{children}</CardContent>
        </CollapsibleContent>
      </Collapsible>
    </Card>
  );
}
