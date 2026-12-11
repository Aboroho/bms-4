import { TableSkeleton } from '@/components/shared/data-table-shell';
import { Skeleton } from '@/components/ui/skeleton';

export default function ProductsLoading() {
  return (
    <div className="space-y-4">
      <Skeleton className="h-10 w-64" />
      <Skeleton className="h-16 w-full" />
      <TableSkeleton rows={10} columns={6} />
    </div>
  );
}
