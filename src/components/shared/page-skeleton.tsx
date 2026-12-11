import { Skeleton } from '@/components/ui/skeleton';
import { TableSkeleton } from '@/components/shared/data-table-shell';
import { cn } from '@/lib/utils';

/**
 * The shape of a list page before it has data.
 *
 * A skeleton that matches the real layout prevents the jump from "blank" to
 * "full page" that makes a fast app feel slow. Variants cover the three shapes
 * the app actually uses: a table, a form, and a dashboard of cards.
 */
export function PageSkeleton({ variant = 'list', rows = 8 }: { variant?: 'list' | 'form' | 'dashboard' | 'detail'; rows?: number }) {
  return (
    <div className="space-y-5" aria-busy="true" aria-live="polite">
      <div className="space-y-2">
        <Skeleton className="h-4 w-24" />
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-4 w-full max-w-lg" />
      </div>

      <Skeleton className="h-11 w-full" />

      {variant === 'list' ? (
        <TableSkeleton rows={rows} columns={5} />
      ) : null}

      {variant === 'form' ? (
        <div className="grid gap-4 lg:grid-cols-[1fr_340px]">
          <div className="space-y-4">
            {Array.from({ length: 3 }).map((_, index) => (
              <div key={index} className="space-y-3 rounded-xl border p-4">
                <Skeleton className="h-5 w-40" />
                <div className="grid gap-3 sm:grid-cols-2">
                  {Array.from({ length: 4 }).map((__, field) => (
                    <div key={field} className="space-y-2">
                      <Skeleton className="h-3 w-20" />
                      <Skeleton className="h-9 w-full" />
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
          <Skeleton className="h-64 w-full" />
        </div>
      ) : null}

      {variant === 'dashboard' ? (
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {Array.from({ length: 4 }).map((_, index) => (
              <Skeleton key={index} className="h-28 w-full" />
            ))}
          </div>
          <div className="grid gap-4 lg:grid-cols-[1fr_360px]">
            <Skeleton className="h-80 w-full" />
            <Skeleton className="h-80 w-full" />
          </div>
        </div>
      ) : null}

      {variant === 'detail' ? (
        <div className={cn('grid gap-4 lg:grid-cols-[1fr_340px]')}>
          <div className="space-y-4">
            <Skeleton className="h-56 w-full" />
            <Skeleton className="h-40 w-full" />
          </div>
          <div className="space-y-4">
            <Skeleton className="h-40 w-full" />
            <Skeleton className="h-52 w-full" />
          </div>
        </div>
      ) : null}
    </div>
  );
}
