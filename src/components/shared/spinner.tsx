import { cn } from '@/lib/utils';

const SIZES = {
  sm: 'size-4 border-2',
  default: 'size-6 border-2',
  lg: 'size-9 border-[3px]',
} as const;

/**
 * A determinate-looking spinner for inline and page loading states.
 *
 * Uses a conic ring with a gap so it reads as motion even on a slow device,
 * and `currentColor` so it inherits the tone of whatever it sits inside.
 */
export function Spinner({ size = 'default', className, label }: { size?: keyof typeof SIZES; className?: string; label?: string }) {
  return (
    <span role="status" aria-live="polite" className={cn('inline-flex items-center gap-2', className)}>
      <span
        aria-hidden
        className={cn('inline-block animate-spin rounded-full border-solid border-current border-r-transparent align-[-0.125em] opacity-70', SIZES[size])}
      />
      {label ? <span className="text-sm text-muted-foreground">{label}</span> : <span className="sr-only">Loading</span>}
    </span>
  );
}

/** Full-area loading state used by route `loading.tsx` files. */
export function PageLoading({ label = 'Loading…' }: { label?: string }) {
  return (
    <div className="flex min-h-[50vh] flex-col items-center justify-center gap-3" role="status" aria-live="polite">
      <span className="relative flex size-10 items-center justify-center">
        <span className="absolute inset-0 animate-ping rounded-full bg-primary/15" />
        <span className="size-8 animate-spin rounded-full border-[3px] border-primary/25 border-t-primary" />
      </span>
      <p className="text-sm text-muted-foreground">{label}</p>
    </div>
  );
}
