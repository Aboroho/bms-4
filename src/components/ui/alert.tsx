import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';

/**
 * Alert tones are a fixed vocabulary: red = something failed, amber = something
 * needs a decision, blue = useful information, green = it worked. The coloured
 * accent stays on the icon, title and left edge; body copy is always normal
 * foreground so it stays readable in both themes.
 */
const alertVariants = cva(
  'relative w-full rounded-lg border border-l-[3px] px-4 py-3 text-sm grid has-[>svg]:grid-cols-[calc(var(--spacing)*4)_1fr] grid-cols-[0_1fr] has-[>svg]:gap-x-3 gap-y-0.5 items-start [&>svg]:size-4 [&>svg]:translate-y-0.5 [&_[data-slot=alert-title]]:text-current',
  {
    variants: {
      variant: {
        default: 'bg-card text-card-foreground border-border border-l-border',
        destructive: 'bg-destructive/5 border-destructive/25 border-l-destructive text-foreground [&>svg]:text-destructive [&_[data-slot=alert-title]]:text-destructive',
        warning: 'bg-warning/10 border-warning/35 border-l-warning text-foreground [&>svg]:text-warning-foreground dark:[&>svg]:text-warning',
        info: 'bg-info/5 border-info/25 border-l-info text-foreground [&>svg]:text-info',
        success: 'bg-success/5 border-success/25 border-l-success text-foreground [&>svg]:text-success',
      },
    },
    defaultVariants: { variant: 'default' },
  },
);

function Alert({ className, variant, ...props }: React.ComponentProps<'div'> & VariantProps<typeof alertVariants>) {
  return <div data-slot="alert" role="alert" className={cn(alertVariants({ variant }), className)} {...props} />;
}

function AlertTitle({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="alert-title" className={cn('col-start-2 line-clamp-1 min-h-4 font-medium tracking-tight', className)} {...props} />;
}

function AlertDescription({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="alert-description" className={cn('col-start-2 grid justify-items-start gap-1 text-sm opacity-90', className)} {...props} />;
}

export { Alert, AlertTitle, AlertDescription };
