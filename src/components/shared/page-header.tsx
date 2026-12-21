import Link from 'next/link';
import { ChevronRight } from 'lucide-react';
import { cn } from '@/lib/utils';

export type Crumb = { label: string; href?: string };

/** Page title block with breadcrumbs and optional primary actions. */
export function PageHeader({
  title,
  description,
  breadcrumbs,
  actions,
  badge,
  className,
  descriptionClassName,
}: {
  title: React.ReactNode;
  description?: React.ReactNode;
  breadcrumbs?: Crumb[];
  actions?: React.ReactNode;
  badge?: React.ReactNode;
  className?: string;
  descriptionClassName?: string;
}) {
  return (
    <div className={cn('flex flex-col gap-4 border-b border-border/70 pb-5 sm:pb-6 lg:flex-row lg:items-end lg:justify-between lg:gap-6', className)}>
      <div className="min-w-0 space-y-1.5">
        {breadcrumbs && breadcrumbs.length > 0 ? (
          <nav aria-label="Breadcrumb" className="hidden md:block">
            <ol className="flex flex-wrap items-center gap-1 text-xs font-medium text-muted-foreground">
              {breadcrumbs.map((crumb, index) => (
                <li key={`${crumb.label}-${index}`} className="flex items-center gap-1">
                  {index > 0 ? <ChevronRight className="size-3" aria-hidden /> : null}
                  {crumb.href ? (
                    <Link href={crumb.href} className="rounded hover:text-foreground focus-visible:underline">
                      {crumb.label}
                    </Link>
                  ) : (
                    <span aria-current="page" className="text-foreground">
                      {crumb.label}
                    </span>
                  )}
                </li>
              ))}
            </ol>
          </nav>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-[1.65rem] font-bold leading-tight tracking-[-0.035em] text-foreground sm:text-3xl">{title}</h1>
          {badge}
        </div>
        {description ? <div className={cn("max-w-3xl text-sm leading-relaxed text-muted-foreground", descriptionClassName)}>{description}</div> : null}
      </div>
      {/*
        `shrink-0` looked tidy but turned the action row's min-content width into
        a page overflow wherever the buttons could not fit beside the title — a
        768 px tablet pushed the order-detail header 80 px sideways. The row now
        shrinks and wraps instead.
      */}
      {actions ? <div className="flex w-full min-w-0 flex-wrap items-center gap-2 lg:w-auto">{actions}</div> : null}
    </div>
  );
}
