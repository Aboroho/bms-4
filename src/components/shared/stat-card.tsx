import Link from 'next/link';
import type { LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils';
import { can } from '@/lib/auth/authorize';

export function StatCard({
  label,
  value,
  hint,
  icon: Icon,
  tone = 'default',
  href,
  className,
}: {
  label: string;
  value: React.ReactNode;
  hint?: React.ReactNode;
  icon?: LucideIcon;
  tone?: 'default' | 'success' | 'warning' | 'destructive' | 'info';
  href?: string;
  className?: string;
}) {
  const toneClass = {
    default: 'text-foreground',
    success: 'text-success',
    warning: 'text-warning-foreground dark:text-warning',
    destructive: 'text-destructive',
    info: 'text-info',
  }[tone];
  const iconToneClass = {
    default: 'bg-primary/10 text-primary',
    success: 'bg-success/10 text-success',
    warning: 'bg-warning/15 text-warning-foreground dark:text-warning',
    destructive: 'bg-destructive/10 text-destructive',
    info: 'bg-info/10 text-info',
  }[tone];
  const content = (
    <div className={cn('min-w-0 rounded-2xl border border-border/80 bg-card p-3.5 shadow-sm shadow-foreground/[0.025] transition-[border-color,box-shadow,transform] sm:p-4', href && 'hover:-translate-y-0.5 hover:border-primary/35 hover:shadow-md', className)}>
      <div className="flex items-center justify-between gap-2">
        <p className="min-w-0 text-xs font-bold uppercase tracking-[0.1em] text-muted-foreground">{label}</p>
        {Icon ? <span className={cn('flex size-9 items-center justify-center rounded-xl', iconToneClass)}><Icon className="size-[18px]" aria-hidden /></span> : null}
      </div>
      {/*
        A ৳116,316.00 total is wider than half of a 390 px screen at 28 px, and it
        used to spill past the card and widen the whole page. The figure steps
        down on phones and can break rather than overflow at any size.
      */}
      <p className={cn('mt-2.5 min-w-0 text-xl font-bold leading-tight tracking-tight tabular [overflow-wrap:anywhere] sm:text-[1.75rem]', toneClass)}>{value}</p>
      {hint ? <p className="mt-2 text-xs leading-relaxed text-muted-foreground">{hint}</p> : null}
    </div>
  );
  if (href) return <Link href={href} className="block rounded-2xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{content}</Link>;
  return content;
}
