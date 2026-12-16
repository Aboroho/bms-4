import type { LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils';

export function EmptyState({
  icon: Icon,
  title,
  description,
  action,
  className,
}: {
  icon?: LucideIcon;
  title: string;
  description?: string;
  action?: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('flex flex-col items-center justify-center gap-4 px-6 py-14 text-center', className)}>
      {Icon ? (
        <div className="flex size-14 items-center justify-center rounded-2xl border border-primary/10 bg-primary/[0.06] text-primary shadow-inner shadow-primary/[0.04]">
          <Icon className="size-6" />
        </div>
      ) : null}
      <div className="space-y-1.5">
        <p className="font-semibold tracking-tight">{title}</p>
        {description ? <p className="mx-auto max-w-sm text-sm leading-relaxed text-muted-foreground">{description}</p> : null}
      </div>
      {action}
    </div>
  );
}
